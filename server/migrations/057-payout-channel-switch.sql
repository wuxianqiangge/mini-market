BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;
ALTER TABLE payout_attempts DROP CONSTRAINT IF EXISTS payout_attempts_status_check;
ALTER TABLE payout_attempts ADD CONSTRAINT payout_attempts_status_check CHECK(status IN ('queued','submitting','unknown','ACCEPTED','PROCESSING','TRANSFERING','CANCELING','SUCCESS','FAIL','CANCELLED','blocked'));
CREATE OR REPLACE FUNCTION guard_withdrawal_channel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.amount,NEW.fee,NEW.net,NEW.user_id) IS DISTINCT FROM (OLD.amount,OLD.fee,OLD.net,OLD.user_id) THEN RAISE EXCEPTION 'withdrawal terms are immutable'; END IF;
 IF NEW.payout_channel<>OLD.payout_channel AND NOT (
  OLD.status IN ('pending','failed') AND (
   (OLD.payout_channel='wechat' AND NEW.payout_channel='manual' AND NEW.status IN ('pending','processing')) OR
   (OLD.payout_channel='manual' AND NEW.payout_channel='wechat' AND NEW.status='pending')
  ) AND NOT EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND (a.status NOT IN ('FAIL','CANCELLED','blocked') OR a.status IN ('FAIL','CANCELLED') AND NOT EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=a.id AND r.kind='transfer' AND r.state=a.status)))
 ) THEN RAISE EXCEPTION 'unresolved payout or completed withdrawal cannot change channel'; END IF;
 RETURN NEW;
END $$;
COMMIT;
