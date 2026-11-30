import test from "node:test";
import assert from "node:assert/strict";
import { createRequestHandler } from "../server.mjs";

function mockResponse() {
  return {
    headers: {},
    status: null,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status) { this.status = status; },
    end(body) { this.body = body; this.writableEnded = true; },
  };
}

test("an invalid request target returns 400 and the handler remains usable", async () => {
  const handler = createRequestHandler({ checkDatabase: async () => {} });
  const malformedResponse = mockResponse();
  await handler({ url: "http://[::1", method: "GET", headers: {} }, malformedResponse);
  assert.equal(malformedResponse.status, 400);

  const healthResponse = mockResponse();
  await handler({ url: "/health", method: "GET", headers: {} }, healthResponse);
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(JSON.parse(healthResponse.body), { ok: true });
});
