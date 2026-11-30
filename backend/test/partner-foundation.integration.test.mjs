import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createPartnerStore } from "../partner-store.mjs";
import { createPartnerKey, PartnerError } from "../partner-security.mjs";
import { createSessionToken, digestSessionToken } from "../security.mjs";
import { createPartnerRequestHandler } from "../partner-api.mjs";
import {
  assertAppliedMigrationsVisible,
  assertMatchingDatabaseTargets,
  assertPartnerParticipantSecretFunction,
  PARTNER_CLAIM_HASH_OWNER,
  quoteIdentifier,
  runMigrations,
} from "../migration-runner.mjs";

// Explicit opt-in, never implicitly use backend/.env or an application's DB.
const databaseUrl = process.env.TRIBES_PARTNER_TEST_DATABASE_URL;
const integrationTest = databaseUrl ? test : test.skip;
const runtimeDatabaseUrl = process.env.TRIBES_PARTNER_TEST_RUNTIME_DATABASE_URL;
const runtimeRoleIntegrationTest = databaseUrl && process.env.DATABASE_RUNTIME_ROLE && runtimeDatabaseUrl ? test : test.skip;
const migrationDatabaseUrl = process.env.TRIBES_MIGRATION_TEST_DATABASE_URL;
const expectedMigrationHost = process.env.TRIBES_MIGRATION_TEST_EXPECTED_HOST;
// This case asserts Neon-managed role membership and only runs against an explicitly approved branch.
const migrationIntegrationTest = databaseUrl && migrationDatabaseUrl && expectedMigrationHost ? test : test.skip;

async function fixture(t) {
  assert.equal(new URL(databaseUrl).pathname, "/tribes_partner_test", "Use exclusivamente o banco isolado tribes_partner_test.");
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = `partner_test_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}`, max: 30 });
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); });
  return { pool, store: createPartnerStore(pool), schema };
}

const migrations = new URL("../migrations/", import.meta.url);
const expiry = () => new Date(Date.now() + 86400000).toISOString();
const foundationFiles = ["1000_partner_foundation.sql", "1001_partner_audit_integrity.sql"];
const resourceMigrationFiles = ["1002_partner_resources.sql", "1003_partner_social_tribe_unlink.sql", "1004_partner_event_coordinates.sql", "1005_partner_social_link_consent.sql", "1006_partner_social_link_delete_audit.sql", "1007_partner_organizer_grants.sql", "1008_partner_event_participants.sql", "1009_partner_participant_secret_retention.sql", "1010_partner_event_retention_anchor.sql", "1011_partner_preview_secret_nullability.sql", "1012_repair_partner_claim_hash_function.sql", "1013_migration_content_checksums.sql", "1016_partner_admin_key_delivery.sql", "1017_partner_social_provisioning.sql"];
const partnerMigrationFiles = [...foundationFiles, ...resourceMigrationFiles];
async function applyFoundation(pool) {
  for (const file of foundationFiles) await pool.query(await readFile(new URL(file, migrations), "utf8"));
}

async function readMigrationEntriesThrough(lastName) {
  const names = (await readdir(migrations)).filter(name => name.endsWith(".sql") && name <= lastName).sort();
  return Promise.all(names.map(async name => ({ name, sql: await readFile(new URL(name, migrations), "utf8") })));
}

