BEGIN;
ALTER TABLE images ADD COLUMN IF NOT EXISTS list_filename text;
ALTER TABLE images ADD COLUMN IF NOT EXISTS list_bytes integer;
ALTER TABLE images ADD COLUMN IF NOT EXISTS avatar_filename text;
ALTER TABLE images ADD COLUMN IF NOT EXISTS avatar_bytes integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='images'::regclass AND conname='images_variant_pairs') THEN
    ALTER TABLE images ADD CONSTRAINT images_variant_pairs CHECK (
      ((list_filename IS NULL AND list_bytes IS NULL) OR (list_filename IS NOT NULL AND list_bytes IS NOT NULL AND list_bytes BETWEEN 1 AND 204800)) AND
      ((avatar_filename IS NULL AND avatar_bytes IS NULL) OR (avatar_filename IS NOT NULL AND avatar_bytes IS NOT NULL AND avatar_bytes BETWEEN 1 AND 204800)) AND
      (list_filename IS NULL OR list_filename ~ '^[a-f0-9-]{36}-list[.]jpg$') AND
      (avatar_filename IS NULL OR avatar_filename ~ '^[a-f0-9-]{36}-avatar[.]jpg$')
    );
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS images_list_filename ON images(list_filename) WHERE list_filename IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS images_avatar_filename ON images(avatar_filename) WHERE avatar_filename IS NOT NULL;
GRANT UPDATE(list_filename,list_bytes,avatar_filename,avatar_bytes) ON images TO shop_runtime;
COMMIT;
