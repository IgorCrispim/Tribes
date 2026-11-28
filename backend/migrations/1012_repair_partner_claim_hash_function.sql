-- Repair installations where 1011 was recorded but the executable object is
-- absent. This is intentionally independent of 1011's constraint changes.
DO $repair$
DECLARE
  target_schema TEXT := current_schema();
BEGIN
  IF target_schema IS NULL OR to_regclass(format('%I.partner_event_participant_claim_token_hashes', target_schema)) IS NULL THEN
    RAISE EXCEPTION 'Migration 1012 requires partner_event_participant_claim_token_hashes in the current schema';
  END IF;

  EXECUTE format($create_function$
    CREATE OR REPLACE FUNCTION %I.record_partner_participant_claim_token_hash(
      p_token_hash CHAR(64),
      p_participant_id UUID,
      p_secret_version BIGINT
    ) RETURNS BOOLEAN
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog
    AS $function_body$
    BEGIN
      INSERT INTO %I.partner_event_participant_claim_token_hashes
        (token_hash, participant_id, secret_version)
      VALUES (p_token_hash, p_participant_id, p_secret_version)
      ON CONFLICT (token_hash) DO NOTHING;
      RETURN FOUND;
    END;
    $function_body$
  $create_function$, target_schema, target_schema);

  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) FROM PUBLIC',
    target_schema
  );
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tribes_app') THEN
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %I.record_partner_participant_claim_token_hash(CHAR, UUID, BIGINT) TO tribes_app',
      target_schema
    );
  END IF;
END;
$repair$;