async function neonCompatibleMigrationFixture(t) {
  assert.ok(expectedMigrationHost,
    "Set TRIBES_MIGRATION_TEST_EXPECTED_HOST to the exact isolated Neon branch hostname.");
  assert.ok(runtimeDatabaseUrl,
    "Set TRIBES_PARTNER_TEST_RUNTIME_DATABASE_URL to the isolated tribes_app connection.");

  const migrationUrl = new URL(migrationDatabaseUrl);
  const partnerUrl = new URL(databaseUrl);
  const runtimeUrl = new URL(runtimeDatabaseUrl);

  assert.equal(migrationUrl.hostname, expectedMigrationHost,
    "Migration URL must use the explicitly approved isolated Neon branch host.");
  assert.equal(partnerUrl.hostname, expectedMigrationHost,
    "Partner URL must use the explicitly approved isolated Neon branch host.");
  assert.equal(runtimeUrl.hostname, expectedMigrationHost,
    "Runtime URL must use the explicitly approved isolated Neon branch host.");

  assert.ok(!migrationUrl.hostname.includes("-pooler"),
    "Use a direct Neon connection, not a pooled connection.");
  assert.equal(migrationUrl.pathname, "/neondb",
    "Use the isolated Neon branch database neondb.");
  assert.equal(partnerUrl.pathname, "/neondb");
  assert.equal(runtimeUrl.pathname, "/neondb");
  assert.equal(decodeURIComponent(migrationUrl.username), "neondb_owner");
  assert.equal(decodeURIComponent(partnerUrl.username), "neondb_owner");
  assert.equal(decodeURIComponent(runtimeUrl.username), "tribes_app");

  const admin = new pg.Pool({ connectionString: migrationDatabaseUrl });
  const identity = (await admin.query(`
    SELECT current_database() AS database, current_user, session_user,
           role_info.rolsuper AS current_user_is_superuser
    FROM pg_roles role_info WHERE role_info.rolname = current_user
  `)).rows[0];
  if (identity?.database !== "neondb" ||
      identity?.current_user !== "neondb_owner" ||
      identity?.session_user !== "neondb_owner") {
    await admin.end();
    throw new Error("Migration-test URL must connect to neondb as neondb_owner.");
  }
  const preexistingRoleState = (await admin.query(`
    SELECT oid, rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole,
           rolcreatedb, rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil
    FROM pg_roles
    WHERE rolname = ANY($1::text[])
    ORDER BY rolname
  `, [["neondb_owner", "tribes_app"]])).rows;

  let ownerPool;
  let ownerPoolIsSeparate = false;
  let ownerOptions = "";
  let ownerConnectionString = migrationDatabaseUrl;
  let ownerDatabaseCreateGranted = false;
  let ownerDatabaseConnectGranted = false;
  let runtimeDatabaseConnectGranted = false;
  let runtimePool;
  const schemas = [];
  const scopedPools = new Set();
  const createdRoles = new Set();

  t.after(async () => {
    const cleanupErrors = [];
    const attempt = async operation => {
      try { await operation(); } catch (error) { cleanupErrors.push(error); }
    };
    for (const scopedPool of scopedPools) await attempt(() => scopedPool.end());
    for (const schemaName of schemas) {
      await attempt(() => admin.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`));
    }
    if (runtimeDatabaseConnectGranted) {
      await attempt(() => admin.query(`REVOKE CONNECT ON DATABASE ${quoteIdentifier(identity.database)} FROM tribes_app`));
    }
    if (ownerDatabaseCreateGranted) {
      await attempt(() => admin.query(`REVOKE CREATE ON DATABASE ${quoteIdentifier(identity.database)} FROM neondb_owner`));
    }
    if (ownerDatabaseConnectGranted) {
      await attempt(() => admin.query(`REVOKE CONNECT ON DATABASE ${quoteIdentifier(identity.database)} FROM neondb_owner`));
    }
    // Only fixture-created roles are dropped, after their owned schemas.
    for (const roleName of [...createdRoles].reverse()) {
      await attempt(() => admin.query(`DROP ROLE IF EXISTS ${quoteIdentifier(roleName)}`));
    }
    for (const originalRole of preexistingRoleState) {
      await attempt(async () => {
        const currentRole = (await admin.query(`
          SELECT oid, rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole,
                 rolcreatedb, rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil
          FROM pg_roles WHERE rolname = $1
        `, [originalRole.rolname])).rows[0];
        assert.deepEqual(currentRole, originalRole,
          `pre-existing role ${originalRole.rolname} must survive with unchanged attributes`);
      });
    }
    if (ownerPoolIsSeparate) await attempt(() => ownerPool.end());
    await attempt(() => admin.end());
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, "The migration fixture could not clean up all test-owned resources.");
    }
  });

  const hasOwnerRole = (await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'neondb_owner'",
  )).rowCount > 0;
  if (identity.current_user === "neondb_owner") {
    ownerPool = admin;
  } else if (!hasOwnerRole && identity.current_user_is_superuser) {
    // Minimal local PostgreSQL test principal; Neon always uses its existing
    // neondb_owner login and does not enter this branch.
    const password = randomBytes(32).toString("hex");
    await admin.query(`
      CREATE ROLE neondb_owner LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS
        NOCREATEDB NOREPLICATION NOINHERIT PASSWORD '${password}'
    `);
    createdRoles.add("neondb_owner");
    const ownerUrl = new URL(migrationDatabaseUrl);
    ownerUrl.username = "neondb_owner";
    ownerUrl.password = password;
    ownerConnectionString = ownerUrl.toString();
    ownerPoolIsSeparate = true;
    ownerPool = new pg.Pool({ connectionString: ownerConnectionString });
  } else if (hasOwnerRole && identity.current_user_is_superuser) {
    // Reuse a local pre-existing role without changing its password or attrs.
    ownerOptions = "-c role=neondb_owner";
    ownerPoolIsSeparate = true;
    ownerPool = new pg.Pool({ connectionString: migrationDatabaseUrl, options: ownerOptions });
  } else {
    throw new Error(
      "Use a migration URL authenticated as neondb_owner; the fixture will not create or alter a pre-existing role.",
    );
  }

  const ownerAccess = (await ownerPool.query(`
    SELECT current_user,
           has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_schema,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect
  `)).rows[0];
  assert.equal(ownerAccess.current_user, "neondb_owner",
    "migrations and their objects must be created by neondb_owner");
  if (!ownerAccess.can_connect) {
    await admin.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(identity.database)} TO neondb_owner`);
    ownerDatabaseConnectGranted = true;
  }
  if (!ownerAccess.can_create_schema) {
    await admin.query(`GRANT CREATE ON DATABASE ${quoteIdentifier(identity.database)} TO neondb_owner`);
    ownerDatabaseCreateGranted = true;
  }

  assert.equal((await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = $1", [PARTNER_CLAIM_HASH_OWNER],
  )).rowCount, 0,
  `${PARTNER_CLAIM_HASH_OWNER} must not pre-exist on the disposable migration branch`);

  const runtimeRole = (await admin.query(
    "SELECT rolcanlogin FROM pg_roles WHERE rolname = 'tribes_app'",
  )).rows[0];
  let runtimeConnectionString = process.env.TRIBES_PARTNER_TEST_RUNTIME_DATABASE_URL;
  if (runtimeRole) {
    assert.equal(runtimeRole.rolcanlogin, true,
      "a pre-existing tribes_app must already have LOGIN; the fixture never changes its attrs");
    if (!runtimeConnectionString) {
      throw new Error(
        "Set TRIBES_PARTNER_TEST_RUNTIME_DATABASE_URL to a branch-only URL authenticated as the existing tribes_app role.",
      );
    }
  } else {
    const password = randomBytes(32).toString("hex");
    const creator = identity.current_user_is_superuser ? admin : ownerPool;
    await creator.query(`
      CREATE ROLE tribes_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE
        NOREPLICATION NOINHERIT PASSWORD '${password}'
    `);
    createdRoles.add("tribes_app");
    const runtimeUrl = new URL(migrationDatabaseUrl);
    runtimeUrl.username = "tribes_app";
    runtimeUrl.password = password;
    runtimeConnectionString = runtimeUrl.toString();
  }
  const runtimeCanConnect = (await ownerPool.query(
    "SELECT has_database_privilege('tribes_app', current_database(), 'CONNECT') AS allowed",
  )).rows[0].allowed;
  if (!runtimeCanConnect) {
    await ownerPool.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(identity.database)} TO tribes_app`);
    runtimeDatabaseConnectGranted = true;
  }

  runtimePool = new pg.Pool({ connectionString: runtimeConnectionString });
  scopedPools.add(runtimePool);
  assert.deepEqual((await runtimePool.query(
    "SELECT current_user, session_user, current_database() AS database",
  )).rows[0], {
    current_user: "tribes_app",
    session_user: "tribes_app",
    database: "neondb",
  }, "runtime assertions use a separate tribes_app login rather than SET ROLE");

  const schema = `owner_migration_test_${randomUUID().replaceAll("-", "")}`;
  await ownerPool.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
  schemas.push(schema);
  const schemaOptions = ownerOptions
    ? `${ownerOptions} -c search_path=${schema}`
    : `-c search_path=${schema}`;
  const pool = new pg.Pool({ connectionString: ownerConnectionString, options: schemaOptions });
  scopedPools.add(pool);
  return {
    admin,
    pool,
    ownerPool,
    runtimePool,
    schema,
    createdRoles,
    async createTestRole(roleName, sql) {
      assert.equal((await admin.query(
        "SELECT 1 FROM pg_roles WHERE rolname = $1", [roleName],
      )).rowCount, 0, `test role ${roleName} must be new`);
      await ownerPool.query(sql);
      createdRoles.add(roleName);
    },
    async createSchemaPool() {
      const scopedSchema = `owner_migration_test_${randomUUID().replaceAll("-", "")}`;
      await ownerPool.query(`CREATE SCHEMA ${quoteIdentifier(scopedSchema)}`);
      schemas.push(scopedSchema);
      const scopedPool = new pg.Pool({
        connectionString: ownerConnectionString,
        options: ownerOptions
          ? `${ownerOptions} -c search_path=${scopedSchema}`
          : `-c search_path=${scopedSchema}`,
      });
      scopedPools.add(scopedPool);
      return { pool: scopedPool, schema: scopedSchema };
    },
    async dropCreatedRoles(roleNames, cleanupSchema) {
      for (const roleName of roleNames) {
        if (roleName === PARTNER_CLAIM_HASH_OWNER) {
          await ownerPool.query(`REVOKE ALL PRIVILEGES ON SCHEMA ${quoteIdentifier(cleanupSchema)} FROM ${quoteIdentifier(roleName)}`);
          await ownerPool.query(`REVOKE SELECT, UPDATE ON TABLE ${quoteIdentifier(cleanupSchema)}.partner_event_participant_claim_token_hashes FROM ${quoteIdentifier(roleName)}`);
          await ownerPool.query(`REVOKE INSERT (token_hash) ON TABLE ${quoteIdentifier(cleanupSchema)}.partner_event_participant_claim_token_hashes FROM ${quoteIdentifier(roleName)}`);
          await ownerPool.query(`REVOKE EXECUTE ON FUNCTION ${quoteIdentifier(cleanupSchema)}.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) FROM ${quoteIdentifier(roleName)}`);
        }
      }
      for (const roleName of [...roleNames].reverse()) {
        await admin.query(`DROP ROLE IF EXISTS ${quoteIdentifier(roleName)}`);
        createdRoles.delete(roleName);
      }
    },
  };
}

async function snapshotClaimHashOwnerState(pool, schema) {
  const roleResult = await pool.query(
    "SELECT oid, to_jsonb(role_info) AS role FROM pg_roles role_info WHERE rolname = $1",
    [PARTNER_CLAIM_HASH_OWNER],
  );
  if (roleResult.rowCount === 0) return { role: null, memberships: [], objects: null };
  const oid = roleResult.rows[0].oid;
  const memberships = (await pool.query(`
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'granted_role', granted.rolname,
      'member_role', member.rolname,
      'grantor', grantor.rolname,
      'admin_option', membership.admin_option,
      'inherit_option', membership.inherit_option,
      'set_option', membership.set_option
    ) ORDER BY granted.rolname, member.rolname, grantor.rolname), '[]'::jsonb) AS state
    FROM pg_auth_members membership
    JOIN pg_roles granted ON granted.oid = membership.roleid
    JOIN pg_roles member ON member.oid = membership.member
    JOIN pg_roles grantor ON grantor.oid = membership.grantor
    WHERE membership.roleid = $1 OR membership.member = $1
  `, [oid])).rows[0].state;
  const objects = (await pool.query(`
    SELECT jsonb_build_object(
      'schema', (SELECT jsonb_build_object('owner', owner.rolname, 'acl', namespace.nspacl::text)
                 FROM pg_namespace namespace JOIN pg_roles owner ON owner.oid = namespace.nspowner
                 WHERE namespace.nspname = $1),
      'table', (SELECT jsonb_build_object(
                  'owner', owner.rolname,
                  'acl', relation.relacl::text,
                  'column_acls', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('column', attribute.attname, 'acl', attribute.attacl::text)
                                     ORDER BY attribute.attnum)
                    FROM pg_attribute attribute
                    WHERE attribute.attrelid = relation.oid AND attribute.attacl IS NOT NULL
                  ), '[]'::jsonb)
                )
                FROM pg_class relation JOIN pg_roles owner ON owner.oid = relation.relowner
                WHERE relation.oid = to_regclass(format('%I.partner_event_participant_claim_token_hashes', $1))),
      'function', (SELECT jsonb_build_object('owner', owner.rolname, 'acl', routine.proacl::text)
                   FROM pg_proc routine JOIN pg_roles owner ON owner.oid = routine.proowner
                   WHERE routine.pronamespace = to_regnamespace($1)
                     AND routine.proname = 'record_partner_participant_claim_token_hash'
                     AND routine.pronargs = 3)
    ) AS state
  `, [schema])).rows[0].state;
  return { role: roleResult.rows[0].role, memberships, objects };
}

async function claimHashFunctionBasics(pool, schema) {
  return (await pool.query(`
    SELECT pg_get_userbyid(routine.proowner) AS function_owner,
           routine.prosecdef AS security_definer,
           routine.provolatile = 'v' AS volatile,
           routine.proconfig @> ARRAY['search_path=pg_catalog']::text[] AS pinned_search_path,
           EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(routine.proacl, acldefault('f', routine.proowner))) acl
             WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
           ) AS public_can_execute
    FROM pg_proc routine
    WHERE routine.pronamespace = to_regnamespace($1)
      AND routine.proname = 'record_partner_participant_claim_token_hash'
      AND routine.pronargs = 3
  `, [schema])).rows[0];
}

integrationTest("migration runner applies multi-statement SQL atomically and skips recorded migrations", async t => {
  const { pool, schema } = await fixture(t);
  await pool.query(`CREATE TABLE ${quoteIdentifier(schema)}.schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await pool.query("INSERT INTO schema_migrations (name) VALUES ('1012_legacy_without_checksum.sql')");
  const appliedMigration = {
    name: "9000_runner_probe.sql",
    sql: `CREATE TABLE migration_runner_probe (value TEXT);
          DO $$ BEGIN INSERT INTO migration_runner_probe VALUES ('created in DO'); END $$;`,
  };
  const checksumMigration = {
    name: "1013_migration_content_checksums.sql",
    sql: await readFile(new URL("../migrations/1013_migration_content_checksums.sql", import.meta.url), "utf8"),
  };
  const probeMigrations = [appliedMigration, checksumMigration];
  await runMigrations({ pool, migrations: probeMigrations });
  assert.equal((await pool.query("SELECT value FROM migration_runner_probe")).rows[0].value, "created in DO");
  await pool.query("UPDATE migration_runner_probe SET value = 'preserve on re-run'");
  await runMigrations({ pool, migrations: probeMigrations });
  assert.equal((await pool.query("SELECT value FROM migration_runner_probe")).rows[0].value, "preserve on re-run");
  assert.equal((await pool.query(
    `SELECT count(*)::int AS count FROM ${quoteIdentifier(schema)}.schema_migrations WHERE name = $1`,
    [appliedMigration.name])).rows[0].count, 1);
  const checksums = (await pool.query(
    `SELECT name, checksum FROM ${quoteIdentifier(schema)}.schema_migrations
     WHERE name = ANY($1::text[]) ORDER BY name`,
     [["1012_legacy_without_checksum.sql", appliedMigration.name, checksumMigration.name]])).rows;
  assert.equal(checksums.find(row => row.name === "1012_legacy_without_checksum.sql").checksum, null,
    "unknown historical SQL is not falsely attested with a checksum");
  assert.equal(checksums.find(row => row.name === appliedMigration.name).checksum,
    createHash("sha256").update(appliedMigration.sql).digest("hex"),
  "migrations executed during this run are backfilled only after their exact SQL is known");
  assert.equal(checksums.find(row => row.name === checksumMigration.name).checksum,
    createHash("sha256").update(checksumMigration.sql).digest("hex"));

  const postCutoverMigration = {
    name: "1014_runner_probe.sql",
    sql: "CREATE TABLE post_checksum_migration_probe (value INTEGER);",
  };
  await runMigrations({ pool, migrations: [checksumMigration, postCutoverMigration] });
  const postCutoverChecksum = createHash("sha256").update(postCutoverMigration.sql).digest("hex");
  await pool.query(
    `UPDATE ${quoteIdentifier(schema)}.schema_migrations SET checksum = NULL WHERE name = $1`,
    [postCutoverMigration.name]);
  await assert.rejects(
    runMigrations({ pool, migrations: [postCutoverMigration] }), /missing its required content checksum/,
    "post-1013 migrations cannot be accepted without their required checksum",
  );
  await pool.query(
    `UPDATE ${quoteIdentifier(schema)}.schema_migrations SET checksum = $2 WHERE name = $1`,
    [postCutoverMigration.name, "a".repeat(64)]);
  await assert.rejects(
    runMigrations({ pool, migrations: [postCutoverMigration] }), /changed after application/,
    "post-1013 migrations reject a divergent checksum",
  );
  await pool.query(
    `UPDATE ${quoteIdentifier(schema)}.schema_migrations SET checksum = $2 WHERE name = $1`,
    [postCutoverMigration.name, postCutoverChecksum]);

  const checksumConstraint = (await pool.query(
    `SELECT conname FROM pg_constraint
     WHERE conrelid = to_regclass($1) AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%checksum%' LIMIT 1`,
    [`${quoteIdentifier(schema)}.schema_migrations`])).rows[0].conname;
  await pool.query(`ALTER TABLE ${quoteIdentifier(schema)}.schema_migrations DROP CONSTRAINT ${quoteIdentifier(checksumConstraint)}`);
  await pool.query(
    `UPDATE ${quoteIdentifier(schema)}.schema_migrations SET checksum = 'invalid' WHERE name = $1`,
    [postCutoverMigration.name]);
  await assert.rejects(
    runMigrations({ pool, migrations: [postCutoverMigration] }), /invalid content checksum/,
    "malformed checksums in a legacy ledger without the CHECK constraint are rejected",
  );

  await assert.rejects(runMigrations({ pool, migrations: [{
    ...appliedMigration, sql: `${appliedMigration.sql}\n-- changed after application`,
  }] }), /changed after application/);
  assert.equal((await pool.query("SELECT value FROM migration_runner_probe")).rows[0].value, "preserve on re-run",
    "changed content is rejected before it can execute");

  const failedMigration = {
    name: "9001_runner_failure.sql",
    sql: `CREATE TABLE migration_runner_rollback_probe (id INTEGER);
          DO $$ BEGIN RAISE EXCEPTION 'intentional migration failure'; END $$;`,
  };
  await assert.rejects(runMigrations({ pool, migrations: [failedMigration] }), /intentional migration failure/);
  assert.equal((await pool.query("SELECT to_regclass('migration_runner_rollback_probe') AS relation")).rows[0].relation, null,
    "DDL earlier in the failed file is rolled back");
  assert.equal((await pool.query(
    `SELECT count(*)::int AS count FROM ${quoteIdentifier(schema)}.schema_migrations WHERE name = $1`,
    [failedMigration.name])).rows[0].count, 0,
    "a failed SQL file must never be recorded as applied");
});

