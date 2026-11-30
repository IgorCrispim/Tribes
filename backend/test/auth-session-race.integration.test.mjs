import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { changeUserPassword, createSessionIfPasswordHashCurrent } from "../social-store.mjs";
import { createSessionToken, digestSessionToken, hashPassword } from "../security.mjs";

const databaseUrl = process.env.TRIBES_AUTH_TEST_DATABASE_URL;
const integrationTest = databaseUrl ? test : test.skip;
const { Pool } = pg;

integrationTest("a login racing a password change cannot leave a stale session", async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const email = `auth-race-${randomUUID()}@example.test`;
  const oldPasswordHash = await hashPassword("old integration password");
  const nextPasswordHash = await hashPassword("new integration password");
  const loginSessionToken = createSessionToken();
  const passwordChangeSessionToken = createSessionToken();
  let userId;

  try {
    const inserted = await pool.query(
      "INSERT INTO users (display_name, email, password_hash) VALUES ($1, $2, $3) RETURNING id",
      ["Auth race test", email, oldPasswordHash],
    );
    userId = inserted.rows[0].id;

    const outcomes = await Promise.all([
      createSessionIfPasswordHashCurrent(
        userId, oldPasswordHash, loginSessionToken, new Date(Date.now() + 60_000), pool,
      ),
      changeUserPassword(userId, oldPasswordHash, nextPasswordHash, passwordChangeSessionToken),
    ]);
    assert.equal(outcomes[1], true);
    const session = await pool.query(
      "SELECT 1 FROM user_sessions WHERE token_hash = $1",
      [digestSessionToken(loginSessionToken)],
    );
    assert.equal(session.rowCount, 0);
  } finally {
    if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  }
});
