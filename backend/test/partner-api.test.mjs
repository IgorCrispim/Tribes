import test from "node:test";
import assert from "node:assert/strict";
import { createPartnerKey } from "../partner-security.mjs";
import { createPartnerRequestHandler } from "../partner-api.mjs";

function createResponse() {
  return {
    status: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers); },
    end(body) { this.body = body; this.writableEnded = true; },
  };
}

function createRequest(key, body, headers = {}) {
  return {
    headers: { authorization: `Bearer ${key.token}`, ...headers },
    socket: { remoteAddress: "127.0.0.1" },
    method: "POST",
    async *[Symbol.asyncIterator]() {
      for (const chunk of body) yield Buffer.from(chunk);
    },
  };
}

test("partner writes finish reading and validating the body before authorization", async () => {
  const key = createPartnerKey();
  let authorizeCalls = 0;
  let releaseBody;
  let bodyPaused;
  const paused = new Promise(resolve => { bodyPaused = resolve; });
  const gate = new Promise(resolve => { releaseBody = resolve; });
  const event = JSON.stringify({
    externalEventId: "event-one", externalTribeId: "tribe-one", title: "Game night", description: "Community event",
    startsAt: "2040-04-06T18:00:00Z", endsAt: "2040-04-06T21:00:00Z", location: "Community hall",
  });
  const split = Math.floor(event.length / 2);
  const request = createRequest(key, []);
  request[Symbol.asyncIterator] = async function* () {
    yield Buffer.from(event.slice(0, split));
    bodyPaused();
    await gate;
    yield Buffer.from(event.slice(split));
  };
  const handler = createPartnerRequestHandler({
    store: {
      async withAuthorization(_token, _scopes, callback) {
        authorizeCalls += 1;
        return callback({}, {});
      },
      async createPartnerEvent(_client, _principal, parsed) { return { created: true, event: parsed }; },
    },
  });
  const response = createResponse();
  const pending = handler(request, response, new URL("http://localhost/api/v1/partners/events"));
  await paused;
  assert.equal(authorizeCalls, 0, "authorization transaction must wait for the full request body");
  releaseBody();
  await pending;
  assert.equal(authorizeCalls, 1);
  assert.equal(response.status, 201);
});

test("oversized partner writes are rejected before authorization", async () => {
  const key = createPartnerKey();
  let authorizeCalls = 0;
  let bodyRead = false;
  const handler = createPartnerRequestHandler({
    store: { async withAuthorization() { authorizeCalls += 1; } },
  });
  const request = createRequest(key, ["{}"], { "content-length": String(16 * 1024 + 1) });
  const originalIterator = request[Symbol.asyncIterator].bind(request);
  request[Symbol.asyncIterator] = async function* () {
    bodyRead = true;
    yield* originalIterator();
  };
  const response = createResponse();
  await handler(request, response, new URL("http://localhost/api/v1/partners/events"));
  assert.equal(response.status, 413);
  assert.equal(authorizeCalls, 0);
  assert.equal(bodyRead, false);
});
