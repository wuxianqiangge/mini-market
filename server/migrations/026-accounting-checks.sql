BEGIN;
CREATE TABLE IF NOT EXISTS accounting_check_state (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 report jsonb,
 checked_at timestamptz,
 started_at timestamptz,
 finished_at timestamptz,
 failed boolean NOT NULL DEFAULT false
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shop_runtime') THEN
  GRANT SELECT,INSERT,UPDATE ON accounting_check_state TO shop_runtime;
 END IF;
END $$;
COMMIT;
