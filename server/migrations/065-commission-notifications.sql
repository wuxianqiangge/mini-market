BEGIN;
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS claim_revision bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS commission_notification_consents (
 commission_id uuid PRIMARY KEY REFERENCES commissions(id),user_id uuid NOT NULL REFERENCES users(id),template_id text NOT NULL,
 granted integer NOT NULL DEFAULT 0 CHECK(granted>=0),used integer NOT NULL DEFAULT 0 CHECK(used>=0 AND used<=granted),accepted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS commission_notification_grants (
 user_id uuid NOT NULL REFERENCES users(id),grant_key text NOT NULL,commission_id uuid NOT NULL REFERENCES commissions(id),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,grant_key)
);
CREATE TABLE IF NOT EXISTS commission_notification_tasks (
 id uuid PRIMARY KEY,commission_id uuid NOT NULL REFERENCES commissions(id),user_id uuid NOT NULL REFERENCES users(id),claim_revision bigint NOT NULL,template_id text NOT NULL,title text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','skipped')),
 attempts integer NOT NULL DEFAULT 0,quota_reserved boolean NOT NULL DEFAULT false,error_code text NOT NULL DEFAULT '',event_at timestamptz NOT NULL DEFAULT now(),due_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(commission_id,claim_revision)
);
CREATE INDEX IF NOT EXISTS commission_notification_due ON commission_notification_tasks(due_at,id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS commission_notification_cleanup ON commission_notification_tasks(updated_at,id);
CREATE INDEX IF NOT EXISTS commission_notification_grant_cleanup ON commission_notification_grants(created_at,user_id,grant_key);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shop_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON commission_notification_consents,commission_notification_tasks TO shop_runtime;
 GRANT DELETE ON commission_notification_tasks,commission_notification_grants TO shop_runtime;
 GRANT SELECT,INSERT ON commission_notification_grants TO shop_runtime;
END IF; END $$;
COMMIT;
