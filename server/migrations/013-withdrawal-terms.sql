BEGIN;
ALTER TABLE withdrawals DROP CONSTRAINT IF EXISTS withdrawals_fixed_fee;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_fixed_fee CHECK(fee=((amount*15+50)/100));
CREATE OR REPLACE FUNCTION guard_withdrawal_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.id,NEW.user_id,NEW.amount,NEW.fee,NEW.net,NEW.created_at) IS DISTINCT FROM
    (OLD.id,OLD.user_id,OLD.amount,OLD.fee,OLD.net,OLD.created_at)
 THEN RAISE EXCEPTION 'original withdrawal terms are immutable'; END IF;
 IF OLD.payout_reference IS NOT NULL AND NEW.payout_reference IS DISTINCT FROM OLD.payout_reference
 THEN RAISE EXCEPTION 'confirmed payout reference is immutable'; END IF;
 IF OLD.settled_at IS NOT NULL AND NEW.settled_at IS DISTINCT FROM OLD.settled_at
 THEN RAISE EXCEPTION 'withdrawal settlement time is immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS withdrawal_terms_guard ON withdrawals;
CREATE TRIGGER withdrawal_terms_guard BEFORE UPDATE ON withdrawals FOR EACH ROW EXECUTE FUNCTION guard_withdrawal_terms();
COMMIT;
