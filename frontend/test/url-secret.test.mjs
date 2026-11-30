import test from "node:test";
import assert from "node:assert/strict";
import { captureUrlSecret } from "../src/lib/url-secret.mjs";

function captureAt(href) {
  const previous = globalThis.window;
  let cleanedUrl = null;
  globalThis.window = {
    location: { href },
    history: { replaceState(_state, _title, url) { cleanedUrl = url; } },
  };
  try {
    const token = captureUrlSecret();
    return { token, cleanedUrl };
  }
  finally { globalThis.window = previous; }
}

test("captures fragment token and immediately scrubs the URL before POST use", () => {
  const syntheticToken = "A".repeat(43);
  const captured = captureAt(`https://tribeyourself.com.br/cadastro/confirmar#token=${syntheticToken}`);
  assert.equal(captured.token, syntheticToken);
  assert.equal(captured.cleanedUrl, "/cadastro/confirmar");
});

test("supports existing unexpired query links during transition and removes the query", () => {
  const captured = captureAt("https://tribeyourself.com.br/senha/redefinir?token=synthetic");
  assert.equal(captured.token, "synthetic");
  assert.equal(captured.cleanedUrl, "/senha/redefinir");
});
