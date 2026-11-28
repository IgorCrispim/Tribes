import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { randomBytes, randomUUID } from "node:crypto";
import { createKeyClaimLimiter, createPartnerAdminRequestHandler } from "../partner-admin-api.mjs";
import { PartnerError } from "../partner-security.mjs";

function makeRequest(path, { method = "GET", body, headers = {} } = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  stream.method = method;
  stream.url = path;
  stream.headers = headers;
  stream.socket = { remoteAddress: "127.0.0.1" };
  return stream;
}

function makeResponse() {
  return {
    headers: {}, statusCode: 0, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(statusCode, headers = {}) {
      this.statusCode = statusCode;
      for (const [name, value] of Object.entries(headers)) this.headers[name.toLowerCase()] = value;
    },
    end(value) { this.body = value ? JSON.parse(value) : null; },
  };
}

const admins = () => new Set(["admin@example.test"]);
const frontendOrigin = new URL(process.env.FRONTEND_URL ?? "http://localhost:4317").origin;

test("one-time key claim attempts have a bounded per-IP rate limiter", () => {
  let time = 1000;
  const limiter = createKeyClaimLimiter({ now: () => time, limit: 2, maxEntries: 2 });
  assert.equal(limiter.blocked("one"), false);
  limiter.record("one");
  assert.equal(limiter.blocked("one"), false);
  limiter.record("one");
  assert.equal(limiter.blocked("one"), true);
  assert.equal(limiter.blocked("two"), false);
  limiter.record("two");
  assert.equal(limiter.blocked("three"), true, "the map refuses new entries while full");
  time += 60_001;
  assert.equal(limiter.blocked("one"), false);
});

test("partner admin routes reuse the metrics email allowlist and validate every request", async () => {
  const handler = createPartnerAdminRequestHandler({
    allowedEmails: admins,
    getUser: async token => token === "session" ? { id: randomUUID(), email: "other@example.test" } : null,
    store: { async listAdminPartners() { return []; } },
  });

  for (const [cookie, status] of [[undefined, 401], ["tribes_session=session", 403]]) {
    const request = makeRequest("/api/admin/partners", { headers: { cookie } });
    const response = makeResponse();
    assert.equal(await handler(request, response, new URL("http://localhost/api/admin/partners")), true);
    assert.equal(response.statusCode, status);
  }
});

test("admin key delivery emails a one-time link and code without returning either to the panel", async () => {
  const email = "integration-contact@example.test";
  const token = randomBytes(32).toString("base64url");
  const code = "004271";
  let sent;
  let requested;
  const handler = createPartnerAdminRequestHandler({
    allowedEmails: admins,
    getUser: async () => ({ id: randomUUID(), email: "admin@example.test" }),
    store: {
      async createCredentialDelivery(values) {
        requested = values;
        return { id: randomUUID(), email, deliveryExpiresAt: new Date(Date.now() + 30 * 60_000), linkToken: token, verificationCode: code };
      },
    },
    async sendEmail(message) { sent = message; },
  });
  const request = makeRequest("/api/admin/partners/applications/00000000-0000-4000-8000-000000000001/key-deliveries", {
    method: "POST",
    headers: { origin: frontendOrigin, cookie: "tribes_session=session" },
    body: { email, label: "Sympla principal", scopes: ["events:read"], expiresAt: "2090-01-01T00:00:00.000Z" },
  });
  const response = makeResponse();

  assert.equal(await handler(request, response, new URL(`http://localhost${request.url}`)), true);
  assert.equal(response.statusCode, 202);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(sent.to, email);
  assert.match(sent.text, new RegExp(code));
  assert.match(sent.text, new RegExp(token));
  assert.equal(requested.actorUserId !== undefined, true);
  assert.equal(JSON.stringify(response.body).includes(token), false);
  assert.equal(JSON.stringify(response.body).includes(code), false);
  assert.equal(JSON.stringify(response.body).includes("tribes_pk_"), false);
});

test("claim route returns the API key only after the claim service accepts the one-time code", async () => {
  const expected = { credential: { id: randomUUID() }, apiKey: "tribes_pk_secret-once" };
  let claim;
  const handler = createPartnerAdminRequestHandler({
    store: {
      async claimCredentialDelivery(values) { claim = values; return expected; },
    },
  });
  const request = makeRequest("/api/partner-key-deliveries/claim", {
    method: "POST", body: { linkToken: "a".repeat(43), verificationCode: "123456" },
  });
  const response = makeResponse();
  assert.equal(await handler(request, response, new URL(`http://localhost${request.url}`)), true);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(claim, { linkToken: "a".repeat(43), verificationCode: "123456" });
  assert.deepEqual(response.body, expected);
});

test("failed email delivery cancels the pending issue without issuing a key", async () => {
  const deliveryId = randomUUID();
  const adminUserId = randomUUID();
  let cancelled;
  const handler = createPartnerAdminRequestHandler({
    allowedEmails: admins,
    getUser: async () => ({ id: adminUserId, email: "admin@example.test" }),
    store: {
      async createCredentialDelivery() {
        return { id: deliveryId, email: "contact@example.test", deliveryExpiresAt: new Date(), linkToken: "a".repeat(43), verificationCode: "123456" };
      },
      async cancelCredentialDelivery(id, actorUserId) { cancelled = { id, actorUserId }; },
    },
    async sendEmail() { throw new Error("provider detail should not reach response"); },
  });
  const request = makeRequest("/api/admin/partners/applications/00000000-0000-4000-8000-000000000001/key-deliveries", {
    method: "POST", headers: { origin: frontendOrigin },
    body: { email: "contact@example.test", label: "Primary key", expiresAt: "2090-01-01T00:00:00.000Z" },
  });
  const response = makeResponse();
  assert.equal(await handler(request, response, new URL(`http://localhost${request.url}`)), true);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(cancelled, { id: deliveryId, actorUserId: adminUserId });
  assert.doesNotMatch(JSON.stringify(response.body), /provider detail|123456|a{43}/);
});

test("partner admin endpoint sanitizes unexpected store failures", async () => {
  const handler = createPartnerAdminRequestHandler({
    allowedEmails: admins,
    getUser: async () => ({ id: randomUUID(), email: "admin@example.test" }),
    store: { async listAdminPartners() { throw new PartnerError(503, "unavailable", "safe error"); } },
  });
  const request = makeRequest("/api/admin/partners", { headers: { cookie: "tribes_session=session" } });
  const response = makeResponse();
  await handler(request, response, new URL(`http://localhost${request.url}`));
  assert.equal(response.statusCode, 503);
});
