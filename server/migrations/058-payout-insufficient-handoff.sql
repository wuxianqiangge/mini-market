BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS send_disabled boolean NOT NULL DEFAULT false;
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS handoff_by text;
ALTER TABLE payout_attempts ADD COLUMN IF NOT EXISTS handoff_at timestamptz;
CREATE INDEX IF NOT EXISTS payout_attempt_handoff ON payout_attempts(withdrawal_id) WHERE send_disabled;
CREATE OR REPLACE FUNCTION guard_payout_handoff() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.send_disabled OR NEW.handoff_by IS NOT NULL OR NEW.handoff_at IS NOT NULL THEN RAISE EXCEPTION 'handoff must follow an existing insufficient balance attempt'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.send_disabled THEN
  IF (NEW.send_disabled,NEW.handoff_by,NEW.handoff_at,NEW.status,NEW.error_code,NEW.transfer_bill_no,NEW.resume_requested,NEW.cancel_requested,NEW.lease_token,NEW.lease_until,NEW.next_query_at)
   IS DISTINCT FROM (OLD.send_disabled,OLD.handoff_by,OLD.handoff_at,OLD.status,OLD.error_code,OLD.transfer_bill_no,OLD.resume_requested,OLD.cancel_requested,OLD.lease_token,OLD.lease_until,OLD.next_query_at)
  THEN RAISE EXCEPTION 'handed off payout is permanently disabled'; END IF;
 ELSIF NEW.send_disabled THEN
  IF OLD.status<>'unknown' OR OLD.error_code<>'NOT_ENOUGH' OR OLD.transfer_bill_no IS NOT NULL
   OR (NEW.status,NEW.error_code,NEW.transfer_bill_no) IS DISTINCT FROM (OLD.status,OLD.error_code,OLD.transfer_bill_no)
   OR OLD.resume_requested OR OLD.cancel_requested OR OLD.lease_until>clock_timestamp()
   OR NEW.resume_requested OR NEW.cancel_requested OR NEW.lease_token IS NOT NULL OR NEW.lease_until IS NOT NULL
   OR NEW.next_query_at<>'infinity'::timestamptz OR coalesce(NEW.handoff_by,'')='' OR NEW.handoff_at IS NULL
   OR NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.id=OLD.withdrawal_id AND w.payout_channel='wechat' AND w.status='unknown')
   OR EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=OLD.id AND r.kind='transfer')
  THEN RAISE EXCEPTION 'insufficient balance handoff conditions not met'; END IF;
 ELSIF (NEW.handoff_by,NEW.handoff_at) IS DISTINCT FROM (OLD.handoff_by,OLD.handoff_at) THEN
  RAISE EXCEPTION 'handoff evidence requires disabled sending';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS payout_handoff_guard ON payout_attempts;
CREATE TRIGGER payout_handoff_guard BEFORE INSERT OR UPDATE ON payout_attempts FOR EACH ROW EXECUTE FUNCTION guard_payout_handoff();
CREATE OR REPLACE FUNCTION guard_withdrawal_channel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.amount,NEW.fee,NEW.net,NEW.user_id) IS DISTINCT FROM (OLD.amount,OLD.fee,OLD.net,OLD.user_id) THEN RAISE EXCEPTION 'withdrawal terms are immutable'; END IF;
 IF NEW.payout_channel<>OLD.payout_channel AND NOT (
  (OLD.status IN ('pending','failed') OR OLD.status='unknown' AND OLD.payout_channel='wechat' AND NEW.payout_channel='manual'
   AND EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND a.send_disabled)) AND (
   (OLD.payout_channel='wechat' AND NEW.payout_channel='manual' AND NEW.status IN ('pending','processing')) OR
   (OLD.payout_channel='manual' AND NEW.payout_channel='wechat' AND NEW.status='pending'
    AND NOT EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND a.send_disabled))
  ) AND NOT EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND NOT a.send_disabled AND
   (a.status NOT IN ('FAIL','CANCELLED','blocked') OR a.status IN ('FAIL','CANCELLED') AND NOT EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=a.id AND r.kind='transfer' AND r.state=a.status)))
 ) THEN RAISE EXCEPTION 'unresolved payout or completed withdrawal cannot change channel'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_manual_withdrawal_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status=OLD.status THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM payout_attempts a JOIN payout_receipts r ON r.reference=a.id AND r.kind='transfer' AND r.state='SUCCESS' WHERE a.withdrawal_id=OLD.id AND a.send_disabled)
 THEN RAISE EXCEPTION 'handed off payout has conflicting success receipt'; END IF;
 IF NOT (
  (OLD.status='pending' AND NEW.status IN ('processing','rejected')) OR
  (OLD.status='processing' AND NEW.status IN ('paid','unknown','failed')) OR
  (OLD.status='unknown' AND NEW.status IN ('paid','failed')) OR
  (OLD.status='failed' AND NEW.status IN ('pending','rejected')) OR
  (OLD.status='unknown' AND OLD.payout_channel='wechat' AND NEW.payout_channel='manual' AND NEW.status='pending'
   AND EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND a.send_disabled)) OR
  (OLD.status='unknown' AND OLD.payout_channel='wechat' AND NEW.payout_channel='wechat' AND NEW.status='rejected'
   AND EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND a.send_disabled)
   AND NOT EXISTS(SELECT 1 FROM payout_attempts a WHERE a.withdrawal_id=OLD.id AND NOT a.send_disabled AND a.status NOT IN ('FAIL','CANCELLED','blocked'))
   AND EXISTS(SELECT 1 FROM ledger l WHERE l.reference=OLD.id AND l.user_id=OLD.user_id AND l.kind='withdrawal-rejected'
    AND l.withdrawal_frozen_delta=-OLD.amount AND l.withdrawable_delta=OLD.amount))
 ) THEN RAISE EXCEPTION 'illegal manual withdrawal transition'; END IF;
 RETURN NEW;
END $$;
COMMIT;
