import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { createPartnerStore } from "../partner-store.mjs";
import { createSessionToken, digestSessionToken, verifyPassword } from "../security.mjs";

const databaseUrl = process.env.TRIBES_PARTNER_TEST_DATABASE_URL;
const runtimeDatabaseUrl = process.env.TRIBES_PARTNER_TEST_RUNTIME_DATABASE_URL;
const origin = process.env.TRIBES_TEST_ORIGIN;
const mailhogUrl = process.env.MAILHOG_API_URL;
const integrationTest = databaseUrl && runtimeDatabaseUrl && origin && mailhogUrl ? test : test.skip;
const expiry = () => new Date(Date.now() + 86_400_000).toISOString();
const claimToken = () => randomBytes(32).toString("base64url");

async function waitForEmailToken(email, timeoutMs = 12_000, excludedToken = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`${mailhogUrl}/api/v2/messages?limit=100`);
    if (response.ok) {
      const { items = [] } = await response.json();
      const match = items
        .filter(item => JSON.stringify(item.Content?.Headers ?? {}).toLowerCase().includes(email.toLowerCase()))
        .sort((left, right) => new Date(right.Created).getTime() - new Date(left.Created).getTime())
        .find(item => (item.MIME?.Parts ?? []).some(part => {
          const decoded = Buffer.from(String(part.Body ?? "").replace(/\s/g, ""), "base64").toString("utf8");
          const token = decoded.match(/#token=([A-Za-z0-9_-]{43})/)?.[1];
          return token && token !== excludedToken;
        }));
      const token = match?.MIME?.Parts?.map(part => Buffer.from(String(part.Body ?? "").replace(/\s/g, ""), "base64").toString("utf8"))
        .join("\n").match(/#token=([A-Za-z0-9_-]{43})/)?.[1];
      if (token) return token;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`E-mail transacional não chegou à caixa MailHog de teste: ${email}`);
}

async function waitForPartnerEmailGeneration(pool, invitationId, generation, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = (await pool.query(
      `SELECT status FROM email_queue
       WHERE partner_social_invitation_id = $1 AND delivery_generation = $2`,
      [invitationId, generation])).rows[0];
    if (row?.status === "sent") return;
    if (row && ["failed", "skipped"].includes(row.status)) throw new Error(`Convite geração ${generation} ficou ${row.status}.`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`A geração ${generation} do convite não foi entregue pela outbox.`);
}

async function waitForPartnerProvisionEmail(pool, provisionId, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = (await pool.query(
      `SELECT status FROM email_queue
       WHERE partner_social_provision_id = $1 AND delivery_generation = 1`, [provisionId])).rows[0];
    if (row?.status === "sent") return;
    if (row && ["failed", "skipped"].includes(row.status)) throw new Error(`Confirmação de moderador ficou ${row.status}.`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("A confirmação do moderador não foi entregue pela outbox.");
}

integrationTest("Partner social provisioning confirms moderator, sends member invitations and preserves event/tribe governance", async t => {
  assert.equal(new URL(databaseUrl).pathname, "/tribes_partner_test", "Use exclusivamente o banco isolado tribes_partner_test.");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 24 });
  const runtimePool = new pg.Pool({ connectionString: runtimeDatabaseUrl, max: 2 });
  const store = createPartnerStore(pool);
  const marker = randomUUID();
  const appIds = [];
  const socialTribeIds = [];
  const memberIds = [];
  const participantTokenHashes = [];
  let partner;
  let externalTribeId;
  let externalEventId;
  let socialTribeId;

  async function createUser(email, name) {
    const row = (await pool.query(
      "INSERT INTO users (display_name, email, password_hash) VALUES ($1, $2, 'test-only') RETURNING id",
      [name, email])).rows[0];
    const token = createSessionToken();
    await pool.query(
      "INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, clock_timestamp() + INTERVAL '1 day')",
      [digestSessionToken(token), row.id]);
    memberIds.push(row.id);
    return { id: row.id, email, cookie: `tribes_session=${token}` };
  }

  async function partnerCall(path, { method = "GET", body, key = fullKey.apiKey } = {}) {
    const response = await fetch(`${origin}/api/v1/partners${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { response, data: await response.json() };
  }

  async function socialCall(path, { method = "GET", body, cookie } = {}) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { response, data: await response.json() };
  }

  t.after(async () => {
    if (partner) {
      await pool.query(
        `DELETE FROM email_queue WHERE partner_social_provision_id IN
           (SELECT id FROM partner_social_tribe_provision_requests WHERE partner_id = $1)
         OR partner_social_invitation_id IN
           (SELECT id FROM partner_social_member_invitations WHERE partner_id = $1)`, [partner.id]);
      await pool.query("DELETE FROM partner_social_provision_previews WHERE provision_request_id IN (SELECT id FROM partner_social_tribe_provision_requests WHERE partner_id = $1)", [partner.id]);
      await pool.query("DELETE FROM partner_social_invitation_previews WHERE invitation_id IN (SELECT id FROM partner_social_member_invitations WHERE partner_id = $1)", [partner.id]);
      await pool.query("DELETE FROM partner_social_member_invitations WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_social_tribe_link_history WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_social_tribe_provision_requests WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_event_participant_history WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_event_participant_previews WHERE participant_id IN (SELECT id FROM partner_event_participants WHERE partner_id = $1)", [partner.id]);
      await pool.query("DELETE FROM partner_event_participant_claim_token_hashes WHERE participant_id IN (SELECT id FROM partner_event_participants WHERE partner_id = $1)", [partner.id]);
      await pool.query("DELETE FROM partner_event_participants WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_organizer_grant_history WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_social_link_previews WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_audit_logs WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_events WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_tribes WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_api_keys WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partner_rate_limits WHERE application_id = ANY($1::uuid[])", [appIds]);
      await pool.query("DELETE FROM partner_social_email_rate_limits WHERE application_id = ANY($1::uuid[])", [appIds]);
      await pool.query("DELETE FROM partner_applications WHERE partner_id = $1", [partner.id]);
      await pool.query("DELETE FROM partners WHERE id = $1", [partner.id]);
    }
    if (socialTribeIds.length) await pool.query("DELETE FROM tribes WHERE id = ANY($1::uuid[])", [socialTribeIds]);
    if (memberIds.length) {
      await pool.query("DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])", [memberIds]);
      await pool.query("DELETE FROM tribe_memberships WHERE user_id = ANY($1::uuid[])", [memberIds]);
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [memberIds]);
    }
    await runtimePool.end();
    await pool.end();
  });

  const runtimeAccess = (await runtimePool.query(
    `SELECT current_user,
            has_table_privilege(current_user, 'partner_social_tribe_provision_requests', 'SELECT') AS provision_read,
            has_table_privilege(current_user, 'partner_social_tribe_provision_requests', 'INSERT') AS provision_insert,
            has_table_privilege(current_user, 'partner_social_member_invitations', 'UPDATE') AS invitation_update,
            has_table_privilege(current_user, 'partner_social_invitation_previews', 'DELETE') AS preview_delete,
            has_table_privilege(current_user, 'partner_social_email_rate_limits', 'INSERT') AS rate_insert,
            has_table_privilege(current_user, 'schema_migrations', 'SELECT') AS can_read_migration_ledger`)).rows[0];
  assert.equal(runtimeAccess.current_user, "tribes_app");
  assert.equal(runtimeAccess.provision_read, true);
  assert.equal(runtimeAccess.provision_insert, true);
  assert.equal(runtimeAccess.invitation_update, true);
  assert.equal(runtimeAccess.preview_delete, true);
  assert.equal(runtimeAccess.rate_insert, true);
  assert.equal(runtimeAccess.can_read_migration_ledger, false);

  const scopes = ["status:read", "organizers:write", "moderators:read", "moderators:write",
    "events:read", "events:write", "participants:write", "invitations:write"];
  partner = await store.createPartner({ slug: `social-${marker.slice(0, 8)}`, name: "Social provisioning test" });
  const app = await store.createApplication({ partnerId: partner.id, slug: "main", name: "Main test app", scopes });
  appIds.push(app.id);
  const otherApp = await store.createApplication({ partnerId: partner.id, slug: "other", name: "Other test app", scopes });
  appIds.push(otherApp.id);
  const fullKey = await store.issueKey({ applicationId: app.id, label: "Social full key", scopes, expiresAt: expiry() });
  const otherKey = await store.issueKey({ applicationId: otherApp.id, label: "Other app key", scopes, expiresAt: expiry() });
  const noModeratorWrite = await store.issueKey({ applicationId: app.id, label: "No moderator write", scopes: ["organizers:write"], expiresAt: expiry() });

  externalTribeId = `social-provision-${marker}`;
  const provisionBody = {
    externalTribeId, name: `Partner private tribe ${marker.slice(0, 8)}`,
    description: "Social provision integration test.", category: "Games", format: "Online",
    city: "Belo Horizonte", isPrivate: true, moderatorEmail: `moderator-${marker}@example.test`,
  };
  const requested = await partnerCall("/social-tribes", { method: "POST", body: provisionBody });
  assert.equal(requested.response.status, 202, JSON.stringify(requested.data));
  assert.equal(requested.data.provision.status, "pending_confirmation");
  assert.equal(requested.data.provision.socialTribeId, null);
  assert.equal(JSON.stringify(requested.data).includes(provisionBody.moderatorEmail), false);
  assert.equal((await partnerCall("/social-tribes", { method: "POST", body: provisionBody })).response.status, 200,
    "same partner external id and payload are idempotent");
  assert.equal((await partnerCall("/social-tribes", { method: "POST", key: noModeratorWrite.apiKey, body: provisionBody })).response.status, 403);
  assert.equal((await partnerCall(`/social-tribes/${encodeURIComponent(externalTribeId)}`, { key: otherKey.apiKey })).response.status, 404,
    "another application cannot read the request");
  assert.equal((await partnerCall("/social-tribes", { method: "POST", body: { ...provisionBody, moderatorEmail: `other-${marker}@example.test` } })).response.status, 409,
    "a reused external identity cannot silently change moderator or settings");
  const provisional = await partnerCall(`/tribes/${encodeURIComponent(externalTribeId)}`);
  assert.equal(provisional.response.status, 200);
  assert.equal(provisional.data.tribe.linkedToSocialTribe, false);
  assert.equal((await partnerCall(`/tribes/${encodeURIComponent(externalTribeId)}`, { key: otherKey.apiKey })).response.status, 404);
  const pendingPatch = await partnerCall(`/tribes/${encodeURIComponent(externalTribeId)}`, { method: "PATCH", body: {
    name: provisionBody.name, description: "changed while pending", category: provisionBody.category,
    format: provisionBody.format, city: provisionBody.city,
  } });
  assert.equal(pendingPatch.response.status, 409, "partner metadata is frozen while consent is pending");

  await waitForPartnerProvisionEmail(pool, requested.data.provision.id);
  const provisionToken = await waitForEmailToken(provisionBody.moderatorEmail);
  const wrongModerator = await createUser(`wrong-${marker}@example.test`, "Wrong moderator");
  const wrongPreview = await socialCall("/api/partner-social-provisionings/preview", {
    method: "POST", cookie: wrongModerator.cookie, body: { token: provisionToken },
  });
  assert.equal(wrongPreview.response.status, 404, "email token cannot be used by another account");
  const moderator = await createUser(provisionBody.moderatorEmail, "Initial moderator");
  const preview = await socialCall("/api/partner-social-provisionings/preview", {
    method: "POST", cookie: moderator.cookie, body: { token: provisionToken },
  });
  assert.equal(preview.response.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.tribe.isPrivate, true);
  assert.equal((await socialCall("/api/partner-social-provisionings/confirm", {
    method: "POST", cookie: moderator.cookie, body: { confirmationToken: preview.data.confirmationToken,
      password: "tribe-secret", passwordConfirmation: "tribe-secret" },
  })).response.status, 400, "private data consent is mandatory");
  const confirmed = await socialCall("/api/partner-social-provisionings/confirm", {
    method: "POST", cookie: moderator.cookie, body: { confirmationToken: preview.data.confirmationToken,
      confirmPrivateSharing: true, password: "tribe-secret", passwordConfirmation: "tribe-secret" },
  });
  assert.equal(confirmed.response.status, 201, JSON.stringify(confirmed.data));
  socialTribeId = confirmed.data.socialTribeId;
  socialTribeIds.push(socialTribeId);
  assert.equal((await socialCall("/api/partner-social-provisionings/confirm", {
    method: "POST", cookie: moderator.cookie, body: { confirmationToken: preview.data.confirmationToken,
      confirmPrivateSharing: true, password: "tribe-secret", passwordConfirmation: "tribe-secret" },
  })).response.status, 200, "the same confirmed preview is idempotent");
  const governance = (await pool.query("SELECT created_by, moderator_id, is_private, password_hash FROM tribes WHERE id = $1", [socialTribeId])).rows[0];
  assert.equal(governance.created_by, moderator.id);
  assert.equal(governance.moderator_id, moderator.id);
  assert.equal(governance.is_private, true);
  assert.equal(await verifyPassword("tribe-secret", governance.password_hash), true);
  assert.equal((await pool.query("SELECT status, confirmed_by_user_id FROM partner_social_tribe_provision_requests WHERE id = $1", [requested.data.provision.id])).rows[0].status, "confirmed");
  assert.equal((await pool.query("SELECT authorized_by, private_data_consent FROM partner_social_tribe_link_history WHERE provision_request_id = $1", [requested.data.provision.id])).rows[0].authorized_by, moderator.id);
  assert.equal((await partnerCall(`/social-tribes/${encodeURIComponent(externalTribeId)}`)).data.provision.status, "confirmed");
  assert.equal((await partnerCall("/social-tribes", { method: "POST", body: provisionBody })).response.status, 200,
    "repeating creation after activation cannot transfer the moderator or duplicate the tribe");
  const linkedPatch = await partnerCall(`/tribes/${encodeURIComponent(externalTribeId)}`, { method: "PATCH", body: {
    name: provisionBody.name, description: provisionBody.description, category: provisionBody.category,
    format: provisionBody.format, city: provisionBody.city,
  } });
  assert.equal(linkedPatch.response.status, 409, "Partner cannot patch tribe social data after activation");
  assert.equal((await partnerCall(`/social-tribes/${encodeURIComponent(externalTribeId)}`, { method: "PATCH" })).response.status, 405,
    "no implicit moderator-transfer/update operation exists");

  const declineEmail = `decline-${marker}@example.test`;
  const declinedBody = { ...provisionBody, externalTribeId: `decline-${marker}`, name: `Decline ${marker.slice(0, 8)}`,
    isPrivate: false, moderatorEmail: declineEmail };
  const declineRequest = await partnerCall("/social-tribes", { method: "POST", body: declinedBody });
  assert.equal(declineRequest.response.status, 202);
  const declineToken = await waitForEmailToken(declineEmail);
  const decliner = await createUser(declineEmail, "Declining moderator");
  const declinePreview = await socialCall("/api/partner-social-provisionings/preview", {
    method: "POST", cookie: decliner.cookie, body: { token: declineToken },
  });
  assert.equal(declinePreview.response.status, 200);
  assert.equal((await socialCall("/api/partner-social-provisionings/decline", {
    method: "POST", cookie: decliner.cookie, body: { confirmationToken: declinePreview.data.confirmationToken },
  })).response.status, 200);
  assert.equal((await partnerCall(`/social-tribes/${encodeURIComponent(declinedBody.externalTribeId)}`)).data.provision.status, "declined");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM tribes WHERE name = $1", [declinedBody.name])).rows[0].count, 0,
    "declining does not create a social tribe or membership");

  externalEventId = `social-event-${marker}`;
  const event = await partnerCall("/events", { method: "POST", body: {
    externalEventId, externalTribeId, title: "Partner social invite event", description: "Invitation lifecycle test.",
    startsAt: "2040-04-05T18:00:00Z", endsAt: "2040-04-05T21:00:00Z", location: "Online", maxAttendees: 10,
  } });
  assert.equal(event.response.status, 201, JSON.stringify(event.data));
  const participantSecret = claimToken();
  participantTokenHashes.push(createHash("sha256").update(participantSecret).digest("hex"));
  const participant = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/participants/member-ticket`, {
    method: "POST", body: { claimToken: participantSecret },
  });
  assert.equal(participant.response.status, 201);

  const memberEmail = `member-${marker}@example.test`;
  const extInvitationId = `invite-${marker}`;
  const invitationBody = { externalParticipantId: "member-ticket", externalInvitationId: extInvitationId, email: memberEmail };
  const invited = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/tribe-invitations`, {
    method: "POST", body: invitationBody,
  });
  assert.equal(invited.response.status, 202, JSON.stringify(invited.data));
  assert.equal(invited.data.invitation.status, "pending");
  assert.equal(JSON.stringify(invited.data).includes(memberEmail), false);
  await waitForPartnerEmailGeneration(pool, invited.data.invitation.id, 1);
  const memberToken = await waitForEmailToken(memberEmail);
  const wrongMember = await createUser(`wrong-member-${marker}@example.test`, "Wrong invitee");
  assert.equal((await socialCall("/api/partner-social-invitations/preview", {
    method: "POST", cookie: wrongMember.cookie, body: { token: memberToken },
  })).response.status, 404);
  const member = await createUser(memberEmail, "Invited member");
  const memberPreview = await socialCall("/api/partner-social-invitations/preview", {
    method: "POST", cookie: member.cookie, body: { token: memberToken },
  });
  assert.equal(memberPreview.response.status, 200, JSON.stringify(memberPreview.data));
  const membershipResult = await socialCall("/api/partner-social-invitations/confirm", {
    method: "POST", cookie: member.cookie, body: { confirmationToken: memberPreview.data.confirmationToken },
  });
  assert.equal(membershipResult.response.status, 201, JSON.stringify(membershipResult.data));
  assert.equal((await pool.query("SELECT status FROM tribe_memberships WHERE tribe_id = $1 AND user_id = $2", [socialTribeId, member.id])).rows[0].status, "active");
  assert.equal((await socialCall("/api/partner-social-invitations/confirm", {
    method: "POST", cookie: member.cookie, body: { confirmationToken: memberPreview.data.confirmationToken },
  })).response.status, 200, "repeating the same accept does not duplicate membership");

  const rateParticipantSecret = claimToken();
  participantTokenHashes.push(createHash("sha256").update(rateParticipantSecret).digest("hex"));
  const rateParticipant = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/participants/rate-ticket`, {
    method: "POST", body: { claimToken: rateParticipantSecret },
  });
  assert.equal(rateParticipant.response.status, 201);
  const rateInvitation = { externalParticipantId: "rate-ticket", externalInvitationId: `rate-${marker}`, email: `rate-${marker}@example.test` };
  const rateInvitationResult = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/tribe-invitations`, {
    method: "POST", body: rateInvitation,
  });
  assert.equal(rateInvitationResult.response.status, 202);
  const rateInvitationId = rateInvitationResult.data.invitation.id;
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 1);
  let latestRateToken = await waitForEmailToken(rateInvitation.email);
  const resendPath = `/events/${encodeURIComponent(externalEventId)}/tribe-invitations/${encodeURIComponent(rateInvitation.externalInvitationId)}/resend`;
  assert.equal((await partnerCall(resendPath, { method: "POST" })).response.status, 202);
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 2);
  latestRateToken = await waitForEmailToken(rateInvitation.email, 12_000, latestRateToken);
  assert.equal((await partnerCall(resendPath, { method: "POST" })).response.status, 202);
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 3);
  latestRateToken = await waitForEmailToken(rateInvitation.email, 12_000, latestRateToken);
  assert.equal((await partnerCall(resendPath, { method: "POST" })).response.status, 202);
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 4);
  latestRateToken = await waitForEmailToken(rateInvitation.email, 12_000, latestRateToken);
  assert.equal((await partnerCall(resendPath, { method: "POST" })).response.status, 202);
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 5);
  latestRateToken = await waitForEmailToken(rateInvitation.email, 12_000, latestRateToken);
  const overLimit = await partnerCall(resendPath, { method: "POST" });
  assert.equal(overLimit.response.status, 429, "creation and resends share the per-recipient hourly cap");
  assert.equal(overLimit.data.code, "invitation_rate_limit");
  const retryAfter = Number(overLimit.response.headers.get("retry-after"));
  assert.ok(retryAfter >= 1 && retryAfter <= 3600);

  const rateInvitationRow = (await pool.query(
    `SELECT status, token_hash IS NULL AS token_missing, token_expires_at
     FROM partner_social_member_invitations WHERE partner_id = $1 AND external_invitation_id = $2`,
    [partner.id, rateInvitation.externalInvitationId])).rows[0];
  assert.equal(rateInvitationRow.status, "pending");
  assert.equal(rateInvitationRow.token_missing, false, "each successful delivery generation has a persisted token hash");
  await pool.query(
    `UPDATE partner_social_member_invitations SET token_expires_at = clock_timestamp() - INTERVAL '1 second'
     WHERE partner_id = $1 AND external_invitation_id = $2`, [partner.id, rateInvitation.externalInvitationId]);
  await store.expirePartnerSocialWorkflows();
  assert.equal((await partnerCall(`/events/${encodeURIComponent(externalEventId)}/tribe-invitations/${encodeURIComponent(rateInvitation.externalInvitationId)}`)).data.invitation.status, "expired");
  await pool.query(
    "DELETE FROM partner_social_email_rate_limits WHERE application_id = $1 AND recipient_hash = $2",
    [app.id, createHash("sha256").update(rateInvitation.email).digest("hex")]);
  assert.equal((await partnerCall(resendPath, { method: "POST" })).response.status, 202,
    "an expired invitation can be resent with a new token generation");
  await waitForPartnerEmailGeneration(pool, rateInvitationId, 6);
  const replacementRateToken = await waitForEmailToken(rateInvitation.email, 12_000, latestRateToken);
  assert.notEqual(replacementRateToken, latestRateToken, "resending rotates the one-time token");
  const replacementTokenRow = (await pool.query(
    `SELECT token_hash, token_expires_at FROM partner_social_member_invitations
     WHERE id = $1`, [rateInvitationId])).rows[0];
  assert.equal(replacementTokenRow.token_hash, createHash("sha256").update(replacementRateToken).digest("hex"),
    "the latest email token hash matches the active invitation generation");
  assert.ok(replacementTokenRow.token_expires_at > new Date());
  const rateRecipient = await createUser(rateInvitation.email, "Rate limited invitee");
  const inviteEligibility = (await pool.query(
    `SELECT i.status, i.token_hash = $2 AS token_matches,
            i.token_expires_at > clock_timestamp() AS token_unexpired,
            i.recipient_email = $3 AS recipient_matches, e.cancelled_at IS NULL AS event_active,
            participant.status AS participant_status, link.id IS NOT NULL AS link_active,
            partner.status AS partner_status, app.status AS application_status,
            app.scopes @> ARRAY['invitations:write']::text[] AS invitation_scope
     FROM partner_social_member_invitations i
     JOIN partner_events e ON e.id = i.partner_event_id
     JOIN partner_event_participants participant ON participant.id = i.partner_event_participant_id
     JOIN partner_social_tribe_link_history link ON link.id = i.social_link_id
     JOIN partners partner ON partner.id = i.partner_id
     JOIN partner_applications app ON app.id = i.application_id
     WHERE i.id = $1`,
    [rateInvitationId, createHash("sha256").update(replacementRateToken).digest("hex"), rateRecipient.email])).rows[0];
  assert.equal((await socialCall("/api/partner-social-invitations/preview", {
    method: "POST", cookie: rateRecipient.cookie, body: { token: latestRateToken },
  })).response.status, 404, "an expired token remains invalid after resend");
  const pendingRatePreview = await socialCall("/api/partner-social-invitations/preview", {
    method: "POST", cookie: rateRecipient.cookie, body: { token: replacementRateToken },
  });
  assert.equal(pendingRatePreview.response.status, 200, JSON.stringify({ response: pendingRatePreview.data, inviteEligibility }));

  const cancelled = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/cancel`, { method: "POST" });
  assert.equal(cancelled.response.status, 200);
  const cancelledInvitation = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/tribe-invitations/${encodeURIComponent(rateInvitation.externalInvitationId)}`);
  assert.equal(cancelledInvitation.data.invitation.status, "cancelled");
  assert.equal((await socialCall("/api/partner-social-invitations/confirm", {
    method: "POST", cookie: rateRecipient.cookie,
    body: { confirmationToken: pendingRatePreview.data.confirmationToken },
  })).response.status, 409, "a preview racing event cancellation cannot create a membership");
  assert.equal((await pool.query("SELECT status FROM tribe_memberships WHERE tribe_id = $1 AND user_id = $2", [socialTribeId, member.id])).rows[0].status, "active",
    "cancelling a partner event does not remove already accepted members");
  const newAfterCancelSecret = claimToken();
  participantTokenHashes.push(createHash("sha256").update(newAfterCancelSecret).digest("hex"));
  const rejectedTicket = await partnerCall(`/events/${encodeURIComponent(externalEventId)}/participants/after-cancel`, {
    method: "POST", body: { claimToken: newAfterCancelSecret },
  });
  assert.equal(rejectedTicket.response.status, 409);
  assert.equal(rejectedTicket.data.code, "event_not_active");
});
