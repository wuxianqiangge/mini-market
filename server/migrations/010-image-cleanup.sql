BEGIN;
ALTER TABLE images ADD COLUMN IF NOT EXISTS last_cleanup_checked_at timestamptz;
CREATE INDEX IF NOT EXISTS images_cleanup_rotation ON images(last_cleanup_checked_at ASC NULLS FIRST,created_at,id);
CREATE OR REPLACE FUNCTION valid_image_deletion_names(names jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(names)='array' THEN
    jsonb_array_length(names) BETWEEN 1 AND 3 AND NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(names) item WHERE jsonb_typeof(item)<>'string'
      OR (item #>> '{}') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(-(list|avatar))?[.]jpg$'
    ) ELSE false END
$$;
CREATE TABLE IF NOT EXISTS image_deletion_jobs (
  id uuid PRIMARY KEY,
  image_id uuid NOT NULL UNIQUE,
  filenames jsonb NOT NULL CHECK(valid_image_deletion_names(filenames)),
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  last_error text
);
CREATE INDEX IF NOT EXISTS image_deletion_pending ON image_deletion_jobs(next_attempt_at,created_at) WHERE completed_at IS NULL;
CREATE OR REPLACE FUNCTION preserve_image_deletion_payload() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.image_id IS DISTINCT FROM OLD.image_id
    OR NEW.filenames IS DISTINCT FROM OLD.filenames OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'image deletion payload is immutable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS image_deletion_payload_immutable ON image_deletion_jobs;
CREATE TRIGGER image_deletion_payload_immutable BEFORE UPDATE ON image_deletion_jobs
  FOR EACH ROW EXECUTE FUNCTION preserve_image_deletion_payload();
GRANT DELETE ON images TO shop_runtime;
GRANT UPDATE(last_cleanup_checked_at) ON images TO shop_runtime;
GRANT SELECT,INSERT ON image_deletion_jobs TO shop_runtime;
GRANT UPDATE(next_attempt_at,completed_at,attempts,last_error) ON image_deletion_jobs TO shop_runtime;
COMMIT;
