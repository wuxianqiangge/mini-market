BEGIN;
CREATE INDEX IF NOT EXISTS images_created_scan ON images(created_at,id);
CREATE INDEX IF NOT EXISTS images_missing_variants ON images(created_at,id) WHERE list_filename IS NULL OR avatar_filename IS NULL;
COMMIT;
