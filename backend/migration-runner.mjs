import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MIGRATION_LOCK_ID = 712034;
const CHECKSUMS_BEGIN_AT_VERSION = 1013;
export const PARTNER_CLAIM_HASH_OWNER = "tribes_partner_claim_hash_owner";
// The runner consults this allowlist only after finding an applied ledger row.
const HISTORICAL_MIGRATION_CHECKSUMS = new Map([
  ["1014_partner_claim_hash_function_owner.sql", new Set([
    "fb9cc1f0d0db33f281e58ccae3aeb1ec17621db965f55ef11ef5367d0bed5e47",
  ])],
]);

function migrationVersion(name) {
  const match = /^(\d+)_.*\.sql$/.exec(name);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function assertAppliedChecksum(migration, checksum, expectedChecksum) {
  if (checksum === null) {
    if (migrationVersion(migration.name) >= CHECKSUMS_BEGIN_AT_VERSION) {
      throw new Error(`Migration ${migration.name} is missing its required content checksum.`);
    }
    return;
  }
  if (typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum)) {
    throw new Error(`Migration ${migration.name} has an invalid content checksum in the migration ledger.`);
  }
  const acceptedHistoricalChecksums = HISTORICAL_MIGRATION_CHECKSUMS.get(migration.name);
  if (checksum !== expectedChecksum && !acceptedHistoricalChecksums?.has(checksum)) {
    throw new Error(`Migration ${migration.name} changed after application; add a new sequential migration instead.`);
  }
}

export function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

export async function getDatabaseTarget(pool) {
  const result = await pool.query(`
    SELECT current_database() AS database,
           current_schema() AS schema,
           current_schemas(FALSE)::text AS effective_schemas
  `);
  return result.rows[0];
}

export async function assertMatchingDatabaseTargets(runtimePool, migrationPool) {
  const [runtime, migrations] = await Promise.all([
    getDatabaseTarget(runtimePool),
    getDatabaseTarget(migrationPool),
  ]);
  const effectiveSchemas = target => Array.isArray(target.effective_schemas)
    ? target.effective_schemas.join("\0")
    : String(target.effective_schemas);
  if (!runtime.schema || !migrations.schema ||
      runtime.database !== migrations.database ||
      runtime.schema !== migrations.schema ||
      effectiveSchemas(runtime) !== effectiveSchemas(migrations)) {
    throw new Error("DATABASE_URL and MIGRATION_DATABASE_URL must resolve to the same PostgreSQL database and effective schema.");
  }
  return { runtime, migrations };
}

async function loadMigrations(migrationsDirectory) {
  const names = (await readdir(migrationsDirectory))
    .filter(name => name.endsWith(".sql"))
    .sort();
  return Promise.all(names.map(async name => ({
    name,
    sql: await readFile(pathToFileURL(path.join(migrationsDirectory, name)), "utf8"),
})));
}

