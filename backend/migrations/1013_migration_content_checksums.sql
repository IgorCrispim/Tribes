-- Start recording content checksums for migrations applied from this version
-- onward. Existing rows stay NULL because their historical SQL contents cannot
-- be verified retroactively.
ALTER TABLE schema_migrations
  ADD COLUMN IF NOT EXISTS checksum TEXT
    CHECK (checksum IS NULL OR checksum ~ '^[a-f0-9]{64}$');
