BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS resume_requested boolean NOT NULL DEFAULT false;
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS resume_review_expires_at timestamptz;
CREATE TABLE IF NOT EXISTS payout_resume_budget (
 attempt_id uuid NOT NULL REFERENCES payout_attempts(id),
 day date NOT NULL,
 released boolean NOT NULL DEFAULT false,
 PRIMARY KEY(attempt_id,day)
);
GRANT SELECT,INSERT,UPDATE ON payout_resume_budget TO shop_runtime;
CREATE OR REPLACE FUNCTION guard_withdrawal_channel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.amount,NEW.fee,NEW.net,NEW.user_id) IS DISTINCT FROM (OLD.amount,OLD.fee,OLD.net,OLD.user_id) THEN RAISE EXCEPTION 'withdrawal terms are immutable'; END IF;
 IF NEW.payout_channel<>OLD.payout_channel AND NOT (
  OLD.payout_channel='wechat' AND NEW.payout_channel='manual' AND OLD.status IN ('pending','failed') AND NEW.status='processing'
  AND NOT EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND (a.status NOT IN ('FAIL','CANCELLED','blocked') OR a.status IN ('FAIL','CANCELLED') AND NOT EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=a.id AND r.kind='transfer' AND r.state=a.status)))
 ) THEN RAISE EXCEPTION 'unresolved payout cannot change channel'; END IF;
 RETURN NEW;
END; $$;
COMMIT;