async function ledgerHasChecksums(client, schema) {
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'schema_migrations' AND column_name = 'checksum'
     ) AS present`, [schema]);
  return result.rows[0].present;
}

/** Apply named SQL migrations as individually atomic transactions. */
export async function runMigrations({ pool, migrationsDirectory, migrations: suppliedMigrations } = {}) {
  if (!pool) throw new TypeError("A migration pool is required.");
  if (!suppliedMigrations && !migrationsDirectory) throw new TypeError("A migrations directory is required.");

  const client = await pool.connect();
  let schema;
  try {
    const target = await client.query("SELECT current_schema() AS schema");
    schema = target.rows[0]?.schema;
    if (!schema) throw new Error("The migration connection has no effective schema.");
    const ledger = `${quoteIdentifier(schema)}.schema_migrations`;

    // Serialize ledger creation as well as migration application across startup
    // processes. The ledger DDL itself is not a numbered migration.
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_ID]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS ${ledger} (
          name TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }

    const migrations = suppliedMigrations ?? await loadMigrations(migrationsDirectory);
    const appliedNow = [];
    let checksumsEnabled = false;
    const appliedBeforeChecksumSupport = new Map();
    for (const migration of migrations) {
      if (!migration || typeof migration.name !== "string" || typeof migration.sql !== "string") {
        throw new TypeError("Each migration must have a name and SQL text.");
      }
      const checksum = createHash("sha256").update(migration.sql).digest("hex");
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_ID]);
        // Read the ledger shape only after acquiring the same lock that protects
        // each migration. A runner waiting for 1013 must see the column committed
        // by the runner ahead of it rather than reuse a pre-lock observation.
        checksumsEnabled = await ledgerHasChecksums(client, schema);
        const applied = checksumsEnabled
          ? await client.query(`SELECT checksum FROM ${ledger} WHERE name = $1`, [migration.name])
          : await client.query(`SELECT 1 FROM ${ledger} WHERE name = $1`, [migration.name]);
        if (applied.rowCount > 0) {
          if (!checksumsEnabled && migrationVersion(migration.name) >= CHECKSUMS_BEGIN_AT_VERSION) {
            throw new Error(`Migration ${migration.name} requires the content-checksum ledger introduced by migration 1013.`);
          }
          if (checksumsEnabled) {
            assertAppliedChecksum(migration, applied.rows[0].checksum, checksum);
          }
        }
        if (applied.rowCount === 0) {
          // Keep the complete SQL file in one unparameterized query. PostgreSQL's
          // simple-query protocol processes its DO blocks and multiple statements
          // inside the surrounding transaction.
          await client.query(migration.sql);
          if (!checksumsEnabled) {
            checksumsEnabled = await ledgerHasChecksums(client, schema);
            if (checksumsEnabled) {
              for (const [name, priorChecksum] of appliedBeforeChecksumSupport) {
                await client.query(
                  `UPDATE ${ledger} SET checksum = $2 WHERE name = $1 AND checksum IS NULL`,
                  [name, priorChecksum]);
              }
            }
          }
          if (checksumsEnabled) {
            await client.query(`INSERT INTO ${ledger} (name, checksum) VALUES ($1, $2)`, [migration.name, checksum]);
          } else {
            await client.query(`INSERT INTO ${ledger} (name) VALUES ($1)`, [migration.name]);
            appliedBeforeChecksumSupport.set(migration.name, checksum);
          }
          appliedNow.push(migration.name);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    }
    return {
      schema,
      migrations: migrations.map(migration => migration.name),
      applied: appliedNow,
      checksumsEnabled,
    };
  } finally {
    client.release();
  }
}

export async function assertAppliedMigrationsVisible(migrationPool, schema, names) {
  const ledger = `${quoteIdentifier(schema)}.schema_migrations`;
  const result = await migrationPool.query(`SELECT name FROM ${ledger} WHERE name = ANY($1::text[])`, [names]);
  const found = new Set(result.rows.map(row => row.name));
  const missing = names.filter(name => !found.has(name));
  if (missing.length) {
    throw new Error("The migration connection cannot see all migrations recorded in its ledger.");
  }
}

export async function assertPartnerParticipantSecretFunction(pool, schema, {
  requireRuntimeExecute = true,
  expectedOwner = PARTNER_CLAIM_HASH_OWNER,
} = {}) {
  const table = `${quoteIdentifier(schema)}.partner_event_participant_claim_token_hashes`;
  const { rows } = await pool.query(`
    SELECT table_info.oid IS NOT NULL AS table_exists,
           routine.oid IS NOT NULL AS function_exists,
           COALESCE(routine.prosecdef, FALSE) AS security_definer,
           COALESCE(routine.provolatile = 'v', FALSE) AS volatile,
           COALESCE(routine_language.lanname = 'plpgsql', FALSE) AS plpgsql,
           COALESCE(routine.proconfig @> ARRAY['search_path=pg_catalog']::text[], FALSE) AS pinned_search_path,
           owner_role.rolname AS function_owner,
           COALESCE(owner_role.rolname = $2, FALSE) AS expected_function_owner,
           COALESCE(NOT owner_role.rolcanlogin AND NOT owner_role.rolsuper AND
             NOT owner_role.rolbypassrls AND NOT owner_role.rolcreatedb AND
             NOT owner_role.rolcreaterole AND NOT owner_role.rolreplication AND
             NOT owner_role.rolinherit, FALSE) AS trusted_function_owner,
            COALESCE(
              (SELECT count(*) FROM pg_auth_members membership
               WHERE membership.roleid = owner_role.oid OR membership.member = owner_role.oid) = 0 OR
              ((SELECT count(*) FROM pg_auth_members membership
                WHERE membership.roleid = owner_role.oid OR membership.member = owner_role.oid) = 1 AND
               EXISTS (
                 SELECT 1
                 FROM pg_auth_members membership
                 JOIN pg_roles member_role ON member_role.oid = membership.member
                 WHERE membership.roleid = owner_role.oid
                   AND member_role.rolname = 'neondb_owner'
                   AND membership.admin_option
                   AND NOT membership.set_option
                   AND NOT membership.inherit_option
               )), FALSE) AS isolated_function_owner,
            COALESCE(to_regrole('tribes_app') IS NULL OR
              NOT pg_has_role('tribes_app', owner_role.oid, 'MEMBER'), FALSE) AS runtime_isolated_from_owner,
           COALESCE(has_schema_privilege(owner_role.oid, table_info.relnamespace, 'USAGE') AND
             NOT has_schema_privilege(owner_role.oid, table_info.relnamespace, 'CREATE'), FALSE) AS owner_schema_privileges,
           COALESCE(
             has_column_privilege(owner_role.oid, table_info.oid, 'token_hash', 'INSERT') AND
             has_column_privilege(owner_role.oid, table_info.oid, 'participant_id', 'INSERT') AND
             has_column_privilege(owner_role.oid, table_info.oid, 'secret_version', 'INSERT') AND
             has_column_privilege(owner_role.oid, table_info.oid, 'token_hash', 'SELECT') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'SELECT') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'INSERT') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'UPDATE') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'DELETE') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'TRUNCATE') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'REFERENCES') AND
             NOT has_table_privilege(owner_role.oid, table_info.oid, 'TRIGGER') AND
             NOT EXISTS (
               SELECT 1 FROM pg_attribute column_info
               WHERE column_info.attrelid = table_info.oid
                 AND column_info.attnum > 0 AND NOT column_info.attisdropped
                 AND (
                   (column_info.attname <> 'token_hash' AND
                     has_column_privilege(owner_role.oid, table_info.oid, column_info.attname, 'SELECT')) OR
                   has_column_privilege(owner_role.oid, table_info.oid, column_info.attname, 'UPDATE') OR
                   has_column_privilege(owner_role.oid, table_info.oid, column_info.attname, 'REFERENCES') OR
                   (column_info.attname NOT IN ('token_hash', 'participant_id', 'secret_version') AND
                     has_column_privilege(owner_role.oid, table_info.oid, column_info.attname, 'INSERT'))
                 )
             ), FALSE) AS owner_has_only_required_privileges,
           CASE WHEN routine.oid IS NULL THEN FALSE
             ELSE has_function_privilege(current_user, routine.oid, 'EXECUTE') END AS runtime_can_execute,
           CASE WHEN routine.oid IS NULL THEN TRUE ELSE EXISTS (
             SELECT 1
             FROM aclexplode(COALESCE(routine.proacl, acldefault('f', routine.proowner))) acl
             WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
           ) END AS public_can_execute
    FROM (SELECT to_regclass($1)::oid AS relation_oid) target
    LEFT JOIN pg_class table_info ON table_info.oid = target.relation_oid
    LEFT JOIN LATERAL (
       SELECT p.*
       FROM pg_proc p
      WHERE p.pronamespace = table_info.relnamespace
        AND p.proname = 'record_partner_participant_claim_token_hash'
        AND p.pronargs = 3
        AND p.proargtypes[0] = 'pg_catalog.bpchar'::regtype
        AND p.proargtypes[1] = 'pg_catalog.uuid'::regtype
        AND p.proargtypes[2] = 'pg_catalog.int8'::regtype
        AND p.prorettype = 'pg_catalog.bool'::regtype
       LIMIT 1
     ) routine ON TRUE
     LEFT JOIN pg_language routine_language ON routine_language.oid = routine.prolang
     LEFT JOIN pg_roles owner_role ON owner_role.oid = routine.proowner
  `, [table, expectedOwner]);
  const contract = rows[0];
  const failures = [];
  if (!contract?.table_exists) failures.push("hash table is missing");
  if (!contract?.function_exists) failures.push("function signature or BOOLEAN return type is incorrect");
  if (contract && !contract.security_definer) failures.push("SECURITY DEFINER is not enabled");
  if (contract && !contract.volatile) failures.push("function volatility must be VOLATILE");
  if (contract && !contract.plpgsql) failures.push("function language must be PL/pgSQL");
  if (contract && !contract.pinned_search_path) failures.push("search_path must be pinned to pg_catalog");
  if (contract && !contract.expected_function_owner) failures.push(`function owner must be ${expectedOwner}`);
  if (contract && !contract.trusted_function_owner) failures.push("function owner must be a trusted NOLOGIN, non-privileged role");
  if (contract && !contract.isolated_function_owner) {
    failures.push("function owner must have no memberships or only neondb_owner ADMIN TRUE / SET FALSE / INHERIT FALSE");
  }
  if (contract && !contract.runtime_isolated_from_owner) failures.push("tribes_app must not be a member of the function owner role");
  if (contract && !contract.owner_schema_privileges) failures.push("function owner must have only USAGE on the function schema");
  if (contract && !contract.owner_has_only_required_privileges) failures.push("function owner must have only key SELECT and required-column INSERT privileges");
  if (requireRuntimeExecute && contract && !contract.runtime_can_execute) failures.push("runtime role lacks EXECUTE");
  if (contract?.public_can_execute) failures.push("PUBLIC must not have EXECUTE");
  if (failures.length) {
    throw new Error(`Invalid ${expectedOwner}-owned partner claim-hash function contract: ${failures.join("; ")}.`);
  }
  return contract;
}