integrationTest("concurrent migration runners serialize across the 1013 checksum transition", async t => {
  const { pool, schema } = await fixture(t);
  await pool.query(`CREATE TABLE ${quoteIdentifier(schema)}.schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  assert.equal((await pool.query(
    `SELECT count(*)::int AS count FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = 'schema_migrations' AND column_name = 'checksum'`,
    [schema])).rows[0].count, 0, "both runner instances start before the checksum column exists");

  const checksumMigration = {
    name: "1013_migration_content_checksums.sql",
    sql: await readFile(new URL("../migrations/1013_migration_content_checksums.sql", import.meta.url), "utf8"),
  };
  const runnerPoolA = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  const runnerPoolB = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  t.after(async () => { await runnerPoolA.end(); await runnerPoolB.end(); });

  let connected = 0;
  let releaseConnections;
  const connectionsReady = new Promise(resolve => { releaseConnections = resolve; });
  let signalRunnerBSetup;
  const runnerBSetupCommitted = new Promise(resolve => { signalRunnerBSetup = resolve; });
  let signalRunnerBObservedMissing;
  const runnerBObservedMissing = new Promise(resolve => { signalRunnerBObservedMissing = resolve; });
  let signalMigrationSqlStarted;
  const migrationSqlStarted = new Promise(resolve => { signalMigrationSqlStarted = resolve; });

  function synchronizedPool(rawPool, runner) {
    return {
      async connect() {
        const client = await rawPool.connect();
        connected += 1;
        if (connected === 2) releaseConnections();
        await connectionsReady;

        let setupTableCreated = false;
        let checksumMigrationStarted = false;
        const wrapped = {
          async query(queryText, values) {
            const result = await client.query(queryText, values);
            if (queryText.includes("CREATE TABLE IF NOT EXISTS") && queryText.includes("schema_migrations")) {
              setupTableCreated = true;
            }
            if (runner === "A" && queryText === checksumMigration.sql) {
              checksumMigrationStarted = true;
              signalMigrationSqlStarted();
              await runnerBObservedMissing;
            }
            if (queryText === "COMMIT" && setupTableCreated && !checksumMigrationStarted) {
              setupTableCreated = false;
              if (runner === "A") {
                await runnerBSetupCommitted;
              } else {
                signalRunnerBSetup();
                await migrationSqlStarted;
                const observed = await runnerPoolB.query(
                  `SELECT EXISTS (
                     SELECT 1 FROM information_schema.columns
                     WHERE table_schema = $1 AND table_name = 'schema_migrations' AND column_name = 'checksum'
                   ) AS present`, [schema]);
                assert.equal(observed.rows[0].present, false,
                  "runner B observes the pre-commit schema while runner A holds the migration lock");
                signalRunnerBObservedMissing();
              }
            }
            return result;
          },
          release() { client.release(); },
        };
        return wrapped;
      },
    };
  }

  const [runA, runB] = await Promise.all([
    runMigrations({ pool: synchronizedPool(runnerPoolA, "A"), migrations: [checksumMigration] }),
    runMigrations({ pool: synchronizedPool(runnerPoolB, "B"), migrations: [checksumMigration] }),
  ]);
  assert.equal(runA.checksumsEnabled, true);
  assert.equal(runB.checksumsEnabled, true);
  assert.equal(runA.applied.length + runB.applied.length, 1, "only one runner applies migration 1013");
  const ledgerRows = await pool.query(
    `SELECT name, checksum FROM ${quoteIdentifier(schema)}.schema_migrations WHERE name = $1`,
    [checksumMigration.name]);
  assert.equal(ledgerRows.rowCount, 1, "migration 1013 has one ledger row");
  assert.equal(ledgerRows.rows[0].checksum, createHash("sha256").update(checksumMigration.sql).digest("hex"));
  assert.equal((await pool.query(
    `SELECT count(*)::int AS count FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = 'schema_migrations' AND column_name = 'checksum'`,
    [schema])).rows[0].count, 1);
});

migrationIntegrationTest("1014 transfers function ownership through the Neon membership and 1015 applies runtime least-privilege grants", async t => {
  const fixtureData = await neonCompatibleMigrationFixture(t);
  const { admin, pool, ownerPool, runtimePool, schema, createSchemaPool } = fixtureData;
  const migration = {
    name: "1014_partner_claim_hash_function_owner.sql",
    sql: await readFile(new URL("1014_partner_claim_hash_function_owner.sql", migrations), "utf8"),
  };
  const historicalChecksum = "fb9cc1f0d0db33f281e58ccae3aeb1ec17621db965f55ef11ef5367d0bed5e47";
  const before1014 = await readMigrationEntriesThrough("1013_migration_content_checksums.sql");

  const historical = await createSchemaPool();
  await runMigrations({ pool: historical.pool, migrations: before1014 });
  await historical.pool.query(
    "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
    [migration.name, historicalChecksum]);
  const historicalLedgerBefore = (await historical.pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows;
  const historicalRerun = await runMigrations({ pool: historical.pool, migrations: [migration] });
  assert.deepEqual(historicalRerun.applied, [], "the exact historical digest is recognized only on an existing ledger row");
  assert.deepEqual((await historical.pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows, historicalLedgerBefore,
  "the runner preserves all historical ledger rows and checksums");
  assert.equal((await admin.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname = $1", [PARTNER_CLAIM_HASH_OWNER])).rows[0].count, 0,
    "recognizing an already-recorded historical checksum does not run or create the owner role");

  const divergent = await createSchemaPool();
  await divergent.pool.query(`CREATE TABLE schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, checksum TEXT
  )`);
  await divergent.pool.query(
    "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2), ($3, $4)",
    [migration.name, "a".repeat(64), "1014_other_migration.sql", historicalChecksum]);
  const divergentLedgerBefore = (await divergent.pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows;
  await assert.rejects(runMigrations({ pool: divergent.pool, migrations: [migration] }), /changed after application/,
    "an unknown or divergent digest for the 1014 file is rejected");
  await assert.rejects(runMigrations({ pool: divergent.pool, migrations: [{
    name: "1014_other_migration.sql", sql: "SELECT 1;",
  }] }), /changed after application/,
  "the 1014 historical digest is not accepted for a different migration name");
  assert.deepEqual((await divergent.pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows, divergentLedgerBefore,
  "checksum rejection leaves the ledger unchanged");

  await runMigrations({ pool, migrations: before1014 });
  const table = `${quoteIdentifier(schema)}.partner_event_participant_claim_token_hashes`;
  const routine = `${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT)`;
  const membershipParent = `claim_hash_parent_${randomUUID().replaceAll("-", "")}`;
  const membershipMember = `claim_hash_member_${randomUUID().replaceAll("-", "")}`;
  await fixtureData.createTestRole(PARTNER_CLAIM_HASH_OWNER,
    `CREATE ROLE ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`);
  await fixtureData.createTestRole(membershipParent,
    `CREATE ROLE ${quoteIdentifier(membershipParent)} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`);
  await fixtureData.createTestRole(membershipMember,
    `CREATE ROLE ${quoteIdentifier(membershipMember)} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`);
  // Both extra edges can be created by neondb_owner using its automatic ADMIN
  // option on the newly-created target role; neither needs superuser attributes.
  await ownerPool.query(`GRANT ${quoteIdentifier(membershipParent)} TO ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} WITH ADMIN OPTION`);
  await ownerPool.query(`GRANT ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} TO ${quoteIdentifier(membershipMember)} WITH ADMIN OPTION`);
  await ownerPool.query(`GRANT ALL PRIVILEGES ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} WITH GRANT OPTION`);
  await ownerPool.query(`GRANT SELECT, UPDATE ON TABLE ${table} TO ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} WITH GRANT OPTION`);
  await ownerPool.query(`GRANT INSERT (token_hash) ON TABLE ${table} TO ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} WITH GRANT OPTION`);
  await ownerPool.query(`GRANT EXECUTE ON FUNCTION ${routine} TO ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} WITH GRANT OPTION`);

  const collisionBefore = await snapshotClaimHashOwnerState(admin, schema);
  const ledgerBeforeCollision = (await pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows;
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM schema_migrations WHERE name = $1", [migration.name])).rows[0].count, 0,
    "the collision attempt is a pending migration, not an already-recorded row");
  await assert.rejects(runMigrations({ pool, migrations: [migration] }),
    /Role tribes_partner_claim_hash_owner may have only the automatic neondb_owner ADMIN TRUE \/ SET FALSE \/ INHERIT FALSE membership/);
  assert.deepEqual(await snapshotClaimHashOwnerState(admin, schema), collisionBefore,
    "the role attributes, memberships, object ACLs, and ownership state remain fully equivalent");
  assert.equal(String((await admin.query("SELECT oid FROM pg_roles WHERE rolname = $1", [PARTNER_CLAIM_HASH_OWNER])).rows[0].oid),
    String(collisionBefore.role.oid), "the existing role was neither dropped nor recreated");
  assert.deepEqual((await pool.query(
    "SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name")).rows, ledgerBeforeCollision,
  "a failed collision attempt does not add or update ledger rows");
  await fixtureData.dropCreatedRoles([
    PARTNER_CLAIM_HASH_OWNER, membershipParent, membershipMember,
  ], schema);

  // The target role was absent at fixture start. Track the pending object
  // before migrations so cleanup covers a commit whose acknowledgement fails.
  fixtureData.createdRoles.add(PARTNER_CLAIM_HASH_OWNER);
  const [concurrentA, concurrentB] = await Promise.all([
    runMigrations({ pool, migrations: [migration] }),
    runMigrations({ pool, migrations: [migration] }),
  ]);
  assert.equal(concurrentA.applied.length + concurrentB.applied.length, 1,
    "concurrent neondb_owner runners verify and record migration 1014 exactly once");
  const newChecksum = createHash("sha256").update(migration.sql).digest("hex");
  assert.notEqual(newChecksum, historicalChecksum, "the corrected file has its own content digest");
  assert.equal((await pool.query("SELECT checksum FROM schema_migrations WHERE name = $1", [migration.name])).rows[0].checksum,
    newChecksum, "a clean install records the corrected migration's exact SHA-256");
  assert.deepEqual((await runMigrations({ pool, migrations: [migration] })).applied, [],
    "re-execution skips the correctly recorded migration");

  const ownerMemberships = (await admin.query(`
    SELECT granted.rolname AS granted_role, member.rolname AS member_role,
           membership.admin_option, membership.set_option, membership.inherit_option
    FROM pg_auth_members membership
    JOIN pg_roles granted ON granted.oid = membership.roleid
    JOIN pg_roles member ON member.oid = membership.member
    WHERE membership.roleid = (SELECT oid FROM pg_roles WHERE rolname = $1)
       OR membership.member = (SELECT oid FROM pg_roles WHERE rolname = $1)
    ORDER BY granted.rolname, member.rolname
  `, [PARTNER_CLAIM_HASH_OWNER])).rows;
  assert.deepEqual(ownerMemberships, [{
    granted_role: PARTNER_CLAIM_HASH_OWNER,
    member_role: "neondb_owner",
    admin_option: true,
    set_option: false,
    inherit_option: false,
  }], "1014 preserves only PostgreSQL's automatic administrative membership");
  const expected = await assertPartnerParticipantSecretFunction(pool, schema, { requireRuntimeExecute: false });
  assert.equal(expected.function_owner, PARTNER_CLAIM_HASH_OWNER);
  assert.equal(expected.owner_has_only_required_privileges, true);
  assert.equal(expected.isolated_function_owner, true);
  assert.equal(expected.runtime_isolated_from_owner, true);
  assert.equal((await admin.query("SELECT has_function_privilege('tribes_app', $1, 'EXECUTE') AS allowed", [routine])).rows[0].allowed, true,
    "1011/1012 grant EXECUTE while neondb_owner still owns the function");

  await admin.query(`GRANT ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} TO tribes_app
    WITH ADMIN FALSE, INHERIT FALSE, SET FALSE`);
  await assert.rejects(
    assertPartnerParticipantSecretFunction(pool, schema, { requireRuntimeExecute: false }),
    /function owner must have no memberships or only neondb_owner ADMIN TRUE \/ SET FALSE \/ INHERIT FALSE; tribes_app must not be a member/,
    "the validator rejects both an extra owner-role membership and tribes_app membership",
  );
  await admin.query(`REVOKE ${quoteIdentifier(PARTNER_CLAIM_HASH_OWNER)} FROM tribes_app`);
  await assertPartnerParticipantSecretFunction(pool, schema, { requireRuntimeExecute: false });

  await ownerPool.query(`GRANT USAGE ON SCHEMA ${quoteIdentifier(schema)} TO tribes_app`);
  const runtime = await runtimePool.connect();
  try {
    await runtime.query("BEGIN");
    assert.equal((await runtime.query("SELECT current_user, session_user")).rows[0].current_user, "tribes_app");
    await assert.rejects(runtime.query(`SELECT * FROM ${table}`), /permission denied/,
      "runtime cannot read the tombstone table directly");
    await runtime.query("ROLLBACK");

    await runtime.query("BEGIN");
    const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    assert.equal((await runtime.query(`SELECT ${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash($1, NULL, 1) AS inserted`, [tokenHash])).rows[0].inserted, true,
      "runtime can execute the SECURITY DEFINER function");
    const runtimeAccess = (await runtime.query(`
      SELECT has_table_privilege(current_user, $1, 'SELECT') AS can_select,
             has_table_privilege(current_user, $1, 'INSERT') AS can_insert,
             pg_has_role(current_user, $2, 'MEMBER') AS owner_membership
    `, [`${quoteIdentifier(schema)}.partner_event_participant_claim_token_hashes`, PARTNER_CLAIM_HASH_OWNER])).rows[0];
    assert.equal(runtimeAccess.can_select, false);
    assert.equal(runtimeAccess.can_insert, false);
    assert.equal(runtimeAccess.owner_membership, false);
    await runtime.query("ROLLBACK");
  } catch (error) {
    await runtime.query("ROLLBACK").catch(() => {});
      throw error;
  } finally {
    runtime.release();
  }

  const runtimeGrantsMigration = {
    name: "1015_partner_runtime_grants.sql",
    sql: await readFile(new URL("1015_partner_runtime_grants.sql", migrations), "utf8"),
  };
  await runMigrations({ pool, migrations: [runtimeGrantsMigration] });
  await pool.query(runtimeGrantsMigration.sql);
  const runtimeGrants = (await pool.query(`
    SELECT
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_event_participant_claim_token_hashes', $1::text)), 'SELECT') AS hash_table_select,
      has_column_privilege('tribes_app', to_regclass(format('%I.partner_event_participant_claim_token_hashes', $1::text)), 'token_hash', 'SELECT') AS hash_column_select,
      has_table_privilege('tribes_app', to_regclass(format('%I.schema_migrations', $1::text)), 'SELECT') AS ledger_select,
      has_function_privilege('tribes_app', routine.oid, 'EXECUTE') AS claim_function_execute,
      EXISTS (
        SELECT 1 FROM aclexplode(COALESCE(routine.proacl, acldefault('f', routine.proowner))) acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
      ) AS claim_function_public_execute,
      has_table_privilege('tribes_app', 'partner_rate_limits', 'SELECT') AS rate_limit_table_select,
      has_column_privilege('tribes_app', 'partner_rate_limits', 'window_start', 'SELECT') AS rate_window_select,
      has_column_privilege('tribes_app', 'partner_rate_limits', 'application_id', 'SELECT') AS rate_application_select,
      has_table_privilege('tribes_app', 'partner_audit_logs', 'SELECT') AS audit_table_select,
      has_column_privilege('tribes_app', 'partner_audit_logs', 'resource_id', 'SELECT') AS audit_resource_select,
      has_column_privilege('tribes_app', 'partner_audit_logs', 'credential_id', 'SELECT') AS audit_credential_select,
      has_table_privilege('tribes_app', 'partner_event_participant_audit_aggregates', 'SELECT') AS aggregate_table_select,
      has_column_privilege('tribes_app', 'partner_event_participant_audit_aggregates', 'occurrence_count', 'SELECT') AS aggregate_count_select,
      has_column_privilege('tribes_app', 'partner_event_participant_audit_aggregates', 'partner_id', 'SELECT') AS aggregate_partner_select,
      has_table_privilege('tribes_app', 'partner_participant_retention_runs', 'SELECT') AS retention_table_select,
      has_column_privilege('tribes_app', 'partner_participant_retention_runs', 'completed_at', 'SELECT') AS retention_completed_select,
      has_column_privilege('tribes_app', 'partner_participant_retention_runs', 'id', 'SELECT') AS retention_id_select,
      has_table_privilege('tribes_app', 'partners', 'SELECT') AS partner_table_select,
      has_table_privilege('tribes_app', 'partners', 'INSERT') AS partner_table_insert,
      has_table_privilege('tribes_app', 'partners', 'UPDATE') AS partner_table_update,
      has_table_privilege('tribes_app', 'partners', 'DELETE') AS partner_table_delete,
      has_sequence_privilege('tribes_app', to_regclass(format('%I.email_queue_id_seq', $1)), 'USAGE') AS email_sequence_usage,
      has_sequence_privilege('tribes_app', to_regclass(format('%I.email_queue_id_seq', $1)), 'SELECT') AS email_sequence_select
    FROM pg_proc routine
    WHERE routine.pronamespace = to_regnamespace($1)
      AND routine.proname = 'record_partner_participant_claim_token_hash'
      AND routine.pronargs = 3
  `, [schema])).rows[0];
  assert.deepEqual(runtimeGrants, {
    hash_table_select: false,
    hash_column_select: false,
    ledger_select: false,
    claim_function_execute: true,
    claim_function_public_execute: false,
    rate_limit_table_select: false,
    rate_window_select: true,
    rate_application_select: true,
    audit_table_select: false,
    audit_resource_select: true,
    audit_credential_select: false,
    aggregate_table_select: false,
    aggregate_count_select: true,
    aggregate_partner_select: false,
    retention_table_select: false,
    retention_completed_select: true,
    retention_id_select: false,
    partner_table_select: true,
    partner_table_insert: true,
    partner_table_update: true,
    partner_table_delete: false,
    email_sequence_usage: true,
    email_sequence_select: false,
  });

  const keyDeliveryMigration = {
    name: "1016_partner_admin_key_delivery.sql",
    sql: await readFile(new URL("1016_partner_admin_key_delivery.sql", migrations), "utf8"),
  };
  await runMigrations({ pool, migrations: [keyDeliveryMigration] });
  await pool.query(keyDeliveryMigration.sql);
  const deliveryGrants = (await pool.query(`
    SELECT
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'SELECT') AS delivery_select,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'INSERT') AS delivery_insert,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'UPDATE') AS delivery_update,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'DELETE') AS delivery_delete,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_admin_audit_logs', $1::text)), 'INSERT') AS admin_audit_insert,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_admin_audit_logs', $1::text)), 'SELECT') AS admin_audit_select
  `, [schema])).rows[0];
  assert.deepEqual(deliveryGrants, {
    delivery_select: true,
    delivery_insert: true,
    delivery_update: true,
    delivery_delete: false,
    admin_audit_insert: true,
    admin_audit_select: false,
  });

  const socialProvisioningMigration = {
    name: "1017_partner_social_provisioning.sql",
    sql: await readFile(new URL("1017_partner_social_provisioning.sql", migrations), "utf8"),
  };
  await runMigrations({ pool, migrations: [socialProvisioningMigration] });
  const socialProvisioningGrants = (await pool.query(`
    SELECT has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_tribe_provision_requests', $1::text)), 'SELECT') AS provision_select,
           has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_tribe_provision_requests', $1::text)), 'INSERT') AS provision_insert,
           has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_provision_previews', $1::text)), 'DELETE') AS provision_preview_delete,
           has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_member_invitations', $1::text)), 'UPDATE') AS member_invite_update,
           has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_invitation_previews', $1::text)), 'DELETE') AS member_preview_delete,
           has_table_privilege('tribes_app', to_regclass(format('%I.partner_social_email_rate_limits', $1::text)), 'INSERT') AS rate_limit_insert,
           has_table_privilege('tribes_app', to_regclass(format('%I.schema_migrations', $1::text)), 'SELECT') AS ledger_select
  `, [schema])).rows[0];
  assert.deepEqual(socialProvisioningGrants, {
    provision_select: true, provision_insert: true, provision_preview_delete: true,
    member_invite_update: true, member_preview_delete: true, rate_limit_insert: true, ledger_select: false,
  });

  const tribesApp = await runtimePool.connect();
  try {
    assert.deepEqual((await tribesApp.query("SELECT current_user, session_user")).rows[0], {
      current_user: "tribes_app",
      session_user: "tribes_app",
    });
    await assert.rejects(tribesApp.query(`SELECT * FROM ${table}`), /permission denied/,
      "tribes_app cannot read the tombstone table directly");

    await tribesApp.query("BEGIN");
    const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    assert.equal((await tribesApp.query(
      `SELECT ${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash($1, NULL, 1) AS inserted`,
      [tokenHash])).rows[0].inserted, true,
    "tribes_app can execute the SECURITY DEFINER function");
    assert.equal((await tribesApp.query(
      `SELECT ${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash($1, NULL, 1) AS inserted`,
      [tokenHash])).rows[0].inserted, false,
    "the function preserves insert-once semantics");
    await assert.rejects(
      tribesApp.query(`SELECT name FROM ${quoteIdentifier(schema)}.schema_migrations LIMIT 1`),
      /permission denied/,
      "tribes_app cannot read the migration ledger",
    );
    await tribesApp.query("ROLLBACK");
  } catch (error) {
    await tribesApp.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    tribesApp.release();
  }
});

runtimeRoleIntegrationTest("runtime tombstone access is non-owner INSERT-only and not enumerable", async t => {
  assert.equal(new URL(databaseUrl).pathname, "/tribes_partner_test", "Use exclusivamente o banco isolado tribes_partner_test.");
  const pool = new pg.Pool({ connectionString: databaseUrl });
  t.after(() => pool.end());
  const runtimePool = new pg.Pool({ connectionString: runtimeDatabaseUrl });
  t.after(() => runtimePool.end());
  const targets = await assertMatchingDatabaseTargets(runtimePool, pool);
  await assertAppliedMigrationsVisible(pool, targets.runtime.schema, [
    "1012_repair_partner_claim_hash_function.sql", "1016_partner_admin_key_delivery.sql",
    "1017_partner_social_provisioning.sql",
  ]);
  await assert.rejects(
    runtimePool.query(`SELECT name FROM ${quoteIdentifier(targets.runtime.schema)}.schema_migrations LIMIT 1`),
    /permission denied/,
    "the runtime role has no SELECT access to schema_migrations after startup",
  );
  const checksumRecord = (await pool.query(
    `SELECT checksum FROM ${quoteIdentifier(targets.runtime.schema)}.schema_migrations
     WHERE name = '1013_migration_content_checksums.sql'`)).rows[0];
  assert.match(checksumRecord?.checksum ?? "", /^[a-f0-9]{64}$/,
    "the backend runner records the exact content hash for newly applied migrations");
  const deliveryAcl = (await pool.query(`
    SELECT
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'SELECT') AS delivery_select,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'INSERT') AS delivery_insert,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'UPDATE') AS delivery_update,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_credential_deliveries', $1::text)), 'DELETE') AS delivery_delete,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_admin_audit_logs', $1::text)), 'INSERT') AS admin_audit_insert,
      has_table_privilege('tribes_app', to_regclass(format('%I.partner_admin_audit_logs', $1::text)), 'SELECT') AS admin_audit_select
  `, [targets.runtime.schema])).rows[0];
  assert.deepEqual(deliveryAcl, {
    delivery_select: true, delivery_insert: true, delivery_update: true, delivery_delete: false,
    admin_audit_insert: true, admin_audit_select: false,
  });
  const functionContract = await assertPartnerParticipantSecretFunction(runtimePool, targets.runtime.schema);
  assert.equal(functionContract.security_definer, true);
  assert.equal(functionContract.public_can_execute, false);

  const runtimeClient = await runtimePool.connect();
  try {
    await runtimeClient.query("BEGIN");
    const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    assert.equal((await runtimeClient.query(
      "SELECT record_partner_participant_claim_token_hash($1, NULL, 1) AS inserted", [tokenHash])).rows[0].inserted, true);
    assert.equal((await runtimeClient.query(
      "SELECT record_partner_participant_claim_token_hash($1, NULL, 1) AS inserted", [tokenHash])).rows[0].inserted, false,
    "the configured runtime user can call the function and gets its idempotent result");
    await runtimeClient.query("ROLLBACK");
  } catch (error) {
    await runtimeClient.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    runtimeClient.release();
  }

  const access = (await pool.query(`
    SELECT runtime_role.rolsuper,
           runtime_role.rolbypassrls,
           table_info.relowner = runtime_role.oid AS owns_table,
           pg_has_role(runtime_role.oid, table_info.relowner, 'MEMBER') AS can_assume_owner,
           EXISTS (
             SELECT 1 FROM pg_roles member_role
             WHERE member_role.oid <> runtime_role.oid
               AND pg_has_role(runtime_role.oid, member_role.oid, 'MEMBER')
           ) AS has_role_memberships,
           has_table_privilege(runtime_role.oid, table_info.oid, 'SELECT') AS can_select,
           has_table_privilege(runtime_role.oid, table_info.oid, 'INSERT') AS can_insert,
           has_table_privilege(runtime_role.oid, table_info.oid, 'UPDATE') AS can_update,
           has_table_privilege(runtime_role.oid, table_info.oid, 'DELETE') AS can_delete,
           has_table_privilege(runtime_role.oid, table_info.oid, 'TRUNCATE') AS can_truncate,
           has_table_privilege(runtime_role.oid, table_info.oid, 'REFERENCES') AS can_reference,
           has_table_privilege(runtime_role.oid, table_info.oid, 'TRIGGER') AS can_trigger,
           EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(
               table_info.relacl, acldefault('r', table_info.relowner)
             )) acl WHERE acl.grantee = 0
           ) AS public_access,
           has_function_privilege(runtime_role.oid, runtime_function.oid, 'EXECUTE') AS can_execute,
           EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(
               runtime_function.proacl, acldefault('f', runtime_function.proowner)
             )) acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
           ) AS public_function_access
    FROM pg_roles runtime_role
    JOIN pg_class table_info ON table_info.oid = 'public.partner_event_participant_claim_token_hashes'::regclass
    JOIN pg_proc runtime_function
      ON runtime_function.pronamespace = table_info.relnamespace
     AND runtime_function.proname = 'record_partner_participant_claim_token_hash'
     AND runtime_function.pronargs = 3
    WHERE runtime_role.rolname = $1`, [process.env.DATABASE_RUNTIME_ROLE])).rows[0];
  assert.ok(access, "the configured runtime role and tombstone table exist after backend migrations");
  assert.equal(access.rolsuper, false);
  assert.equal(access.rolbypassrls, false);
  assert.equal(access.owns_table, false);
  assert.equal(access.can_assume_owner, false);
  assert.equal(access.has_role_memberships, false);
  assert.equal(access.can_execute, true);
  assert.equal(access.public_function_access, false);
  for (const privilege of ["can_select", "can_insert", "can_update", "can_delete", "can_truncate", "can_reference", "can_trigger", "public_access"]) {
    assert.equal(access[privilege], false, `${privilege} must be denied`);
  }
});

integrationTest("foundation migration preserves existing social records and supports clean installation", async t => {
  const { pool } = await fixture(t);
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
  for (const file of files.filter(name => !partnerMigrationFiles.includes(name) &&
    name !== "1014_partner_claim_hash_function_owner.sql" && name !== "1015_partner_runtime_grants.sql")) {
    await pool.query(await readFile(new URL(file, migrations), "utf8"));
  }
  const user = (await pool.query("INSERT INTO users (display_name, email, password_hash) VALUES ('Existing user', 'existing@example.test', 'preserved-hash') RETURNING *")).rows[0];
  const tribe = (await pool.query("INSERT INTO tribes (name, description, category, format, city, created_by, moderator_id) VALUES ('Existing tribe', 'Existing community', 'Games', 'Online', 'Belo Horizonte', $1, $1) RETURNING *", [user.id])).rows[0];
  await pool.query("INSERT INTO tribe_memberships (tribe_id, user_id) VALUES ($1, $2)", [tribe.id, user.id]);
  const before = (await pool.query("SELECT row_to_json(m) AS data FROM tribe_memberships m")).rows;
  await applyFoundation(pool);
  assert.deepEqual((await pool.query("SELECT * FROM users WHERE id = $1", [user.id])).rows[0], user);
  assert.deepEqual((await pool.query("SELECT * FROM tribes WHERE id = $1", [tribe.id])).rows[0], tribe);
  assert.deepEqual((await pool.query("SELECT row_to_json(m) AS data FROM tribe_memberships m")).rows, before);
  await pool.query("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  for (const file of resourceMigrationFiles) await pool.query(await readFile(new URL(file, migrations), "utf8"));
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM partner_events")).rows[0].count, 0);
  const clean = await fixture(t);
  await clean.pool.query(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  for (const file of files.filter(name => name !== "1014_partner_claim_hash_function_owner.sql" &&
    name !== "1015_partner_runtime_grants.sql")) {
    await clean.pool.query(await readFile(new URL(file, migrations), "utf8"));
  }
  assert.equal((await clean.pool.query("SELECT count(*)::int AS count FROM users")).rows[0].count, 0);
});

integrationTest("consent migration refuses to bless a legacy social link without moderator evidence", async t => {
  const { pool } = await fixture(t);
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql") &&
    !["1005_partner_social_link_consent.sql", "1006_partner_social_link_delete_audit.sql", "1008_partner_event_participants.sql", "1009_partner_participant_secret_retention.sql", "1010_partner_event_retention_anchor.sql", "1011_partner_preview_secret_nullability.sql", "1012_repair_partner_claim_hash_function.sql", "1013_migration_content_checksums.sql", "1014_partner_claim_hash_function_owner.sql", "1015_partner_runtime_grants.sql", "1016_partner_admin_key_delivery.sql", "1017_partner_social_provisioning.sql"].includes(name)).sort();
  for (const file of files) await pool.query(await readFile(new URL(file, migrations), "utf8"));
  const user = (await pool.query(
    "INSERT INTO users (display_name, email, password_hash) VALUES ('Legacy moderator', 'legacy-link@example.test', 'test-only') RETURNING id")).rows[0];
  const socialTribe = (await pool.query(
    `INSERT INTO tribes (name, description, category, format, city, created_by, moderator_id)
     VALUES ('Legacy tribe', 'Legacy community.', 'Games', 'Online', 'Belo Horizonte', $1, $1) RETURNING id`, [user.id])).rows[0];
  const partner = (await pool.query("INSERT INTO partners (slug, name) VALUES ('legacy-link-company', 'Legacy link company') RETURNING id")).rows[0];
  const app = (await pool.query(
    "INSERT INTO partner_applications (partner_id, slug, name, scopes) VALUES ($1, 'legacy-app', 'Legacy app', ARRAY['organizers:write']) RETURNING id",
    [partner.id])).rows[0];
  await pool.query(
    `INSERT INTO partner_tribes (partner_id, application_id, external_tribe_id, social_tribe_id, name, description, category, format, city)
     VALUES ($1, $2, 'legacy-external', $3, 'Legacy tribe', 'Legacy community.', 'Games', 'Online', 'Belo Horizonte')`,
    [partner.id, app.id, socialTribe.id]);
  await assert.rejects(
    pool.query(await readFile(new URL("1005_partner_social_link_consent.sql", migrations), "utf8")),
    { code: "P0001" },
  );
  assert.equal((await pool.query("SELECT to_regclass('partner_social_tribe_link_history') AS table_name")).rows[0].table_name, null);
});

integrationTest("migrations 1009/1010 upgrade populated participant data and roll back atomically", async t => {
  const { pool } = await fixture(t);
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql") &&
    !["1009_partner_participant_secret_retention.sql", "1010_partner_event_retention_anchor.sql", "1011_partner_preview_secret_nullability.sql", "1012_repair_partner_claim_hash_function.sql", "1013_migration_content_checksums.sql", "1014_partner_claim_hash_function_owner.sql", "1015_partner_runtime_grants.sql", "1016_partner_admin_key_delivery.sql", "1017_partner_social_provisioning.sql"].includes(name)).sort();
  for (const file of files) await pool.query(await readFile(new URL(file, migrations), "utf8"));

  const marker = randomUUID();
  const userId = (await pool.query(
    "INSERT INTO users (display_name, email, password_hash) VALUES ('Migration claim owner', $1, 'test-only') RETURNING id",
    [`${marker}@example.test`])).rows[0].id;
  const socialTribeId = (await pool.query(
    `INSERT INTO tribes (name, description, category, format, city, created_by, moderator_id)
     VALUES ('Migration tribe', 'Migration fixture.', 'Games', 'Online', 'Belo Horizonte', $1, $1) RETURNING id`,
    [userId])).rows[0].id;
  const partnerId = (await pool.query(
    "INSERT INTO partners (slug, name) VALUES ($1, 'Migration partner') RETURNING id",
    [`mig-${marker.slice(0, 8)}`])).rows[0].id;
  const applicationId = (await pool.query(
    `INSERT INTO partner_applications (partner_id, slug, name, scopes)
     VALUES ($1, 'migration', 'Migration app', ARRAY['events:write', 'participants:write']) RETURNING id`,
    [partnerId])).rows[0].id;
  const partnerTribeId = (await pool.query(
    `INSERT INTO partner_tribes
       (partner_id, application_id, external_tribe_id, social_tribe_id, name, description, category, format, city)
     VALUES ($1, $2, $3, $4, 'Migration club', 'Migration fixture club.', 'Games', 'Online', 'Belo Horizonte')
     RETURNING id`, [partnerId, applicationId, `club-${marker}`, socialTribeId])).rows[0].id;
  const linkId = (await pool.query(
    `INSERT INTO partner_social_tribe_link_history
       (partner_id, application_id, partner_tribe_id, social_tribe_id_snapshot, authorized_by,
        private_at_authorization, private_data_consent)
     VALUES ($1, $2, $3, $4, $5, FALSE, FALSE) RETURNING id`,
    [partnerId, applicationId, partnerTribeId, socialTribeId, userId])).rows[0].id;
  const eventId = (await pool.query(
    `INSERT INTO partner_events
       (partner_id, application_id, partner_tribe_id, external_event_id, title, description,
        starts_at, ends_at, location)
     VALUES ($1, $2, $3, $4, 'Migration event', 'Migration fixture event.',
             clock_timestamp() + INTERVAL '1 day', clock_timestamp() + INTERVAL '1 day 2 hours', 'Online')
     RETURNING id`, [partnerId, applicationId, partnerTribeId, `event-${marker}`])).rows[0].id;
  const participantId = randomUUID();
  const consumedPreviewId = randomUUID();
  const pendingPreviewId = randomUUID();
  await pool.query(
    `INSERT INTO partner_event_participants
       (id, partner_id, application_id, partner_event_id, external_participant_id,
        claim_token_hash, claim_expires_at, claim_token_used_at, claimed_user_id, claimed_at,
        claimed_social_link_id, claimed_social_tribe_id_snapshot, claimed_social_tribe_name_snapshot,
        confirmed_preview_id)
     VALUES ($1, $2, $3, $4, 'migrated-ticket', NULL, clock_timestamp() + INTERVAL '1 day',
             clock_timestamp(), $5, clock_timestamp(), $6, $7, 'Migration tribe', $8)`,
    [participantId, partnerId, applicationId, eventId, userId, linkId, socialTribeId, consumedPreviewId]);
  const previewFields = [
    participantId, userId, linkId, socialTribeId,
    new Date(Date.now() - 1000), "Migration event", "Migration tribe", false,
  ];
  const consumedConfirmationToken = randomBytes(32).toString("base64url");
  const consumedTokenHash = createHash("sha256").update(consumedConfirmationToken).digest("hex");
  const pendingTokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
  await pool.query(
    `INSERT INTO partner_event_participant_previews
       (id, confirmation_token_hash, participant_id, requested_by, partner_social_link_id,
        social_tribe_id_snapshot, partner_event_updated_at_snapshot, partner_event_title_snapshot,
        social_tribe_name_snapshot, social_tribe_private_snapshot, expires_at, consumed_at, confirmed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp() + INTERVAL '4 minutes', clock_timestamp(), $4)`,
    [consumedPreviewId, consumedTokenHash, ...previewFields]);
  await pool.query(
    `INSERT INTO partner_event_participant_previews
       (id, confirmation_token_hash, participant_id, requested_by, partner_social_link_id,
        social_tribe_id_snapshot, partner_event_updated_at_snapshot, partner_event_title_snapshot,
        social_tribe_name_snapshot, social_tribe_private_snapshot, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp() + INTERVAL '4 minutes')`,
    [pendingPreviewId, pendingTokenHash, ...previewFields]);

  const migrationSql = await readFile(new URL("1009_partner_participant_secret_retention.sql", migrations), "utf8");
  await pool.query("CREATE TABLE partner_event_participant_audit_aggregates (migration_failure_fixture BOOLEAN)");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assert.rejects(client.query(migrationSql), { code: "42P07" });
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM partner_event_participant_previews WHERE id = $1", [pendingPreviewId])).rows[0].count, 1,
  "an unconsumed preview deletion is rolled back when the migration fails later");
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'partner_event_participants' AND column_name = 'claim_token_version'",
  )).rows[0].count, 0, "schema alterations are rolled back with the failed migration");
  await pool.query("DROP TABLE partner_event_participant_audit_aggregates");

  const upgradeClient = await pool.connect();
  try {
    await upgradeClient.query("BEGIN");
    await upgradeClient.query(migrationSql);
    await upgradeClient.query("COMMIT");
  } catch (error) {
    await upgradeClient.query("ROLLBACK");
    throw error;
  } finally {
    upgradeClient.release();
  }
  const upgradedPreview = (await pool.query(
    `SELECT consumed_at, confirmed_by, claim_token_version, claim_token_hash
     FROM partner_event_participant_previews WHERE id = $1`, [consumedPreviewId])).rows[0];
  assert.ok(upgradedPreview.consumed_at);
  assert.equal(upgradedPreview.confirmed_by, userId);
  assert.equal(upgradedPreview.claim_token_version, "1");
  assert.equal(upgradedPreview.claim_token_hash, null,
    "a consumed preview with an already-cleared secret remains idempotent without inventing a hash");
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM partner_event_participant_claim_token_hashes WHERE participant_id = $1",
    [participantId])).rows[0].count, 0, "the upgrade does not synthesize a tombstone for an unavailable legacy secret");
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM partner_event_participant_previews WHERE id = $1", [pendingPreviewId])).rows[0].count, 0);

  const sessionToken = createSessionToken();
  await pool.query(
    "INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, clock_timestamp() + INTERVAL '1 day')",
    [digestSessionToken(sessionToken), userId]);
  const repeatedConfirmation = await createPartnerStore(pool).confirmPartnerEventParticipantClaim({
    sessionToken, userId, rawConfirmationToken: consumedConfirmationToken,
  });
  assert.equal(repeatedConfirmation.participant.id, participantId);
  assert.equal(repeatedConfirmation.linked, true);

  await pool.query(
    `UPDATE partner_events
     SET starts_at = clock_timestamp() - INTERVAL '11 days',
         ends_at = clock_timestamp() - INTERVAL '10 days'
     WHERE id = $1`, [eventId]);
  const anchorMigration = await readFile(new URL("1010_partner_event_retention_anchor.sql", migrations), "utf8");
  const anchorClient = await pool.connect();
  try {
    await anchorClient.query("BEGIN");
    await anchorClient.query(anchorMigration);
    await anchorClient.query("COMMIT");
  } catch (error) {
    await anchorClient.query("ROLLBACK");
    throw error;
  } finally {
    anchorClient.release();
  }
  const backfilledAnchor = (await pool.query(
    "SELECT participant_retention_at, ends_at FROM partner_events WHERE id = $1", [eventId])).rows[0];
  assert.equal(backfilledAnchor.participant_retention_at.getTime(), backfilledAnchor.ends_at.getTime(),
    "the upgrade anchors already-ended populated events to their scheduled end");
  await assert.rejects(
    pool.query("UPDATE partner_events SET ends_at = clock_timestamp() + INTERVAL '20 days' WHERE id = $1", [eventId]),
    error => error.code === "23514" && error.constraint === "partner_event_retention_schedule_immutable",
    "the installed database trigger freezes populated event dates after terminalization",
  );
});

integrationTest("1011 repairs a populated database that recorded the strict 1009 preview-hash constraint", async t => {
  const { pool, schema } = await fixture(t);
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql") &&
    !["1009_partner_participant_secret_retention.sql", "1010_partner_event_retention_anchor.sql", "1011_partner_preview_secret_nullability.sql", "1012_repair_partner_claim_hash_function.sql", "1013_migration_content_checksums.sql", "1014_partner_claim_hash_function_owner.sql", "1015_partner_runtime_grants.sql", "1016_partner_admin_key_delivery.sql", "1017_partner_social_provisioning.sql"].includes(name)).sort();
  for (const file of files) await pool.query(await readFile(new URL(file, migrations), "utf8"));

  const marker = randomUUID();
  const userId = (await pool.query(
    "INSERT INTO users (display_name, email, password_hash) VALUES ('Legacy preview owner', $1, 'test-only') RETURNING id",
    [`${marker}@example.test`])).rows[0].id;
  const socialTribeId = (await pool.query(
    `INSERT INTO tribes (name, description, category, format, city, created_by, moderator_id)
     VALUES ('Legacy preview tribe', 'Migration fixture.', 'Games', 'Online', 'Belo Horizonte', $1, $1) RETURNING id`,
    [userId])).rows[0].id;
  const partnerId = (await pool.query(
    "INSERT INTO partners (slug, name) VALUES ($1, 'Legacy preview partner') RETURNING id",
    [`old1009-${marker.slice(0, 8)}`])).rows[0].id;
  const applicationId = (await pool.query(
    `INSERT INTO partner_applications (partner_id, slug, name, scopes)
     VALUES ($1, 'legacy', 'Legacy preview app', ARRAY['events:write', 'participants:write']) RETURNING id`,
    [partnerId])).rows[0].id;
  const partnerTribeId = (await pool.query(
    `INSERT INTO partner_tribes
       (partner_id, application_id, external_tribe_id, social_tribe_id, name, description, category, format, city)
     VALUES ($1, $2, $3, $4, 'Legacy preview tribe', 'Migration fixture.', 'Games', 'Online', 'Belo Horizonte') RETURNING id`,
    [partnerId, applicationId, `legacy-${marker}`, socialTribeId])).rows[0].id;
  const linkId = (await pool.query(
    `INSERT INTO partner_social_tribe_link_history
       (partner_id, application_id, partner_tribe_id, social_tribe_id_snapshot, authorized_by,
        private_at_authorization, private_data_consent)
     VALUES ($1, $2, $3, $4, $5, FALSE, FALSE) RETURNING id`,
    [partnerId, applicationId, partnerTribeId, socialTribeId, userId])).rows[0].id;
  const eventId = (await pool.query(
    `INSERT INTO partner_events
       (partner_id, application_id, partner_tribe_id, external_event_id, title, description,
        starts_at, ends_at, location)
     VALUES ($1, $2, $3, $4, 'Legacy event', 'Migration fixture.',
             clock_timestamp() + INTERVAL '1 day', clock_timestamp() + INTERVAL '1 day 2 hours', 'Online') RETURNING id`,
    [partnerId, applicationId, partnerTribeId, `event-${marker}`])).rows[0].id;

  const participantId = randomUUID();
  const previewId = randomUUID();
  const rawClaimToken = randomBytes(32).toString("base64url");
  const legacyClaimHash = createHash("sha256").update(rawClaimToken).digest("hex");
  const rawConfirmationToken = randomBytes(32).toString("base64url");
  const legacyConfirmationHash = createHash("sha256").update(rawConfirmationToken).digest("hex");
  await pool.query(
    `INSERT INTO partner_event_participants
       (id, partner_id, application_id, partner_event_id, external_participant_id,
        claim_token_hash, claim_expires_at, claim_token_used_at, claimed_user_id, claimed_at,
        claimed_social_link_id, claimed_social_tribe_id_snapshot, claimed_social_tribe_name_snapshot,
        confirmed_preview_id)
     VALUES ($1, $2, $3, $4, 'legacy-ticket', $5, clock_timestamp() + INTERVAL '1 day',
             clock_timestamp(), $6, clock_timestamp(), $7, $8, 'Legacy preview tribe', $9)`,
    [participantId, partnerId, applicationId, eventId, legacyClaimHash, userId, linkId, socialTribeId, previewId]);
  await pool.query(
    `INSERT INTO partner_event_participant_previews
       (id, confirmation_token_hash, participant_id, requested_by, partner_social_link_id,
        social_tribe_id_snapshot, partner_event_updated_at_snapshot, partner_event_title_snapshot,
        social_tribe_name_snapshot, social_tribe_private_snapshot, expires_at, consumed_at, confirmed_by)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp(), 'Legacy event', 'Legacy preview tribe', FALSE,
             clock_timestamp() + INTERVAL '4 minutes', clock_timestamp(), $4)`,
    [previewId, legacyConfirmationHash, participantId, userId, linkId, socialTribeId]);

  await pool.query(await readFile(new URL("1009_partner_participant_secret_retention.sql", migrations), "utf8"));
  await pool.query(await readFile(new URL("1010_partner_event_retention_anchor.sql", migrations), "utf8"));

  // Model a database whose older 1009 required a hash even on consumed previews.
  // All populated legacy values remain present; 1011 must only relax the schema.
  await pool.query(
    `ALTER TABLE partner_event_participant_previews
       DROP CONSTRAINT partner_participant_preview_secret_hash_required_check,
       ALTER COLUMN claim_token_hash SET NOT NULL,
       ADD CONSTRAINT old_1009_preview_hash_required CHECK (claim_token_hash IS NOT NULL)`);
  await pool.query("GRANT SELECT ON partner_event_participant_claim_token_hashes TO PUBLIC");
  await pool.query(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await pool.query(
    "INSERT INTO schema_migrations (name) VALUES ('1009_partner_participant_secret_retention.sql'), ('1010_partner_event_retention_anchor.sql')");

  const migrationSql = await readFile(new URL("1011_partner_preview_secret_nullability.sql", migrations), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(migrationSql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ('1011_partner_preview_secret_nullability.sql')");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const unchangedPreview = (await pool.query(
    "SELECT claim_token_hash FROM partner_event_participant_previews WHERE id = $1", [previewId])).rows[0];
  assert.equal(unchangedPreview.claim_token_hash, legacyClaimHash,
    "the forward migration preserves existing stored hashes");
  assert.equal((await pool.query(
    "SELECT token_hash FROM partner_event_participant_claim_token_hashes WHERE participant_id = $1", [participantId])).rows[0].token_hash,
  legacyClaimHash, "the existing global tombstone is not changed");
  assert.equal((await pool.query(
    `SELECT is_nullable FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'partner_event_participant_previews'
       AND column_name = 'claim_token_hash'`)).rows[0].is_nullable, "YES");
  assert.equal((await pool.query(
     `SELECT count(*)::int AS count
     FROM pg_class table_info
     CROSS JOIN LATERAL aclexplode(COALESCE(
       table_info.relacl, acldefault('r', table_info.relowner)
     )) acl
     WHERE table_info.oid = 'partner_event_participant_claim_token_hashes'::regclass
       AND acl.grantee = 0`)).rows[0].count, 0,
    "the forward migration removes direct tombstone-table privileges from PUBLIC");

  const after1011 = (await readMigrationEntriesThrough("1013_migration_content_checksums.sql"))
    .filter(migration => migration.name >= "1012_repair_partner_claim_hash_function.sql");
  await runMigrations({ pool, migrations: after1011 });
  const claimFunction = await claimHashFunctionBasics(pool, schema);
  assert.equal(claimFunction.function_owner, (await pool.query("SELECT current_user")).rows[0].current_user);
  assert.equal(claimFunction.security_definer, true, "1011 creates a SECURITY DEFINER claim-hash function");
  assert.equal(claimFunction.volatile, true);
  assert.equal(claimFunction.pinned_search_path, true);
  assert.equal(claimFunction.public_can_execute, false);
  const probeHash = createHash("sha256").update(randomBytes(32)).digest("hex");
  const claimFunctionName = `${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash`;
  assert.equal((await pool.query(`SELECT ${claimFunctionName}($1, NULL, 3) AS inserted`, [probeHash])).rows[0].inserted, true);
  assert.equal((await pool.query(`SELECT ${claimFunctionName}($1, NULL, 3) AS inserted`, [probeHash])).rows[0].inserted, false,
    "the SECURITY DEFINER function preserves insert-once tombstone behavior");

  // Running the incremental migration again has the same outcome.
  await pool.query(migrationSql);
  const nullableConsumedPreview = await pool.query(
    `INSERT INTO partner_event_participant_previews
       (confirmation_token_hash, participant_id, requested_by, partner_social_link_id,
        social_tribe_id_snapshot, partner_event_updated_at_snapshot, partner_event_title_snapshot,
        social_tribe_name_snapshot, social_tribe_private_snapshot, expires_at,
        claim_token_version, claim_token_hash, consumed_at, confirmed_by)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp(), 'Legacy event', 'Legacy preview tribe', FALSE,
             clock_timestamp() + INTERVAL '4 minutes', 1, NULL, clock_timestamp(), $3)`,
    [createHash("sha256").update(randomBytes(32)).digest("hex"), participantId, userId, linkId, socialTribeId]);
  assert.equal(nullableConsumedPreview.rowCount, 1);
  await assert.rejects(
    pool.query(
      `INSERT INTO partner_event_participant_previews
         (confirmation_token_hash, participant_id, requested_by, partner_social_link_id,
          social_tribe_id_snapshot, partner_event_updated_at_snapshot, partner_event_title_snapshot,
          social_tribe_name_snapshot, social_tribe_private_snapshot, expires_at,
          claim_token_version, claim_token_hash)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp(), 'Legacy event', 'Legacy preview tribe', FALSE,
               clock_timestamp() + INTERVAL '4 minutes', 1, NULL)`,
      [createHash("sha256").update(randomBytes(32)).digest("hex"), participantId, userId, linkId, socialTribeId]),
    { code: "23514" },
    "an unconsumed preview must still retain its participant secret hash",
  );
});

integrationTest("1012 repairs a missing claim-hash function without replaying 1011 or changing its data and constraints", async t => {
  const { pool, schema } = await fixture(t);
  const through1011 = await readMigrationEntriesThrough("1011_partner_preview_secret_nullability.sql");
  await runMigrations({ pool, migrations: through1011 });

  const constraintsBefore = (await pool.query(`
    SELECT conname, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = to_regclass($1)
      AND conname IN ('partner_participant_preview_secret_hash_check', 'partner_participant_preview_secret_hash_required_check')
    ORDER BY conname
  `, [`${quoteIdentifier(schema)}.partner_event_participant_previews`])).rows;
  assert.equal(constraintsBefore.length, 2);

  const preservedHash = createHash("sha256").update(randomBytes(32)).digest("hex");
  await pool.query(
    `INSERT INTO partner_event_participant_claim_token_hashes (token_hash, participant_id, secret_version)
     VALUES ($1, NULL, 1)`, [preservedHash]);
  await pool.query(`DROP FUNCTION ${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT)`);
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM pg_proc WHERE proname = 'record_partner_participant_claim_token_hash' AND pronamespace = to_regnamespace($1)",
    [schema])).rows[0].count, 0);
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM schema_migrations WHERE name = '1011_partner_preview_secret_nullability.sql'")).rows[0].count, 1,
  "the fixture models a database whose 1011 ledger row already exists");

  const repair = await readFile(new URL("1012_repair_partner_claim_hash_function.sql", migrations), "utf8");
  await runMigrations({ pool, migrations: [{ name: "1012_repair_partner_claim_hash_function.sql", sql: repair }] });
  const after1012 = (await readMigrationEntriesThrough("1013_migration_content_checksums.sql"))
    .filter(migration => migration.name >= "1013_migration_content_checksums.sql");
  await runMigrations({ pool, migrations: after1012 });
  await assertAppliedMigrationsVisible(pool, schema, [
    "1011_partner_preview_secret_nullability.sql",
    "1012_repair_partner_claim_hash_function.sql",
  ]);
  const repairedContract = await claimHashFunctionBasics(pool, schema);
  assert.equal(repairedContract.security_definer, true);
  assert.equal(repairedContract.function_owner, (await pool.query("SELECT current_user")).rows[0].current_user);
  assert.equal(repairedContract.public_can_execute, false);

  const constraintsAfter = (await pool.query(`
    SELECT conname, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = to_regclass($1)
      AND conname IN ('partner_participant_preview_secret_hash_check', 'partner_participant_preview_secret_hash_required_check')
    ORDER BY conname
  `, [`${quoteIdentifier(schema)}.partner_event_participant_previews`])).rows;
  assert.deepEqual(constraintsAfter, constraintsBefore, "repair must not replay or alter 1011 constraints");
  assert.equal((await pool.query(
    "SELECT token_hash FROM partner_event_participant_claim_token_hashes WHERE token_hash = $1", [preservedHash])).rows[0].token_hash,
  preservedHash, "repair preserves existing tombstones");

  const routine = `${quoteIdentifier(schema)}.record_partner_participant_claim_token_hash`;
  assert.equal((await pool.query(`SELECT ${routine}($1, NULL, 1) AS inserted`, [preservedHash])).rows[0].inserted, false,
    "repair preserves the function's idempotent behavior");
});

integrationTest("partner foundation enforces credentials, tenant integrity, scopes, concurrency and revocation", async t => {
  const { pool, store } = await fixture(t);
  await applyFoundation(pool);
  const creations = await Promise.all(Array.from({ length: 8 }, () => store.createPartner({ slug: "ticket-company", name: "Ticket company" })));
  assert.equal(new Set(creations.map(partner => partner.id)).size, 1);
  const partner = creations[0];
  const other = await store.createPartner({ slug: "other-company", name: "Other company" });
  await assert.rejects(store.createPartner({ slug: partner.slug, name: "Different name" }), { statusCode: 409 });
  const apps = await Promise.all(Array.from({ length: 8 }, () => store.createApplication({ partnerId: partner.id, slug: "ticketing", name: "Ticketing", scopes: ["status:read", "events:read"] })));
  assert.equal(new Set(apps.map(app => app.id)).size, 1);
  const app = apps[0];
  const otherApp = await store.createApplication({ partnerId: other.id, slug: "ticketing", name: "Other ticketing", scopes: ["status:read"] });
  await assert.rejects(store.createApplication({ partnerId: partner.id, slug: app.slug, name: app.name, scopes: ["status:read"] }), { statusCode: 409 });
  await assert.rejects(store.issueKey({ applicationId: app.id, label: "Excessive key", scopes: ["events:write"], expiresAt: expiry() }), { statusCode: 400 });
  const issued = await store.issueKey({ applicationId: app.id, label: "Production integration", expiresAt: expiry() });
  const otherKey = await store.issueKey({ applicationId: otherApp.id, label: "Other integration", expiresAt: expiry() });
  const saved = (await pool.query("SELECT * FROM partner_api_keys WHERE id = $1", [issued.credential.id])).rows[0];
  assert.notEqual(saved.token_hash, issued.apiKey);
  assert.equal(JSON.stringify(saved).includes(issued.apiKey), false);
  await assert.rejects(pool.query("UPDATE partner_api_keys SET partner_id = $2 WHERE id = $1", [issued.credential.id, other.id]), { code: "23503" });
  await assert.rejects(pool.query("UPDATE partner_applications SET scopes = ARRAY['global:admin'] WHERE id = $1", [app.id]), { code: "23514" });
  await assert.rejects(pool.query("DELETE FROM partners WHERE id = $1", [partner.id]), { code: "23503" });
  await assert.rejects(pool.query("INSERT INTO partner_audit_logs (partner_id, application_id, credential_id, action, resource_id) VALUES ($1, $2, $3, 'invalid.audit', $3)", [other.id, otherApp.id, issued.credential.id]), { code: "23503" });

  const handler = createPartnerRequestHandler({ store });
  const server = createServer((request, response) => void handler(request, response, new URL(request.url, "http://localhost")));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(key, path = "/api/v1/partners/status", options = {}) {
    const response = await fetch(`${origin}${path}`, { ...options, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...options.headers } });
    return { response, data: await response.json() };
  }
  const status = await call(issued.apiKey);
  assert.equal(status.response.status, 200);
  assert.equal(status.data.partner.id, partner.id);
  assert.equal(status.data.application.id, app.id);
  assert.deepEqual(status.data.scopes, ["events:read", "status:read"]);
  assert.equal(status.response.headers.get("cache-control"), "no-store");
  assert.match(status.response.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  assert.equal(JSON.stringify(status.data).includes(saved.token_hash), false);
  assert.equal((await call(otherKey.apiKey)).data.partner.id, other.id);
  assert.equal((await call(issued.apiKey, `/api/v1/partners/status?partnerId=${other.id}`)).response.status, 400);
  assert.equal((await call(null, undefined, { headers: { Cookie: `tribes_session=${issued.apiKey}` } })).response.status, 401);
  assert.equal((await call(createPartnerKey().token)).response.status, 401);
  assert.equal((await call(`${issued.apiKey.slice(0, -1)}${issued.apiKey.endsWith("A") ? "Q" : "A"}`)).response.status, 401);
  assert.equal((await call(issued.apiKey, undefined, { headers: { Origin: "https://partner.example" } })).response.status, 403);
  assert.equal((await call(issued.apiKey, undefined, { method: "POST" })).response.status, 405);
  assert.equal((await call(issued.apiKey, "/api/v1/partners/unknown")).response.status, 404);
  const narrow = await store.issueKey({ applicationId: app.id, label: "Read events only", scopes: ["events:read"], expiresAt: expiry() });
  assert.equal((await call(narrow.apiKey)).response.status, 403);
  await pool.query("UPDATE partner_applications SET scopes = ARRAY['events:read'] WHERE id = $1", [app.id]);
  assert.equal((await call(issued.apiKey)).response.status, 403);
  await pool.query("UPDATE partner_applications SET scopes = ARRAY['events:read','status:read'] WHERE id = $1", [app.id]);
  await store.setStatus("application", app.id, "disabled");
  assert.equal((await call(issued.apiKey)).response.status, 401);
  assert.equal((await call(otherKey.apiKey)).response.status, 200);
  await store.setStatus("application", app.id, "active");
  await store.setStatus("partner", partner.id, "disabled");
  assert.equal((await call(issued.apiKey)).response.status, 401);
  await store.setStatus("partner", partner.id, "active");
  const expired = await store.issueKey({ applicationId: app.id, label: "Expired key", expiresAt: expiry() });
  await pool.query("UPDATE partner_api_keys SET created_at = clock_timestamp() - INTERVAL '2 days', expires_at = clock_timestamp() - INTERVAL '1 day' WHERE id = $1", [expired.credential.id]);
  assert.equal((await call(expired.apiKey)).response.status, 401);

  // A revocation must wait for the authorized transaction, then prevent the next one.
  let entered;
  let release;
  const inside = new Promise(resolve => { entered = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const inFlight = store.withAuthorization(issued.apiKey, ["status:read"], async () => { entered(); await barrier; return true; });
  await inside;
  const revoking = store.revokeKey(issued.credential.id);
  const revocationState = await Promise.race([revoking.then(() => "revoked"), new Promise(resolve => setTimeout(() => resolve("waiting"), 50))]);
  assert.equal(revocationState, "waiting");
  release(); await inFlight;
  const revoked = await revoking;
  assert.equal((await call(issued.apiKey)).response.status, 401);
  assert.deepEqual(await store.revokeKey(issued.credential.id), revoked);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM partner_audit_logs WHERE action = 'credential.revoked' AND credential_id = $1", [issued.credential.id])).rows[0].count, 1);

  const rotations = await Promise.allSettled([store.rotateKey(otherKey.credential.id, expiry()), store.rotateKey(otherKey.credential.id, expiry())]);
  assert.equal(rotations.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(rotations.filter(result => result.status === "rejected" && result.reason.statusCode === 409).length, 1);
  const rotated = rotations.find(result => result.status === "fulfilled").value;
  assert.equal((await call(otherKey.apiKey)).response.status, 401);
  assert.equal((await call(rotated.apiKey)).response.status, 200);

  // Two pools/keys emulate independent replicas. The limit must remain global.
  const limitedApp = await store.createApplication({ partnerId: other.id, slug: "limited", name: "Limited integration", scopes: ["status:read"], requestsPerMinute: 3 });
  const limitedKeys = await Promise.all([1, 2].map(number => store.issueKey({ applicationId: limitedApp.id, label: `Limited key ${number}`, expiresAt: expiry() })));
  const secondPool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${(await pool.query("SELECT current_schema() AS schema")).rows[0].schema}` });
  t.after(() => secondPool.end());
  const stores = [store, createPartnerStore(secondPool)];
  const concurrent = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => stores[index % 2].withAuthorization(limitedKeys[index % 2].apiKey, ["status:read"], async () => true)));
  assert.equal(concurrent.filter(result => result.status === "fulfilled").length, 3);
  assert.equal(concurrent.filter(result => result.status === "rejected" && result.reason.statusCode === 429).length, 9);
  const limitedResponse = await call(limitedKeys[0].apiKey);
  assert.equal(limitedResponse.response.status, 429);
  assert.ok(Number(limitedResponse.response.headers.get("retry-after")) >= 1);
  await pool.query("UPDATE partner_rate_limits SET window_start = window_start - INTERVAL '2 minutes' WHERE application_id = $1", [limitedApp.id]);
  assert.equal((await call(limitedKeys[0].apiKey)).response.status, 200);
  const beforeFailedOperation = (await pool.query("SELECT request_count FROM partner_rate_limits WHERE application_id = $1", [limitedApp.id])).rows[0].request_count;
  await assert.rejects(store.withAuthorization(limitedKeys[0].apiKey, ["status:read"], async client => {
    await client.query("UPDATE partners SET name = 'Must roll back' WHERE id = $1", [other.id]);
    throw new PartnerError(400, "invalid_payload", "Invalid resource mutation");
  }), { statusCode: 400 });
  assert.equal((await pool.query("SELECT name FROM partners WHERE id = $1", [other.id])).rows[0].name, other.name);
  assert.equal((await pool.query("SELECT request_count FROM partner_rate_limits WHERE application_id = $1", [limitedApp.id])).rows[0].request_count, beforeFailedOperation + 1);

  // A key expiring while waiting for the rate-limit lock must never enter work.
  const waitingKey = await store.issueKey({ applicationId: app.id, label: "Expires during lock wait", expiresAt: expiry() });
  const lock = await pool.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT application_id FROM partner_rate_limits WHERE application_id = $1 FOR UPDATE", [app.id]);
    await pool.query("UPDATE partner_api_keys SET expires_at = clock_timestamp() + INTERVAL '2 seconds' WHERE id = $1", [waitingKey.credential.id]);
    let enteredWork = false;
    const waitingOperation = store.withAuthorization(waitingKey.apiKey, ["status:read"], async () => { enteredWork = true; });
    const rejection = assert.rejects(waitingOperation, { statusCode: 401 });
    let waiting = false;
    for (let attempt = 0; attempt < 50 && !waiting; attempt += 1) {
      waiting = (await pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO partner_rate_limits%'")).rowCount > 0;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true);
    await new Promise(resolve => setTimeout(resolve, 2100));
    await lock.query("COMMIT");
    await rejection;
    assert.equal(enteredWork, false);
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  const audit = (await pool.query("SELECT action FROM partner_audit_logs WHERE partner_id = $1", [partner.id])).rows;
  assert.equal(audit.filter(row => row.action === "partner.created").length, 1);
  assert.equal(audit.filter(row => row.action === "application.created").length, 1);
});

