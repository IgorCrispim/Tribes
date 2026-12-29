import test from "node:test";
import assert from "node:assert/strict";
import {
  canCollect,
  getCookieDomains,
  isGoogleUrl,
  parseConsent,
  recordNavigation,
  sanitizeReferrer,
  serializeConsent,
} from "../src/lib/analytics.mjs";

const origin = "https://www.tribeyourself.com.br";
const navigate = (visit, pathname, documentReferrer = "") =>
  recordNavigation(visit, { pathname, origin, documentReferrer });

test("consent is only accepted when stored with the current version", () => {
  assert.equal(parseConsent(serializeConsent("accepted")), "accepted");
  assert.equal(parseConsent(serializeConsent("declined")), "declined");
  for (const raw of [null, "", "accepted", "{", "null", '{"version":0,"choice":"accepted"}', '{"version":1,"choice":"x"}']) {
    assert.equal(parseConsent(raw), "undecided", String(raw));
  }
});

test("collection requires consent, production host and an allowed route", () => {
  const allowed = { hostname: "www.tribeyourself.com.br", pathname: "/faq", consent: "accepted" };
  assert.equal(canCollect(allowed), true);
  assert.equal(canCollect({ ...allowed, consent: "declined" }), false);
  assert.equal(canCollect({ ...allowed, consent: "undecided" }), false);
  assert.equal(canCollect({ ...allowed, hostname: "localhost" }), false);
  assert.equal(canCollect({ ...allowed, pathname: "/feed" }), false);
});

test("referrer never carries query, hash or private paths", () => {
  assert.equal(sanitizeReferrer(`${origin}/faq?x=1#y`, origin), `${origin}/faq`);
  assert.equal(sanitizeReferrer(`${origin}/cadastro/confirmar?token=abc`, origin), `${origin}/`);
  assert.equal(sanitizeReferrer("https://example.com/busca?q=segredo", origin), "https://example.com/busca");
  assert.equal(sanitizeReferrer("", origin), "");
  assert.equal(sanitizeReferrer("android-app://com.example", origin), "");
});

test("each navigation starts an unsent visit and keeps a safe referrer", () => {
  const first = navigate(null, "/", `${origin}/senha/redefinir?token=abc`);
  assert.deepEqual(first, { pathname: "/", referrer: `${origin}/`, sent: false });
  first.sent = true;
  assert.equal(navigate(first, "/"), first);
  const second = navigate(first, "/tribos/123");
  assert.equal(second.referrer, `${origin}/`);
  const third = navigate(second, "/");
  assert.deepEqual(third, { pathname: "/", referrer: `${origin}/`, sent: false });
  assert.equal(navigate(third, "/faq").referrer, `${origin}/`);
});

test("cookies are cleared on the host and on parent domains", () => {
  assert.deepEqual(getCookieDomains("www.tribeyourself.com.br"),
    [null, ".www.tribeyourself.com.br", ".tribeyourself.com.br", ".com.br"]);
});

test("google hosts are matched by domain suffix only", () => {
  for (const url of [
    "https://www.google-analytics.com/g/collect", "https://region1.google-analytics.com/g/collect",
    "https://analytics.google.com/g/collect", "https://stats.g.doubleclick.net/x", "https://www.google.com/ccm",
    "https://www.googletagmanager.com/td", new URL("https://google.com/"),
  ]) assert.equal(isGoogleUrl(url, origin), true, String(url));
  for (const url of ["/api/auth/me", "https://evilgoogle.com/", "https://google.com.evil.example/", "https://api.geoapify.com/"]) {
    assert.equal(isGoogleUrl(url, origin), false, url);
  }
});

test("URL inválida não é tratada como Google nem lança erro", () => {
  assert.equal(isGoogleUrl("http://[", "https://www.tribeyourself.com.br/"), false);
});
