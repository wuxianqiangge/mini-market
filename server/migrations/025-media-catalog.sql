BEGIN;
CREATE INDEX IF NOT EXISTS goods_public_keyset ON goods(status,created_at DESC,id DESC) WHERE stock>0;
CREATE INDEX IF NOT EXISTS users_closed_version ON users(closed_at DESC) WHERE closed_at IS NOT NULL;
COMMIT;
