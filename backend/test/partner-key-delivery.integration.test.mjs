import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";
import { createPartnerStore } from "../partner-store.mjs";
import { digestPartnerKey } from "../partner-security.mjs";

const databaseUrl = process.env.TRIBES_PARTNER_TEST_DATABASE_URL;
const integrationTest = databaseUrl ? test : test.skip;

integrationTest("partner API key is minted only after a one-time email code is verified", async t => {
  assert.equal(new URL(databaseUrl).pathname, "/tribes_partner_test",
    "Use exclusivamente o banco isolado tribes_partner_test.");
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = `partner_delivery_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); });

  await pool.query("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  const migrationDirectory = new URL("../migrations/", import.meta.url);
  const files = (await readdir(migrationDirectory))
    .filter(name => name.endsWith(".sql") && !["1014_partner_claim_hash_function_owner.sql", "1015_partner_runtime_grants.sql"].includes(name))
    .sort();
  for (const file of files) await pool.query(await readFile(new URL(file, migrationDirectory), "utf8"));

  const user = (await pool.query(
    "INSERT INTO users (display_name, email, password_hash) VALUES ('Partner admin', 'admin@example.test', 'test-only') RETURNING id",
  )).rows[0];
  const store = createPartnerStore(pool);
  const partner = await store.createPartner({ slug: "event-co", name: "Event Company", actorUserId: user.id });
  const application = await store.createApplication({
    partnerId: partner.id, slug: "ticketing", name: "Ticketing API", scopes: ["events:read"], actorUserId: user.id,
  });
  const delivery = await store.createCredentialDelivery({
    applicationId: application.id,
    recipientEmail: "api-contact@example.test",
    label: "Production key",
    scopes: ["events:read"],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    actorUserId: user.id,
  });

  assert.equal((await pool.query("SELECT count(*)::int AS count FROM partner_api_keys")).rows[0].count, 0,
    "requesting an email does not activate or persist an API key");
  const wrongCode = delivery.verificationCode === "000000" ? "000001" : "000000";
  await assert.rejects(store.claimCredentialDelivery({ linkToken: delivery.linkToken, verificationCode: wrongCode }),
    { code: "invalid_delivery" });
  const issued = await store.claimCredentialDelivery({ linkToken: delivery.linkToken, verificationCode: delivery.verificationCode });
  assert.match(issued.apiKey, /^tribes_pk_[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  assert.equal((await pool.query("SELECT token_hash FROM partner_api_keys WHERE id = $1", [issued.credential.id])).rows[0].token_hash,
    digestPartnerKey(issued.apiKey));
  assert.notEqual((await pool.query("SELECT token_hash FROM partner_api_keys WHERE id = $1", [issued.credential.id])).rows[0].token_hash,
    issued.apiKey);

  const storedDelivery = (await pool.query(
    "SELECT recipient_email, verification_code_hash, claimed_at, credential_id FROM partner_credential_deliveries WHERE id = $1",
    [delivery.id])).rows[0];
  assert.equal(storedDelivery.recipient_email, null);
  assert.equal(storedDelivery.verification_code_hash, "");
  assert.equal(storedDelivery.credential_id, issued.credential.id);
  await assert.rejects(store.claimCredentialDelivery({ linkToken: delivery.linkToken, verificationCode: delivery.verificationCode }),
    { code: "invalid_delivery" }, "the link cannot be redeemed a second time");

  const lockedDelivery = await store.createCredentialDelivery({
    applicationId: application.id,
    recipientEmail: "locked-contact@example.test",
    label: "Locked key",
    scopes: ["events:read"],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    actorUserId: user.id,
  });
  const lockedWrongCode = lockedDelivery.verificationCode === "999999" ? "999998" : "999999";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(store.claimCredentialDelivery({ linkToken: lockedDelivery.linkToken, verificationCode: lockedWrongCode }),
      { code: "invalid_delivery" });
  }
  const lockedRow = (await pool.query(
    "SELECT attempts, recipient_email, cancelled_at FROM partner_credential_deliveries WHERE id = $1",
    [lockedDelivery.id])).rows[0];
  assert.equal(lockedRow.attempts, 5);
  assert.equal(lockedRow.recipient_email, null);
  assert.ok(lockedRow.cancelled_at);
});
