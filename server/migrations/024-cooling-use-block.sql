BEGIN;
-- New holds/allocations must use unlocked income. Existing channel commitments
-- may still report a successful cash payment: record that fact and hold settlement.
CREATE OR REPLACE FUNCTION guard_income_use_maturity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lot income_lots%ROWTYPE; committed boolean:=false;
BEGIN
 SELECT * INTO lot FROM income_lots WHERE id=NEW.lot_id FOR UPDATE;
 IF NOT FOUND OR lot.user_id<>NEW.user_id THEN RAISE EXCEPTION 'income source owner mismatch'; END IF;
 IF TG_TABLE_NAME='fund_allocations' THEN
  IF NEW.kind NOT IN ('purchase','withdrawal') THEN RETURN NEW; END IF;
 END IF;
 IF NOT lot.held AND lot.unlock_at IS NOT NULL AND lot.unlock_at<=clock_timestamp() THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='fund_allocations' THEN
 IF NEW.kind='purchase' THEN
  SELECT EXISTS(SELECT 1 FROM wechat_income_holds h JOIN wechat_payment_receipts r ON r.order_id=h.order_id
   WHERE h.order_id=NEW.reference AND h.lot_id=NEW.lot_id AND h.user_id=NEW.user_id AND h.amount=NEW.amount) INTO committed;
  IF committed THEN RETURN NEW; END IF;
 END IF;
 END IF;
 RAISE EXCEPTION 'income is cooling or frozen; cannot trade or withdraw';
END $$;
DROP TRIGGER IF EXISTS income_allocation_maturity_guard ON fund_allocations;
CREATE TRIGGER income_allocation_maturity_guard BEFORE INSERT ON fund_allocations FOR EACH ROW EXECUTE FUNCTION guard_income_use_maturity();
DROP TRIGGER IF EXISTS income_hold_maturity_guard ON wechat_income_holds;
CREATE TRIGGER income_hold_maturity_guard BEFORE INSERT ON wechat_income_holds FOR EACH ROW EXECUTE FUNCTION guard_income_use_maturity();
COMMIT;
