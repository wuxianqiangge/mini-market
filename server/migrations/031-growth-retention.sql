BEGIN;
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at,token_hash);
CREATE INDEX IF NOT EXISTS image_deletion_completed ON image_deletion_jobs(completed_at,id) WHERE completed_at IS NOT NULL;
GRANT DELETE ON searches,admin_login_attempts,image_deletion_jobs TO shop_runtime;
COMMIT;
