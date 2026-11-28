import test from "node:test";
import assert from "node:assert/strict";
import { handleSwaggerRequest } from "../swagger-docs.mjs";

function mockResponse() {
  return {
    headers: {},
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };
}

test("Swagger docs route serves the UI and partner OpenAPI contract", async () => {
  const uiResponse = mockResponse();
  assert.equal(await handleSwaggerRequest(
    { method: "GET" }, uiResponse, new URL("http://localhost/api/docs"),
  ), true);
  assert.equal(uiResponse.status, 200);
  assert.match(uiResponse.headers["Content-Type"], /text\/html/);
  assert.match(uiResponse.body, /SwaggerUIBundle/);
  assert.match(uiResponse.body, /server-to-server/);
  assert.match(uiResponse.body, /supportedSubmitMethods: \[\]/);

  const specResponse = mockResponse();
  assert.equal(await handleSwaggerRequest(
    { method: "GET" }, specResponse, new URL("http://localhost/api/docs/openapi.json"),
  ), true);
  assert.equal(specResponse.status, 200);
  assert.match(specResponse.headers["Content-Type"], /openapi\+json/);
  const spec = JSON.parse(specResponse.body);
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/api/v1/partners/status"].get);
  assert.ok(spec.paths["/api/v1/partners/events"].post);
  assert.ok(spec.components.securitySchemes.partnerApiKey);
});

test("Swagger docs route handles HEAD, unsupported methods and unrelated routes", async () => {
  const headResponse = mockResponse();
  assert.equal(await handleSwaggerRequest(
    { method: "HEAD" }, headResponse, new URL("http://localhost/api/docs/openapi.json"),
  ), true);
  assert.equal(headResponse.status, 200);
  assert.equal(headResponse.body, undefined);

  const methodResponse = mockResponse();
  assert.equal(await handleSwaggerRequest(
    { method: "POST" }, methodResponse, new URL("http://localhost/api/docs"),
  ), true);
  assert.equal(methodResponse.status, 405);
  assert.equal(methodResponse.headers.Allow, "GET, HEAD");

  assert.equal(await handleSwaggerRequest(
    { method: "GET" }, mockResponse(), new URL("http://localhost/api/health"),
  ), false);
});
