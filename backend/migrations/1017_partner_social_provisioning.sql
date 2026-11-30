CREATE TABLE partner_social_tribe_provision_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL,
  application_id UUID NOT NULL,
  credential_id UUID NOT NULL REFERENCES partner_api_keys(id) ON DELETE RESTRICT,
  partner_tribe_id UUID NOT NULL,
  external_tribe_id TEXT NOT NULL,
  moderator_email TEXT CHECK (moderator_email IS NULL OR char_length(moderator_email) BETWEEN 3 AND 254),
  is_private BOOLEAN NOT NULL,
  request_fingerprint CHAR(64) NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  status TEXT NOT NULL DEFAULT 'pending_confirmation'
    CHECK (status IN ('pending_confirmation', 'confirmed', 'declined', 'expired', 'cancelled')),
  confirmation_token_hash CHAR(64)
    CHECK (confirmation_token_hash IS NULL OR confirmation_token_hash ~ '^[a-f0-9]{64}$'),
  confirmation_expires_at TIMESTAMPTZ,
  confirmation_generation INTEGER NOT NULL DEFAULT 0 CHECK (confirmation_generation >= 0),
  confirmed_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  declined_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  social_tribe_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  confirmed_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  FOREIGN KEY (partner_id, application_id)
    REFERENCES partner_applications(partner_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (partner_id, application_id, partner_tribe_id)
    REFERENCES partner_tribes(partner_id, application_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL AND social_tribe_id IS NOT NULL)),
  CHECK ((status = 'confirmed') = (confirmed_by_user_id IS NOT NULL)),
  CHECK ((status = 'declined') = (declined_by_user_id IS NOT NULL)),
  CHECK ((confirmation_token_hash IS NULL) = (confirmation_expires_at IS NULL)),
  UNIQUE (partner_id, application_id, partner_tribe_id),
  UNIQUE (partner_id, application_id, id)
);
CREATE INDEX partner_social_provision_pending_idx
  ON partner_social_tribe_provision_requests (confirmation_expires_at)
  WHERE status = 'pending_confirmation';
CREATE UNIQUE INDEX partner_social_provision_token_idx
  ON partner_social_tribe_provision_requests (confirmation_token_hash)
  WHERE confirmation_token_hash IS NOT NULL;

CREATE TABLE partner_social_provision_previews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  provision_request_id UUID NOT NULL REFERENCES partner_social_tribe_provision_requests(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmation_token_hash_snapshot CHAR(64) NOT NULL CHECK (confirmation_token_hash_snapshot ~ '^[a-f0-9]{64}$'),
  request_updated_at_snapshot TIMESTAMPTZ NOT NULL,
  partner_name_snapshot TEXT NOT NULL,
  application_name_snapshot TEXT NOT NULL,
  partner_tribe_updated_at_snapshot TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  responded_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > created_at),
  CHECK ((consumed_at IS NULL) = (responded_by_user_id IS NULL))
);
CREATE INDEX partner_social_provision_previews_expiry_idx
  ON partner_social_provision_previews (expires_at);

ALTER TABLE partner_social_tribe_link_history
  ADD COLUMN provision_request_id UUID UNIQUE
    REFERENCES partner_social_tribe_provision_requests(id) ON DELETE RESTRICT;

