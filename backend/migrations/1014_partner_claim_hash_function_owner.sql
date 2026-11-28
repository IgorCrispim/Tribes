-- Move only the SECURITY DEFINER function to a least-privilege NOLOGIN role.
-- On Neon, neondb_owner creates that role and PostgreSQL records its automatic
-- ADMIN membership with SET/INHERIT disabled. ALTER FUNCTION OWNER requires
-- SET ROLE capability, so we add a grantor-specific self-membership with SET
-- enabled only inside this transaction, transfer this one function, then
-- revoke that temporary grant before validating the committed policy.
DO $owner_contract$
DECLARE
  target_schema TEXT := current_schema();
  owner_name CONSTANT TEXT := 'tribes_partner_claim_hash_owner';
  runtime_name CONSTANT TEXT := 'tribes_app';
  owner_oid OID;
  current_oid OID := (SELECT oid FROM pg_roles WHERE rolname = current_user);
  table_oid OID;
  function_oid OID;
  existing_function_owner OID;
  runtime_role_exists BOOLEAN;
  is_superuser BOOLEAN;
  membership_count INTEGER;
BEGIN
  IF target_schema IS NULL THEN
    RAISE EXCEPTION 'Migration 1014 requires an effective schema';
  END IF;

  table_oid := to_regclass(format('%I.partner_event_participant_claim_token_hashes', target_schema));
  IF table_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 1014 requires partner_event_participant_claim_token_hashes';
  END IF;

  SELECT routine.oid, routine.proowner INTO function_oid, existing_function_owner
  FROM pg_proc routine
  WHERE routine.pronamespace = to_regnamespace(target_schema)
    AND routine.proname = 'record_partner_participant_claim_token_hash'
    AND routine.pronargs = 3
    AND routine.proargtypes[0] = 'pg_catalog.bpchar'::regtype
    AND routine.proargtypes[1] = 'pg_catalog.uuid'::regtype
    AND routine.proargtypes[2] = 'pg_catalog.int8'::regtype
    AND routine.prorettype = 'pg_catalog.bool'::regtype;
  IF function_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 1014 requires the partner claim-hash function';
  END IF;

  SELECT rolsuper INTO is_superuser FROM pg_roles WHERE oid = current_oid;
  SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = owner_name;
  IF owner_oid IS NULL THEN
    -- A non-superuser creating a role receives PostgreSQL's implicit,
    -- bootstrap-granted ADMIN membership. Do not revoke that membership.
    EXECUTE format(
      'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
      owner_name
    );
    SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = owner_name;
  END IF;

  runtime_role_exists := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_name);
  IF runtime_role_exists THEN
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE %I.partner_event_participant_claim_token_hashes FROM %I',
      target_schema, runtime_name
    );
    EXECUTE format(
      'REVOKE ALL PRIVILEGES (token_hash, participant_id, secret_version, recorded_at)
       ON TABLE %I.partner_event_participant_claim_token_hashes FROM %I',
      target_schema, runtime_name
    );
  END IF;

  -- Function ACL changes have to be made by its current owner, so do them
  -- before transferring ownership. A rerun against an already-transferred
  -- function validates these ACLs below instead of trying to alter them.
  IF existing_function_owner <> owner_oid AND
     (is_superuser OR existing_function_owner = current_oid) THEN
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %I.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) FROM PUBLIC',
      target_schema
    );
    IF runtime_role_exists THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION %I.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) TO %I',
        target_schema, runtime_name
      );
    END IF;
  END IF;

  IF existing_function_owner <> owner_oid THEN
    IF NOT is_superuser THEN
      IF existing_function_owner <> current_oid THEN
        RAISE EXCEPTION
          'Migration 1014 must run as the current owner of the claim-hash function (current role: %)',
          current_user;
      END IF;

      -- Keep the automatic ADMIN/SET FALSE membership intact. A separate
      -- self-grant (recorded under current_user as grantor) temporarily gives
      -- ALTER FUNCTION the SET ROLE path required by PostgreSQL 16+.
      IF NOT EXISTS (
        SELECT 1 FROM pg_auth_members
        WHERE roleid = owner_oid
          AND member = current_oid
          AND admin_option
      ) THEN
        RAISE EXCEPTION
          'Migration 1014 needs ADMIN on % to create a temporary SET path for ownership transfer',
          owner_name;
      END IF;
      EXECUTE format(
        'GRANT %I TO CURRENT_USER WITH ADMIN FALSE, INHERIT FALSE, SET TRUE GRANTED BY CURRENT_USER',
        owner_name
      );
    END IF;

    EXECUTE format('GRANT USAGE, CREATE ON SCHEMA %I TO %I', target_schema, owner_name);
    EXECUTE format(
      'GRANT INSERT (token_hash, participant_id, secret_version)
       ON TABLE %I.partner_event_participant_claim_token_hashes TO %I',
      target_schema, owner_name
    );
    EXECUTE format(
      'GRANT SELECT (token_hash)
       ON TABLE %I.partner_event_participant_claim_token_hashes TO %I',
      target_schema, owner_name
    );
    EXECUTE format(
      'ALTER FUNCTION %I.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) OWNER TO %I',
      target_schema, owner_name
    );
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, owner_name);

    IF NOT is_superuser THEN
      EXECUTE format(
        'REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER',
        owner_name
      );
    END IF;
  ELSE
    -- Idempotent grant setup also repairs installations where the function
    -- was transferred before this migration but only part of its ACL existed.
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', target_schema, owner_name);
    EXECUTE format(
      'GRANT INSERT (token_hash, participant_id, secret_version)
       ON TABLE %I.partner_event_participant_claim_token_hashes TO %I',
      target_schema, owner_name
    );
    EXECUTE format(
      'GRANT SELECT (token_hash)
       ON TABLE %I.partner_event_participant_claim_token_hashes TO %I',
      target_schema, owner_name
    );
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, owner_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE oid = owner_oid
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication
      AND NOT rolinherit
  ) THEN
    RAISE EXCEPTION 'Role % must remain NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, and NOINHERIT', owner_name;
  END IF;

  -- Zero memberships is valid for a superuser-created/local role. Otherwise,
  -- the only permitted edge is PostgreSQL's automatic neondb_owner ADMIN grant.
  SELECT count(*) INTO membership_count
  FROM pg_auth_members
  WHERE roleid = owner_oid OR member = owner_oid;
  IF membership_count > 0 AND NOT (
    membership_count = 1 AND EXISTS (
      SELECT 1
      FROM pg_auth_members membership
      JOIN pg_roles member_role ON member_role.oid = membership.member
      WHERE membership.roleid = owner_oid
        AND member_role.rolname = 'neondb_owner'
        AND membership.admin_option
        AND NOT membership.set_option
        AND NOT membership.inherit_option
    )
  ) THEN
    RAISE EXCEPTION
      'Role % may have only the automatic neondb_owner ADMIN TRUE / SET FALSE / INHERIT FALSE membership',
      owner_name;
  END IF;

  IF runtime_role_exists AND pg_has_role(runtime_name, owner_oid, 'MEMBER') THEN
    RAISE EXCEPTION 'tribes_app must not be a member of %', owner_name;
  END IF;
  IF (SELECT proowner FROM pg_proc WHERE oid = function_oid) <> owner_oid THEN
    RAISE EXCEPTION 'Function must be owned by % after migration 1014', owner_name;
  END IF;

  IF NOT has_schema_privilege(owner_oid, to_regnamespace(target_schema), 'USAGE') OR
     has_schema_privilege(owner_oid, to_regnamespace(target_schema), 'CREATE') THEN
    RAISE EXCEPTION 'Role % must have USAGE and no CREATE on the function schema', owner_name;
  END IF;
  IF NOT has_column_privilege(owner_oid, table_oid, 'token_hash', 'SELECT') OR
     NOT has_column_privilege(owner_oid, table_oid, 'token_hash', 'INSERT') OR
     NOT has_column_privilege(owner_oid, table_oid, 'participant_id', 'INSERT') OR
     NOT has_column_privilege(owner_oid, table_oid, 'secret_version', 'INSERT') OR
     has_table_privilege(owner_oid, table_oid, 'SELECT') OR
     has_table_privilege(owner_oid, table_oid, 'INSERT') OR
     has_table_privilege(owner_oid, table_oid, 'UPDATE') OR
     has_table_privilege(owner_oid, table_oid, 'DELETE') OR
     has_table_privilege(owner_oid, table_oid, 'TRUNCATE') OR
     has_table_privilege(owner_oid, table_oid, 'REFERENCES') OR
     has_table_privilege(owner_oid, table_oid, 'TRIGGER') OR
     EXISTS (
       SELECT 1
       FROM pg_attribute attribute
       WHERE attribute.attrelid = table_oid
         AND attribute.attnum > 0 AND NOT attribute.attisdropped
         AND (
           (attribute.attname <> 'token_hash' AND
             has_column_privilege(owner_oid, table_oid, attribute.attname, 'SELECT')) OR
           has_column_privilege(owner_oid, table_oid, attribute.attname, 'UPDATE') OR
           has_column_privilege(owner_oid, table_oid, attribute.attname, 'REFERENCES') OR
           (attribute.attname NOT IN ('token_hash', 'participant_id', 'secret_version') AND
             has_column_privilege(owner_oid, table_oid, attribute.attname, 'INSERT'))
         )
     ) THEN
    RAISE EXCEPTION 'Role % must have only token_hash SELECT and required-column INSERT on the hash table', owner_name;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = function_oid
      AND prosecdef AND provolatile = 'v'
      AND COALESCE(proconfig @> ARRAY['search_path=pg_catalog']::text[], FALSE)
  ) THEN
    RAISE EXCEPTION 'Partner claim-hash function must remain VOLATILE SECURITY DEFINER with pinned search_path';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(
      (SELECT proacl FROM pg_proc WHERE oid = function_oid),
      acldefault('f', owner_oid)
    )) acl
    WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC must not have EXECUTE on the partner claim-hash function';
  END IF;
  IF runtime_role_exists AND NOT has_function_privilege(runtime_name, function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Migration 1014 must grant EXECUTE on the claim-hash function to tribes_app';
  END IF;
  IF runtime_role_exists AND (
     has_table_privilege(runtime_name, table_oid, 'SELECT') OR
     has_table_privilege(runtime_name, table_oid, 'INSERT') OR
     has_table_privilege(runtime_name, table_oid, 'UPDATE') OR
     has_table_privilege(runtime_name, table_oid, 'DELETE') OR
     has_table_privilege(runtime_name, table_oid, 'TRUNCATE') OR
     has_table_privilege(runtime_name, table_oid, 'REFERENCES') OR
     has_table_privilege(runtime_name, table_oid, 'TRIGGER') OR
     EXISTS (
       SELECT 1
       FROM pg_attribute attribute
       WHERE attribute.attrelid = table_oid
         AND attribute.attnum > 0 AND NOT attribute.attisdropped
         AND (has_column_privilege(runtime_name, table_oid, attribute.attname, 'SELECT') OR
              has_column_privilege(runtime_name, table_oid, attribute.attname, 'INSERT') OR
              has_column_privilege(runtime_name, table_oid, attribute.attname, 'UPDATE') OR
              has_column_privilege(runtime_name, table_oid, attribute.attname, 'REFERENCES'))
     )
  ) THEN
    RAISE EXCEPTION 'tribes_app must not have direct privileges on the partner claim-hash table';
  END IF;
END;
$owner_contract$;
