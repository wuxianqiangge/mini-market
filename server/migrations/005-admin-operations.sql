BEGIN;
CREATE TABLE IF NOT EXISTS account_restrictions (
 user_id uuid NOT NULL REFERENCES users(id),scope text NOT NULL CHECK(scope IN ('listing','trading','withdrawal')),
 active boolean NOT NULL DEFAULT true,reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 1000),
 actor text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,scope)
);
CREATE INDEX IF NOT EXISTS ledger_admin_reference ON ledger(reference,id DESC);
GRANT SELECT,INSERT,UPDATE ON account_restrictions TO shop_runtime;
COMMIT;
