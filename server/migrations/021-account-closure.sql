ALTER TABLE users ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS closed_by text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS closure_reason text;
CREATE OR REPLACE FUNCTION guard_closed_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.closed_at IS NOT NULL AND
  (NEW.closed_at,NEW.closed_by,NEW.closure_reason,NEW.nickname,NEW.avatar) IS DISTINCT FROM
  (OLD.closed_at,OLD.closed_by,OLD.closure_reason,OLD.nickname,OLD.avatar)
 THEN RAISE EXCEPTION 'closed account cannot be reopened or edited'; END IF;
 IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM orders WHERE (buyer_id=NEW.id OR seller_id=NEW.id) AND status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'))
   OR EXISTS(SELECT 1 FROM wallets WHERE user_id=NEW.id AND (spendable<>0 OR sale_frozen<>0 OR withdrawal_frozen<>0 OR withdrawable<>0))
   OR EXISTS(SELECT 1 FROM withdrawals WHERE user_id=NEW.id AND status NOT IN ('paid','rejected'))
   OR EXISTS(SELECT 1 FROM income_lots WHERE user_id=NEW.id AND remaining<>0)
  THEN RAISE EXCEPTION 'account closure has unfinished business or balance'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_closure_guard ON users;
CREATE TRIGGER users_closure_guard BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION guard_closed_account();

CREATE INDEX IF NOT EXISTS users_closed_version ON users(closed_at DESC) WHERE closed_at IS NOT NULL;
