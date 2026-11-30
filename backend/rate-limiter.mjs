// Bounded, per-process limiter. See the security audit for the replica-sharing
// limitation; keys contain only IPs and one-way identifier digests.
export function createScopedRateLimiter({ now = Date.now, maxEntries = 20_000 } = {}) {
  const counters = new Map();

  function makeRoom(time) {
    for (const [key, value] of counters) {
      if (value.until <= time) counters.delete(key);
    }
    while (counters.size >= maxEntries) counters.delete(counters.keys().next().value);
  }

  return {
    consume({ ip, operation, identifier, ipLimit, identifierLimit, windowMs = 60_000 }) {
      const time = now();
      const keys = [
        { key: `ip:${operation}:${ip}`, limit: ipLimit },
        { key: `id:${operation}:${identifier}`, limit: identifierLimit },
      ];
      for (const item of keys) {
        const current = counters.get(item.key);
        if (current?.until > time && current.count >= item.limit) {
          return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.until - time) / 1000)) };
        }
      }
      for (const item of keys) {
        let current = counters.get(item.key);
        if (!current || current.until <= time) {
          makeRoom(time);
          current = { count: 0, until: time + windowMs };
          counters.set(item.key, current);
        }
        current.count += 1;
      }
      return { allowed: true, retryAfter: 0 };
    },
    get size() { return counters.size; },
  };
}