CREATE TABLE partner_social_member_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL,
  application_id UUID NOT NULL,
  credential_id UUID NOT NULL REFERENCES partner_api_keys(id) ON DELETE RESTRICT,
  partner_event_id UUID NOT NULL,
  partner_event_participant_id UUID NOT NULL REFERENCES partner_event_participants(id) ON DELETE RESTRICT,
  partner_tribe_id UUID NOT NULL,
  social_tribe_id UUID NOT NULL,
  social_link_id UUID NOT NULL REFERENCES partner_social_tribe_link_history(id) ON DELETE RESTRICT,
  external_invitation_id TEXT NOT NULL CHECK (
    char_length(external_invitation_id) BETWEEN 1 AND 128
    AND external_invitation_id = btrim(external_invitation_id)
    AND external_invitation_id !~ '[[:cntrl:]]'
  ),
  recipient_email TEXT CHECK (recipient_email IS NULL OR char_length(recipient_email) BETWEEN 3 AND 254),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')),
  cancel_reason TEXT CHECK (cancel_reason IN ('event_cancelled', 'participant_cancelled', 'partner_cancelled', 'social_link_revoked')),
  token_hash CHAR(64) CHECK (token_hash IS NULL OR token_hash ~ '^[a-f0-9]{64}$'),
  token_expires_at TIMESTAMPTZ,
  token_generation INTEGER NOT NULL DEFAULT 0 CHECK (token_generation >= 0),
  accepted_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  accepted_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  FOREIGN KEY (partner_id, application_id)
    REFERENCES partner_applications(partner_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (partner_id, application_id, partner_event_id)
    REFERENCES partner_events(partner_id, application_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (partner_id, application_id, partner_tribe_id)
    REFERENCES partner_tribes(partner_id, application_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CHECK ((token_hash IS NULL) = (token_expires_at IS NULL)),
  UNIQUE (partner_id, application_id, partner_event_participant_id),
  UNIQUE (partner_id, application_id, partner_event_id, external_invitation_id),
  UNIQUE (partner_id, application_id, id)
);
CREATE UNIQUE INDEX partner_event_participants_composite_id_idx
  ON partner_event_participants (partner_id, application_id, partner_event_id, id);
CREATE UNIQUE INDEX partner_events_composite_tribe_idx
  ON partner_events (partner_id, application_id, id, partner_tribe_id);
CREATE UNIQUE INDEX partner_social_link_composite_idx
  ON partner_social_tribe_link_history
    (partner_id, application_id, partner_tribe_id, social_tribe_id_snapshot, id);
ALTER TABLE partner_social_member_invitations
  ADD CONSTRAINT partner_social_invitation_participant_tenant_fk
    FOREIGN KEY (partner_id, application_id, partner_event_id, partner_event_participant_id)
    REFERENCES partner_event_participants(partner_id, application_id, partner_event_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT partner_social_invitation_event_tribe_fk
    FOREIGN KEY (partner_id, application_id, partner_event_id, partner_tribe_id)
    REFERENCES partner_events(partner_id, application_id, id, partner_tribe_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT partner_social_invitation_link_fk
    FOREIGN KEY (partner_id, application_id, partner_tribe_id, social_tribe_id, social_link_id)
    REFERENCES partner_social_tribe_link_history
      (partner_id, application_id, partner_tribe_id, social_tribe_id_snapshot, id)
    ON DELETE RESTRICT;
CREATE INDEX partner_social_member_invitation_pending_idx
  ON partner_social_member_invitations (social_tribe_id, lower(recipient_email), created_at DESC)
  WHERE status = 'pending';
CREATE UNIQUE INDEX partner_social_member_invitation_token_idx
  ON partner_social_member_invitations (token_hash)
  WHERE token_hash IS NOT NULL;

CREATE TABLE partner_social_email_rate_limits (
  application_id UUID NOT NULL REFERENCES partner_applications(id) ON DELETE CASCADE,
  recipient_hash CHAR(64) NOT NULL CHECK (recipient_hash ~ '^[a-f0-9]{64}$'),
  window_start TIMESTAMPTZ NOT NULL,
  send_count INTEGER NOT NULL CHECK (send_count > 0),
  PRIMARY KEY (application_id, recipient_hash, window_start)
);
CREATE INDEX partner_social_email_rate_limits_expiry_idx
  ON partner_social_email_rate_limits (window_start);

CREATE TABLE partner_social_invitation_previews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  invitation_id UUID NOT NULL REFERENCES partner_social_member_invitations(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invitation_token_hash_snapshot CHAR(64) NOT NULL CHECK (invitation_token_hash_snapshot ~ '^[a-f0-9]{64}$'),
  invitation_updated_at_snapshot TIMESTAMPTZ NOT NULL,
  social_tribe_id_snapshot UUID NOT NULL REFERENCES tribes(id) ON DELETE CASCADE,
  event_title_snapshot TEXT NOT NULL,
  social_tribe_name_snapshot TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  responded_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK ((consumed_at IS NULL) = (responded_by_user_id IS NULL))
);
CREATE INDEX partner_social_invitation_previews_expiry_idx
  ON partner_social_invitation_previews (expires_at);

ALTER TABLE email_queue
  ADD COLUMN partner_social_provision_id UUID
    REFERENCES partner_social_tribe_provision_requests(id) ON DELETE SET NULL,
  ADD COLUMN partner_social_invitation_id UUID
    REFERENCES partner_social_member_invitations(id) ON DELETE SET NULL,
  ADD COLUMN delivery_generation INTEGER;
ALTER TABLE email_queue DROP CONSTRAINT email_queue_kind_check;
ALTER TABLE email_queue ADD CONSTRAINT email_queue_kind_check CHECK (kind IN (
  'registration', 'password_reset', 'tribe_invitation',
  'partner_social_moderator_confirmation', 'partner_social_member_invitation'
));
ALTER TABLE email_queue ADD CONSTRAINT email_queue_partner_delivery_check CHECK (
  (kind = 'partner_social_moderator_confirmation' AND partner_social_provision_id IS NOT NULL
    AND partner_social_invitation_id IS NULL AND delivery_generation IS NOT NULL)
  OR (kind = 'partner_social_member_invitation' AND partner_social_invitation_id IS NOT NULL
    AND partner_social_provision_id IS NULL AND delivery_generation IS NOT NULL)
  OR (kind NOT IN ('partner_social_moderator_confirmation', 'partner_social_member_invitation')
    AND partner_social_provision_id IS NULL AND partner_social_invitation_id IS NULL
    AND delivery_generation IS NULL)
);
CREATE UNIQUE INDEX email_queue_partner_provision_generation_idx
  ON email_queue (partner_social_provision_id, delivery_generation)
  WHERE partner_social_provision_id IS NOT NULL;
CREATE UNIQUE INDEX email_queue_partner_invitation_generation_idx
  ON email_queue (partner_social_invitation_id, delivery_generation)
  WHERE partner_social_invitation_id IS NOT NULL;

CREATE FUNCTION cancel_partner_social_invitations_for_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL THEN
    UPDATE partner_social_member_invitations
    SET status = 'cancelled', cancel_reason = 'event_cancelled',
        token_hash = NULL, token_expires_at = NULL, updated_at = clock_timestamp(),
        responded_at = clock_timestamp()
    WHERE partner_id = NEW.partner_id AND application_id = NEW.application_id
      AND partner_event_id = NEW.id AND status = 'pending';
    UPDATE email_queue q
    SET status = 'skipped', locked_at = NULL
    FROM partner_social_member_invitations i
    WHERE q.partner_social_invitation_id = i.id
      AND i.partner_event_id = NEW.id AND i.status = 'cancelled'
      AND q.kind = 'partner_social_member_invitation' AND q.status = 'pending';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER partner_events_cancel_social_invitations
  AFTER UPDATE OF cancelled_at ON partner_events
  FOR EACH ROW EXECUTE FUNCTION cancel_partner_social_invitations_for_event();

CREATE FUNCTION cancel_partner_social_invitation_for_participant() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'active' AND NEW.status = 'cancelled' THEN
    UPDATE partner_social_member_invitations
    SET status = 'cancelled', cancel_reason = 'participant_cancelled',
        token_hash = NULL, token_expires_at = NULL, updated_at = clock_timestamp(),
        responded_at = clock_timestamp()
    WHERE partner_id = NEW.partner_id AND application_id = NEW.application_id
      AND partner_event_participant_id = NEW.id AND status = 'pending';
    UPDATE email_queue q
    SET status = 'skipped', locked_at = NULL
    FROM partner_social_member_invitations i
    WHERE q.partner_social_invitation_id = i.id
      AND i.partner_event_participant_id = NEW.id AND i.status = 'cancelled'
      AND q.kind = 'partner_social_member_invitation' AND q.status = 'pending';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER partner_participants_cancel_social_invitation
  AFTER UPDATE OF status ON partner_event_participants
  FOR EACH ROW EXECUTE FUNCTION cancel_partner_social_invitation_for_participant();

CREATE FUNCTION cancel_partner_social_invitations_for_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    UPDATE partner_social_member_invitations
    SET status = 'cancelled', cancel_reason = 'social_link_revoked',
        token_hash = NULL, token_expires_at = NULL, updated_at = clock_timestamp(),
        responded_at = clock_timestamp()
    WHERE social_link_id = NEW.id AND status = 'pending';
    UPDATE email_queue q
    SET status = 'skipped', locked_at = NULL
    FROM partner_social_member_invitations i
    WHERE q.partner_social_invitation_id = i.id AND i.social_link_id = NEW.id
      AND q.kind = 'partner_social_member_invitation' AND q.status = 'pending';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER partner_social_link_cancel_invitations
  AFTER UPDATE OF revoked_at ON partner_social_tribe_link_history
  FOR EACH ROW EXECUTE FUNCTION cancel_partner_social_invitations_for_link();

DO $partner_social_runtime_grants$
DECLARE
  target_schema TEXT := current_schema();
  relation_name TEXT;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'partner_social_tribe_provision_requests', 'partner_social_provision_previews',
    'partner_social_member_invitations', 'partner_social_email_rate_limits',
    'partner_social_invitation_previews'
  ] LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM PUBLIC', target_schema, relation_name);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tribes_app') THEN
    FOREACH relation_name IN ARRAY ARRAY[
      'partner_social_tribe_provision_requests', 'partner_social_provision_previews',
      'partner_social_member_invitations', 'partner_social_email_rate_limits',
      'partner_social_invitation_previews'
    ] LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM tribes_app', target_schema, relation_name);
    END LOOP;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.partner_social_tribe_provision_requests TO tribes_app', target_schema);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.partner_social_provision_previews TO tribes_app', target_schema);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.partner_social_invitation_previews TO tribes_app', target_schema);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.partner_social_member_invitations TO tribes_app', target_schema);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.partner_social_email_rate_limits TO tribes_app', target_schema);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.email_queue TO tribes_app', target_schema);
    EXECUTE format('GRANT USAGE ON SEQUENCE %I.email_queue_id_seq TO tribes_app', target_schema);
    EXECUTE format('GRANT INSERT, UPDATE ON TABLE %I.partner_social_tribe_link_history TO tribes_app', target_schema);
  END IF;
END;
$partner_social_runtime_grants$;
