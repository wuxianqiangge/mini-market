BEGIN;
ALTER TABLE withdrawals DROP CONSTRAINT IF EXISTS withdrawals_status_check;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_status_check CHECK(status IN ('pending','processing','unknown','failed','paid','rejected'));
ALTER TABLE admin_audit ADD COLUMN IF NOT EXISTS from_state text;
ALTER TABLE admin_audit ADD COLUMN IF NOT EXISTS to_state text;
ALTER TABLE admin_audit ADD COLUMN IF NOT EXISTS evidence text NOT NULL DEFAULT '';
CREATE OR REPLACE FUNCTION guard_manual_withdrawal_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status=OLD.status THEN RETURN NEW; END IF;
 IF NOT (
   (OLD.status='pending' AND NEW.status IN ('processing','rejected')) OR
   (OLD.status='processing' AND NEW.status IN ('paid','unknown','failed')) OR
   (OLD.status='unknown' AND NEW.status IN ('paid','failed')) OR
   (OLD.status='failed' AND NEW.status IN ('pending','rejected'))
 ) THEN RAISE EXCEPTION 'illegal manual withdrawal transition'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS withdrawals_manual_state_guard ON withdrawals;
CREATE TRIGGER withdrawals_manual_state_guard BEFORE UPDATE OF status ON withdrawals FOR EACH ROW EXECUTE FUNCTION guard_manual_withdrawal_state();
COMMIT;