integrationTest("server dispatch keeps partner authentication independent of real social sessions", async t => {
  assert.equal(new URL(databaseUrl).pathname, "/tribes_partner_test");
  const origin = process.env.TRIBES_TEST_ORIGIN;
  if (!origin) { t.skip("TRIBES_TEST_ORIGIN não configurada."); return; }
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const store = createPartnerStore(pool);
  const marker = `dispatch-${randomUUID()}`;
  const partner = await store.createPartner({ slug: marker, name: "Dispatch integration test" });
  let userId;
  t.after(async () => {
    await pool.query("DELETE FROM partner_audit_logs WHERE partner_id = $1", [partner.id]);
    await pool.query("DELETE FROM partner_api_keys WHERE partner_id = $1", [partner.id]);
    await pool.query("DELETE FROM partner_rate_limits WHERE application_id IN (SELECT id FROM partner_applications WHERE partner_id = $1)", [partner.id]);
    await pool.query("DELETE FROM partner_applications WHERE partner_id = $1", [partner.id]);
    await pool.query("DELETE FROM partners WHERE id = $1", [partner.id]);
    if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  });
  const app = await store.createApplication({ partnerId: partner.id, slug: "server", name: "Server dispatch", scopes: ["status:read"] });
  const issued = await store.issueKey({ applicationId: app.id, label: "Dispatch credential", expiresAt: expiry() });
  userId = (await pool.query("INSERT INTO users (display_name, email, password_hash) VALUES ('Social user', $1, 'test-only') RETURNING id", [`${marker}@example.test`])).rows[0].id;
  const session = createSessionToken();
  await pool.query("INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 day')", [digestSessionToken(session), userId]);
  const cookie = { Cookie: `tribes_session=${session}` };
  const bearer = { Authorization: `Bearer ${issued.apiKey}` };
  assert.equal((await fetch(`${origin}/api/v1/partners/status`, { headers: cookie })).status, 401);
  const status = await fetch(`${origin}/api/v1/partners/status`, { headers: bearer });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).partner.id, partner.id);
  assert.equal((await fetch(`${origin}/api/tribes`, { headers: bearer })).status, 401);
  assert.equal((await fetch(`${origin}/api/tribes`, { headers: cookie })).status, 200);
  assert.equal((await (await fetch(`${origin}/api/auth/me`, { headers: cookie })).json()).user.id, userId);
  assert.equal((await fetch(`${origin}/api/v1/partners/status`, { headers: { ...bearer, Origin: "https://frontend.test" } })).status, 403);
  await store.revokeKey(issued.credential.id);
  assert.equal((await fetch(`${origin}/api/v1/partners/status`, { headers: bearer })).status, 401);
  assert.equal((await fetch(`${origin}/api/tribes`, { headers: cookie })).status, 200);
});

