import test from "node:test";
import assert from "node:assert/strict";
import { registrationMessageForDelivery } from "../registration-message.mjs";

test("registration response is identical regardless of delivery and quota status", () => {
  const message = registrationMessageForDelivery({ status: "paused", reason: "daily_quota_exceeded" });
  for (const status of [null, { status: "sent" }, { status: "failed" }, { status: "queued" },
    { status: "paused", reason: "monthly_quota_exceeded" }]) {
    assert.equal(registrationMessageForDelivery(status), message);
  }
});
