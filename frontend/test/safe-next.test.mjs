import test from "node:test";
import assert from "node:assert/strict";
import { safeInternalDestination } from "../src/lib/safe-next.mjs";

test("allows normalized internal application destinations", () => {
  assert.equal(safeInternalDestination("/feed"), "/feed");
  assert.equal(safeInternalDestination("/tribos/abc?aba=1#eventos"), "/tribos/abc?aba=1#eventos");
  assert.equal(safeInternalDestination("/feed/../eventos"), "/eventos");
});

test("rejects external, protocol-like, encoded and control-character redirects", () => {
  for (const input of [
    "//evil.example", "https://evil.example", "javascript:alert(1)", "data:text/html,evil",
    "/\\evil.example", "/%5cevil.example", "/%2f%2fevil.example", "/%0d%0aLocation:x",
    "/\r\n/evil", " /feed", "/%E0%A4%A", "https://user:pass@tribeyourself.com.br/",
  ]) assert.equal(safeInternalDestination(input), null, input);
});