integrationTest("operational CLI provisions and revokes real credentials without exposing database details", async t => {
  const { pool, schema } = await fixture(t);
  await applyFoundation(pool);
  const connection = new URL(databaseUrl);
  connection.searchParams.set("options", `-c search_path=${schema}`);
  const cliPath = fileURLToPath(new URL("../partner-admin.mjs", import.meta.url));
  const execute = promisify(execFile);
  async function cli(...args) {
    const output = await execute(process.execPath, [cliPath, ...args], { env: { ...process.env, DATABASE_URL: connection.toString() } });
    assert.equal(output.stderr, "");
    return JSON.parse(output.stdout);
  }
  const created = await cli("create-partner", "--slug", "cli-partner", "--name", "CLI partner");
  assert.equal((await cli("create-partner", "--slug", "cli-partner", "--name", "CLI partner")).partner.id, created.partner.id);
  const app = await cli("create-application", "--partner", created.partner.id, "--slug", "cli-app", "--name", "CLI application", "--scopes", "status:read");
  const key = await cli("issue-key", "--application", app.application.id, "--label", "CLI credential", "--expires-at", expiry());
  assert.equal(typeof key.apiKey, "string");
  const stored = (await pool.query("SELECT * FROM partner_api_keys WHERE id = $1", [key.credential.id])).rows[0];
  assert.equal(JSON.stringify(stored).includes(key.apiKey), false);
  const rotated = await cli("rotate-key", "--key", key.credential.id, "--expires-at", expiry());
  assert.notEqual(rotated.apiKey, key.apiKey);
  const revoked = await cli("revoke-key", "--key", rotated.credential.id);
  assert.equal(Object.hasOwn(revoked, "apiKey"), false);
  assert.ok(revoked.credential.revokedAt);
  assert.equal((await cli("set-application-status", "--application", app.application.id, "--status", "disabled")).application.status, "disabled");
  await assert.rejects(execute(process.execPath, [cliPath, "issue-key", "--application", app.application.id, "--label", "Inactive", "--expires-at", expiry()], { env: { ...process.env, DATABASE_URL: connection.toString() } }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    const data = JSON.parse(error.stderr);
    assert.equal(data.code, "integration_disabled");
    assert.equal(error.stderr.includes(key.apiKey), false);
    assert.equal(error.stderr.includes(connection.toString()), false);
    return true;
  });
});
