import test from "node:test";
import assert from "node:assert/strict";
import { createScopedRateLimiter } from "../rate-limiter.mjs";

test("limits an operation by IP and identifier within a rolling window", () => {
  let now = 1_000;
  const limiter = createScopedRateLimiter({ now: () => now });
  const consume = (ip, identifier) => limiter.consume({
    ip, operation: "login", identifier, ipLimit: 3, identifierLimit: 2, windowMs: 10_000,
  });

  assert.equal(consume("ip-a", "user-a").allowed, true);
  assert.equal(consume("ip-a", "user-b").allowed, true);
  assert.equal(consume("ip-a", "user-a").allowed, true);
  const blockedByIdentifier = consume("ip-b", "user-a");
  assert.equal(blockedByIdentifier.allowed, false);
  assert.equal(blockedByIdentifier.retryAfter, 10);
  const blockedByIp = consume("ip-a", "user-c");
  assert.equal(blockedByIp.allowed, false);

  now += 10_001;
  assert.equal(consume("ip-a", "user-a").allowed, true);
});

test("bounds limiter storage and removes expired entries", () => {
  let now = 1_000;
  const limiter = createScopedRateLimiter({ now: () => now, maxEntries: 8 });
  for (let index = 0; index < 20; index += 1) {
    limiter.consume({ ip: `ip-${index}`, operation: "register", identifier: `id-${index}`, ipLimit: 5, identifierLimit: 5 });
  }
  assert.ok(limiter.size <= 8);

  now += 60_001;
  limiter.consume({ ip: "fresh", operation: "register", identifier: "fresh", ipLimit: 5, identifierLimit: 5 });
  assert.ok(limiter.size <= 2);
});
