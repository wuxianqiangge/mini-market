BEGIN;
CREATE TABLE IF NOT EXISTS admin_login_attempts (
 id bigserial PRIMARY KEY,
 ip_hash text NOT NULL,
 success boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_login_attempts_time ON admin_login_attempts(created_at);
GRANT SELECT,INSERT,UPDATE ON admin_login_attempts TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE admin_login_attempts_id_seq TO shop_runtime;
COMMIT;
