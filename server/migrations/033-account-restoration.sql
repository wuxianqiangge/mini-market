BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_version bigint NOT NULL DEFAULT 0 CHECK(account_version>=0);
CREATE TABLE IF NOT EXISTS account_restorations(
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),account_version bigint NOT NULL,
 closed_at timestamptz NOT NULL,closed_by text,closure_reason text,
 actor text NOT NULL,reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 6 AND 500),
 identity_verified boolean NOT NULL CHECK(identity_verified),request_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(user_id,account_version)
);
GRANT SELECT,INSERT ON account_restorations TO shop_runtime;
CREATE INDEX IF NOT EXISTS account_restorations_created ON account_restorations(created_at DESC);
DROP TRIGGER IF EXISTS account_restorations_immutable ON account_restorations;
CREATE TRIGGER account_restorations_immutable BEFORE UPDATE OR DELETE ON account_restorations FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
CREATE OR REPLACE FUNCTION guard_closed_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.account_version IS DISTINCT FROM OLD.account_version THEN RAISE EXCEPTION 'account version managed by lifecycle'; END IF;
 IF OLD.closed_at IS NOT NULL THEN
  IF NEW.closed_at IS NULL THEN
   IF NEW.closed_by IS NOT NULL OR NEW.closure_reason IS NOT NULL OR
      (NEW.nickname,NEW.avatar) IS DISTINCT FROM (OLD.nickname,OLD.avatar) OR
      NOT EXISTS(SELECT 1 FROM account_restorations r WHERE r.id::text=current_setting('market.account_restore_id',true)
       AND r.user_id=OLD.id AND r.account_version=OLD.account_version AND r.closed_at=OLD.closed_at
       AND r.actor=current_setting('market.account_restore_actor',true) AND r.created_at>=transaction_timestamp())
   THEN RAISE EXCEPTION 'closed account cannot be reopened or edited without restoration proof'; END IF;
   NEW.account_version:=OLD.account_version+1;
  ELSIF (NEW.closed_at,NEW.closed_by,NEW.closure_reason,NEW.nickname,NEW.avatar) IS DISTINCT FROM
        (OLD.closed_at,OLD.closed_by,OLD.closure_reason,OLD.nickname,OLD.avatar)
  THEN RAISE EXCEPTION 'closed account cannot be reopened or edited'; END IF;
 ELSIF NEW.closed_at IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM orders WHERE (buyer_id=NEW.id OR seller_id=NEW.id) AND status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'))
   OR EXISTS(SELECT 1 FROM wallets WHERE user_id=NEW.id AND (spendable<>0 OR sale_frozen<>0 OR withdrawal_frozen<>0 OR withdrawable<>0))
   OR EXISTS(SELECT 1 FROM withdrawals WHERE user_id=NEW.id AND status NOT IN ('paid','rejected'))
   OR EXISTS(SELECT 1 FROM income_lots WHERE user_id=NEW.id AND remaining<>0)
  THEN RAISE EXCEPTION 'account closure has unfinished business or balance'; END IF;
  NEW.account_version:=OLD.account_version+1;
 END IF;
 RETURN NEW;
END $$;
COMMIT;
