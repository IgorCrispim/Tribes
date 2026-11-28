CREATE TABLE partner_credential_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL,
  application_id UUID NOT NULL,
  recipient_email TEXT CHECK (recipient_email IS NULL OR char_length(recipient_email) BETWEEN 3 AND 254),
  label TEXT NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  scopes TEXT[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 9),
  expires_at TIMESTAMPTZ NOT NULL,
  link_token_hash CHAR(64) NOT NULL UNIQUE CHECK (link_token_hash ~ '^[a-f0-9]{64}$'),
  verification_code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivery_expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  credential_id UUID REFERENCES partner_api_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (partner_id, application_id)
    REFERENCES partner_applications(partner_id, id) ON DELETE RESTRICT,
  CHECK (delivery_expires_at > created_at),
  CHECK ((claimed_at IS NULL) = (credential_id IS NULL))
);
CREATE INDEX partner_credential_deliveries_pending_idx
  ON partner_credential_deliveries (delivery_expires_at)
  WHERE claimed_at IS NULL AND cancelled_at IS NULL;

CREATE TABLE partner_admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  partner_id UUID NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
  application_id UUID,
  credential_id UUID REFERENCES partner_api_keys(id) ON DELETE RESTRICT,
  delivery_id UUID REFERENCES partner_credential_deliveries(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 80),
  resource_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (partner_id, application_id)
    REFERENCES partner_applications(partner_id, id) ON DELETE RESTRICT
);
CREATE INDEX partner_admin_audit_logs_created_idx
  ON partner_admin_audit_logs (created_at DESC, id DESC);

DO $partner_admin_runtime_grants$
DECLARE
  target_schema TEXT := current_schema();
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tribes_app') THEN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE %I.partner_credential_deliveries TO tribes_app', target_schema);
    EXECUTE format('GRANT INSERT ON TABLE %I.partner_admin_audit_logs TO tribes_app', target_schema);
  END IF;
END;
$partner_admin_runtime_grants$;
