BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS review_expires_at timestamptz;
CREATE OR REPLACE FUNCTION guard_payout_review_deadline() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.review_expires_at IS DISTINCT FROM OLD.review_expires_at THEN RAISE EXCEPTION 'payout review deadline is immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS payout_review_deadline_guard ON payout_attempts;
CREATE TRIGGER payout_review_deadline_guard BEFORE UPDATE OF review_expires_at ON payout_attempts FOR EACH ROW EXECUTE FUNCTION guard_payout_review_deadline();
COMMIT;
