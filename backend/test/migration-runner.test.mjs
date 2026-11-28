import test from "node:test";
import assert from "node:assert/strict";
import {
  assertAppliedMigrationsVisible,
  assertMatchingDatabaseTargets,
  assertPartnerParticipantSecretFunction,
  PARTNER_CLAIM_HASH_OWNER,
  quoteIdentifier,
} from "../migration-runner.mjs";

test("migration and runtime targets must resolve to the same database and schema path", async () => {
  const target = { database: "tribes", schema: "public", effective_schemas: "{public}" };
  const pool = { async query() { return { rows: [target] }; } };
  const matches = await assertMatchingDatabaseTargets(pool, pool);
  assert.equal(matches.runtime.database, "tribes");

  const wrongDatabase = { async query() { return { rows: [{ ...target, database: "other" }] }; } };
  await assert.rejects(assertMatchingDatabaseTargets(pool, wrongDatabase), /same PostgreSQL database and effective schema/);

  const wrongSchema = { async query() { return { rows: [{ ...target, schema: "runtime", effective_schemas: "{runtime,public}" }] }; } };
  await assert.rejects(assertMatchingDatabaseTargets(pool, wrongSchema), /same PostgreSQL database and effective schema/);
});

test("schema identifiers used by the migration ledger are quoted safely", () => {
  assert.equal(quoteIdentifier("public"), '"public"');
  assert.equal(quoteIdentifier('partner"schema'), '"partner""schema"');
});

test("applied migration visibility checks use only the migration connection", async () => {
  const names = ["1015_partner_runtime_grants.sql"];
  let migrationQueries = 0;
  const migrationPool = {
    async query(sql, values) {
      migrationQueries += 1;
      assert.match(sql, /schema_migrations/);
      assert.deepEqual(values, [names]);
      return { rows: [{ name: names[0] }] };
    },
  };

  await assertAppliedMigrationsVisible(migrationPool, "public", names);
  assert.equal(migrationQueries, 1);

  await assert.rejects(
    assertAppliedMigrationsVisible({ async query() { return { rows: [] }; } }, "public", names),
    /migration connection cannot see/,
  );
});

const validFunctionContract = {
  table_exists: true,
  function_exists: true,
  security_definer: true,
  volatile: true,
  plpgsql: true,
  pinned_search_path: true,
  function_owner: PARTNER_CLAIM_HASH_OWNER,
  expected_function_owner: true,
  trusted_function_owner: true,
  isolated_function_owner: true,
  owner_schema_privileges: true,
  owner_has_only_required_privileges: true,
  runtime_can_execute: true,
  runtime_isolated_from_owner: true,
  public_can_execute: false,
};

function contractPool(contract) {
  return { async query() { return { rows: [contract] }; } };
}

test("partner claim-hash function validator accepts the complete secure contract", async () => {
  const actual = await assertPartnerParticipantSecretFunction(contractPool(validFunctionContract), "public");
  assert.equal(actual.function_owner, PARTNER_CLAIM_HASH_OWNER);
  assert.equal(actual.volatile, true);
});

test("partner claim-hash function validator rejects each unsafe contract attribute", async () => {
  for (const [field, invalidValue, message] of [
    ["function_exists", false, /signature or BOOLEAN return type/],
    ["volatile", false, /VOLATILE/],
    ["expected_function_owner", false, /owner must be/],
    ["trusted_function_owner", false, /trusted NOLOGIN/],
    ["owner_has_only_required_privileges", false, /key SELECT and required-column INSERT/],
    ["isolated_function_owner", false, /only neondb_owner ADMIN TRUE \/ SET FALSE \/ INHERIT FALSE/],
    ["runtime_isolated_from_owner", false, /tribes_app must not be a member/],
    ["security_definer", false, /SECURITY DEFINER/],
    ["pinned_search_path", false, /search_path/],
    ["public_can_execute", true, /PUBLIC/],
  ]) {
    await assert.rejects(
      assertPartnerParticipantSecretFunction(contractPool({ ...validFunctionContract, [field]: invalidValue }), "public"),
      message,
      `${field} must be rejected`,
    );
  }
});
