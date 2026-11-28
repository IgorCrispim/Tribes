-- Provision only the runtime privileges exercised by the application.
-- The migration role owns the existing application objects. Production has
-- tribes_app; local superuser development may omit it. Keep this explicit
-- allowlist separate from default ACLs.
DO $runtime_grants$
DECLARE
  target_schema TEXT := current_schema();
  hash_table OID;
  hash_function OID;
  ledger_table OID;
  grant_spec RECORD;
  runtime_role_exists BOOLEAN;
BEGIN
  IF target_schema IS NULL THEN
    RAISE EXCEPTION 'Migration 1015 requires an effective schema';
  END IF;
  runtime_role_exists := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tribes_app');

  ledger_table := to_regclass(format('%I.schema_migrations', target_schema));
  IF ledger_table IS NOT NULL THEN
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE %I.schema_migrations FROM PUBLIC',
      target_schema
    );
    IF runtime_role_exists THEN
      EXECUTE format(
        'REVOKE ALL PRIVILEGES ON TABLE %I.schema_migrations FROM tribes_app',
        target_schema
      );
    END IF;
  END IF;

  hash_table := to_regclass(format('%I.partner_event_participant_claim_token_hashes', target_schema));
  IF hash_table IS NULL THEN
    RAISE EXCEPTION 'Migration 1015 requires partner_event_participant_claim_token_hashes';
  END IF;
  EXECUTE format(
    'REVOKE ALL PRIVILEGES ON TABLE %I.partner_event_participant_claim_token_hashes FROM PUBLIC',
    target_schema
  );
  EXECUTE format(
    'REVOKE ALL PRIVILEGES (token_hash, participant_id, secret_version, recorded_at)
     ON TABLE %I.partner_event_participant_claim_token_hashes FROM PUBLIC',
    target_schema
  );
  IF runtime_role_exists THEN
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE %I.partner_event_participant_claim_token_hashes FROM tribes_app',
      target_schema
    );
    EXECUTE format(
      'REVOKE ALL PRIVILEGES (token_hash, participant_id, secret_version, recorded_at)
       ON TABLE %I.partner_event_participant_claim_token_hashes FROM tribes_app',
      target_schema
    );

    -- Remove prior table- and column-level bootstrap grants before rebuilding
    -- the runtime allowlist. Sequences are similarly reset below.
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA %I FROM tribes_app',
      target_schema
    );
    FOR grant_spec IN
      SELECT relation.relname AS table_name,
             string_agg(format('%I', attribute.attname), ', ' ORDER BY attribute.attnum) AS column_list
      FROM pg_class relation
      JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      JOIN pg_attribute attribute ON attribute.attrelid = relation.oid
      WHERE namespace.nspname = target_schema
        AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND attribute.attnum > 0
        AND NOT attribute.attisdropped
      GROUP BY relation.relname
    LOOP
      EXECUTE format(
        'REVOKE ALL PRIVILEGES (%s) ON TABLE %I.%I FROM tribes_app',
        grant_spec.column_list, target_schema, grant_spec.table_name
      );
    END LOOP;
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA %I FROM tribes_app',
      target_schema
    );
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM tribes_app', target_schema);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO tribes_app', target_schema);
  END IF;

  IF runtime_role_exists THEN
  FOR grant_spec IN
    SELECT * FROM (VALUES
      ('users', 'SELECT, INSERT, UPDATE'),
      ('user_sessions', 'SELECT, INSERT, UPDATE, DELETE'),
      ('registration_tokens', 'SELECT, INSERT, UPDATE, DELETE'),
      -- FOR UPDATE requires UPDATE privilege even though the runtime never
      -- modifies this token row; deleting it completes the reset instead.
      ('password_reset_tokens', 'SELECT, INSERT, UPDATE, DELETE'),
      ('email_queue', 'SELECT, INSERT, UPDATE, DELETE'),
      ('email_queue_state', 'SELECT, UPDATE'),
      ('tribes', 'SELECT, INSERT, UPDATE, DELETE'),
      ('tribe_memberships', 'SELECT, INSERT, UPDATE'),
      ('tribe_invitations', 'SELECT, INSERT, UPDATE'),
      ('feed_items', 'SELECT, INSERT, UPDATE, DELETE'),
      ('content_images', 'SELECT, INSERT'),
      ('user_profile_images', 'SELECT, INSERT, UPDATE, DELETE'),
      ('tribe_events', 'SELECT, INSERT, UPDATE'),
      ('poll_options', 'SELECT, INSERT'),
      ('poll_votes', 'SELECT, INSERT, DELETE'),
      ('event_attendees', 'SELECT, INSERT, DELETE'),
      -- These rows are selected FOR UPDATE to serialize queue promotion.
      ('event_waitlist', 'SELECT, INSERT, UPDATE, DELETE'),
      ('content_likes', 'SELECT, INSERT, DELETE'),
      ('content_comments', 'SELECT, INSERT, UPDATE, DELETE'),
      ('comment_likes', 'SELECT, INSERT, DELETE'),
      ('notifications', 'SELECT, INSERT, UPDATE'),
      ('saved_content', 'SELECT, INSERT, DELETE'),
      ('direct_conversations', 'SELECT, INSERT, UPDATE'),
      ('direct_messages', 'SELECT, INSERT'),
      ('tribe_messages', 'SELECT, INSERT, UPDATE, DELETE'),
      ('analytics_sessions', 'SELECT, INSERT, UPDATE, DELETE'),
      ('analytics_events', 'SELECT, INSERT'),
      ('analytics_metadata', 'SELECT'),
      ('partners', 'SELECT, INSERT, UPDATE'),
      ('partner_applications', 'SELECT, INSERT, UPDATE'),
      ('partner_api_keys', 'SELECT, INSERT, UPDATE'),
      ('partner_tribes', 'SELECT, INSERT, UPDATE'),
      ('partner_events', 'SELECT, INSERT, UPDATE'),
      -- Confirmation locks a preview row with SELECT FOR UPDATE.
      ('partner_social_link_previews', 'SELECT, INSERT, UPDATE, DELETE'),
      ('partner_social_tribe_link_history', 'SELECT, INSERT, UPDATE'),
      ('partner_organizer_grant_history', 'SELECT, INSERT, UPDATE'),
      ('partner_event_participants', 'SELECT, INSERT, UPDATE, DELETE'),
      ('partner_event_participant_previews', 'SELECT, INSERT, UPDATE, DELETE'),
      ('partner_event_participant_history', 'SELECT, INSERT, DELETE')
    ) AS grants(table_name, privileges)
  LOOP
    IF to_regclass(format('%I.%I', target_schema, grant_spec.table_name)) IS NOT NULL THEN
      EXECUTE format(
        'GRANT %s ON TABLE %I.%I TO tribes_app',
        grant_spec.privileges, target_schema, grant_spec.table_name
      );
    END IF;
  END LOOP;

  IF to_regclass(format('%I.partner_rate_limits', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT INSERT, UPDATE ON TABLE %I.partner_rate_limits TO tribes_app',
      target_schema
    );
    EXECUTE format(
      'GRANT SELECT (application_id, window_start, request_count)
       ON TABLE %I.partner_rate_limits TO tribes_app',
      target_schema
    );
  END IF;

  IF to_regclass(format('%I.partner_audit_logs', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT INSERT, UPDATE, DELETE ON TABLE %I.partner_audit_logs TO tribes_app',
      target_schema
    );
    EXECUTE format(
      'GRANT SELECT (id, partner_id, application_id, action, resource_id, partner_event_id)
       ON TABLE %I.partner_audit_logs TO tribes_app',
      target_schema
    );
  END IF;

  IF to_regclass(format('%I.partner_event_participant_audit_aggregates', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT INSERT, UPDATE ON TABLE %I.partner_event_participant_audit_aggregates TO tribes_app',
      target_schema
    );
    EXECUTE format(
      'GRANT SELECT (occurrence_count)
       ON TABLE %I.partner_event_participant_audit_aggregates TO tribes_app',
      target_schema
    );
  END IF;

  IF to_regclass(format('%I.partner_participant_retention_runs', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT INSERT ON TABLE %I.partner_participant_retention_runs TO tribes_app',
      target_schema
    );
    EXECUTE format(
      'GRANT SELECT (
         started_at, completed_at, duration_ms, previews_deleted,
         participants_processed, history_rows_aggregated, audit_rows_aggregated
       ) ON TABLE %I.partner_participant_retention_runs TO tribes_app',
      target_schema
    );
  END IF;

  IF to_regclass(format('%I.email_queue_id_seq', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT USAGE ON SEQUENCE %I.email_queue_id_seq TO tribes_app',
      target_schema
    );
  END IF;
  IF to_regclass(format('%I.analytics_events_id_seq', target_schema)) IS NOT NULL THEN
    EXECUTE format(
      'GRANT USAGE ON SEQUENCE %I.analytics_events_id_seq TO tribes_app',
      target_schema
    );
  END IF;
  END IF;

  -- Migrations 1011/1012 grant function EXECUTE before the DBA changes its
  -- owner; the runtime role gets no ACL changes during backend startup.
  SELECT routine.oid INTO hash_function
  FROM pg_proc routine
  WHERE routine.pronamespace = to_regnamespace(target_schema)
    AND routine.proname = 'record_partner_participant_claim_token_hash'
    AND routine.pronargs = 3
    AND routine.proargtypes[0] = 'pg_catalog.bpchar'::regtype
    AND routine.proargtypes[1] = 'pg_catalog.uuid'::regtype
    AND routine.proargtypes[2] = 'pg_catalog.int8'::regtype
    AND routine.prorettype = 'pg_catalog.bool'::regtype;
  IF hash_function IS NULL THEN
    RAISE EXCEPTION 'Migration 1015 requires the partner claim-hash SECURITY DEFINER function';
  END IF;
  IF runtime_role_exists AND NOT has_function_privilege('tribes_app', hash_function, 'EXECUTE') THEN
    RAISE EXCEPTION 'Migration 1015 requires migrations 1011/1012 to grant EXECUTE to tribes_app';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(
      (SELECT routine.proacl FROM pg_proc routine WHERE routine.oid = hash_function),
      acldefault('f', (SELECT routine.proowner FROM pg_proc routine WHERE routine.oid = hash_function))
    )) acl
    WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC must not have EXECUTE on the partner claim-hash function';
  END IF;

  IF runtime_role_exists AND (has_table_privilege('tribes_app', hash_table, 'SELECT') OR
     has_table_privilege('tribes_app', hash_table, 'INSERT') OR
     has_table_privilege('tribes_app', hash_table, 'UPDATE') OR
     has_table_privilege('tribes_app', hash_table, 'DELETE') OR
     has_table_privilege('tribes_app', hash_table, 'TRUNCATE') OR
     has_table_privilege('tribes_app', hash_table, 'REFERENCES') OR
     has_table_privilege('tribes_app', hash_table, 'TRIGGER')) THEN
    RAISE EXCEPTION 'tribes_app must not have direct privileges on the partner claim-hash table';
  END IF;

  IF runtime_role_exists AND ledger_table IS NOT NULL AND has_table_privilege('tribes_app', ledger_table, 'SELECT') THEN
    RAISE EXCEPTION 'tribes_app must not have access to schema_migrations';
  END IF;
END;
$runtime_grants$;
