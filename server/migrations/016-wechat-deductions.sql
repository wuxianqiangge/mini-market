BEGIN;
ALTER TABLE wechat_payments ADD COLUMN IF NOT EXISTS consumption_offset bigint NOT NULL DEFAULT 0 CHECK(consumption_offset>=0);
ALTER TABLE wechat_payments ADD COLUMN IF NOT EXISTS income_offset bigint NOT NULL DEFAULT 0 CHECK(income_offset>=0);
ALTER TABLE wechat_payments ADD COLUMN IF NOT EXISTS prepay_rejected boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_wechat bigint NOT NULL DEFAULT 0 CHECK(payment_wechat>=0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_offset_choice text CHECK(payment_offset_choice IN ('CONSUMPTION','WITHDRAWABLE'));
UPDATE orders o SET payment_wechat=p.amount,payment_offset_choice=CASE WHEN p.consumption_offset>0 THEN 'CONSUMPTION' WHEN p.income_offset>0 THEN 'WITHDRAWABLE' ELSE NULL END
 FROM wechat_payments p WHERE p.order_id=o.id AND o.payment_wechat=0;
-- Older paid fixtures may queue deferred checks; finish them before changing constraints.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
CREATE TABLE IF NOT EXISTS wechat_income_holds(
 order_id uuid NOT NULL REFERENCES wechat_payments(order_id),lot_id uuid NOT NULL REFERENCES income_lots(id),
 user_id uuid NOT NULL REFERENCES users(id),amount bigint NOT NULL CHECK(amount>0),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(order_id,lot_id)
);
DROP TRIGGER IF EXISTS wechat_income_holds_immutable ON wechat_income_holds;
CREATE TRIGGER wechat_income_holds_immutable BEFORE UPDATE OR DELETE ON wechat_income_holds FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
GRANT SELECT,INSERT ON wechat_income_holds TO shop_runtime;
CREATE OR REPLACE VIEW active_wechat_offsets AS
 SELECT p.order_id,o.buyer_id user_id,p.consumption_offset,p.income_offset FROM wechat_payments p JOIN orders o ON o.id=p.order_id
 WHERE o.status='PENDING_PAYMENT' AND o.paid_at IS NULL;
CREATE OR REPLACE VIEW active_wechat_income_holds AS
 SELECT h.* FROM wechat_income_holds h JOIN active_wechat_offsets p ON p.order_id=h.order_id AND p.user_id=h.user_id;
GRANT SELECT ON active_wechat_offsets,active_wechat_income_holds TO shop_runtime;
CREATE OR REPLACE FUNCTION guard_wechat_attempt_terms() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.order_id,NEW.out_trade_no,NEW.appid,NEW.mchid,NEW.payer_openid,NEW.amount,NEW.created_at,NEW.consumption_offset,NEW.income_offset)
 IS DISTINCT FROM (OLD.order_id,OLD.out_trade_no,OLD.appid,OLD.mchid,OLD.payer_openid,OLD.amount,OLD.created_at,OLD.consumption_offset,OLD.income_offset)
 OR (OLD.prepay_rejected AND (NOT NEW.prepay_rejected OR NEW.prepay_id IS DISTINCT FROM OLD.prepay_id))
 THEN RAISE EXCEPTION 'wechat payment terms are immutable';END IF;RETURN NEW;END; $$;
CREATE OR REPLACE FUNCTION guard_order_payment() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.buyer_id<>OLD.buyer_id OR NEW.seller_id<>OLD.seller_id OR NEW.good_id<>OLD.good_id OR NEW.price<>OLD.price OR NEW.category<>OLD.category OR NEW.policy<>OLD.policy THEN RAISE EXCEPTION 'order terms are immutable';END IF;
 IF OLD.paid_at IS NOT NULL AND (NEW.payment_spendable,NEW.payment_withdrawable,NEW.payment_choice,NEW.paid_at,NEW.payment_channel,NEW.payment_wechat,NEW.payment_offset_choice)
 IS DISTINCT FROM (OLD.payment_spendable,OLD.payment_withdrawable,OLD.payment_choice,OLD.paid_at,OLD.payment_channel,OLD.payment_wechat,OLD.payment_offset_choice)
 THEN RAISE EXCEPTION 'original order payment is immutable';END IF;
 IF EXISTS(SELECT 1 FROM wechat_payments p WHERE p.order_id=OLD.id AND (NEW.payment_channel<>'WECHAT' OR NEW.payment_wechat<>p.amount OR NEW.payment_offset_choice IS DISTINCT FROM CASE WHEN p.consumption_offset>0 THEN 'CONSUMPTION' WHEN p.income_offset>0 THEN 'WITHDRAWABLE' ELSE NULL END))
 THEN RAISE EXCEPTION 'reserved payment source is immutable';END IF;RETURN NEW;END; $$;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_choice_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_choice_check CHECK(
 (paid_at IS NULL AND payment_choice IS NULL) OR (paid_at IS NOT NULL AND payment_choice IS NOT NULL AND (
 (payment_choice='CONSUMPTION' AND payment_spendable=price AND payment_withdrawable=0 AND payment_wechat=0 AND payment_channel='POINTS') OR
 (payment_choice='WITHDRAWABLE' AND payment_spendable=0 AND payment_withdrawable=price AND payment_wechat=0 AND payment_channel='POINTS') OR
 (payment_choice='WECHAT' AND payment_spendable+payment_withdrawable=price AND payment_wechat>0 AND payment_wechat<=payment_spendable AND payment_channel='WECHAT') OR payment_choice='LEGACY_MIXED')));
CREATE OR REPLACE FUNCTION guard_wechat_holds() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid; p wechat_payments%ROWTYPE; o orders%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='wallets' OR TG_TABLE_NAME='wechat_income_holds' OR TG_TABLE_NAME='income_lots' THEN uid=NEW.user_id;
 ELSE SELECT * INTO p FROM wechat_payments WHERE order_id=NEW.order_id;SELECT * INTO o FROM orders WHERE id=p.order_id;uid=o.buyer_id;
  IF p.amount+p.consumption_offset+p.income_offset<>o.price OR (p.consumption_offset>0 AND p.income_offset>0) OR p.payer_openid IS DISTINCT FROM (SELECT openid FROM users WHERE id=uid)
  THEN RAISE EXCEPTION 'wechat deduction source mismatch';END IF;
  IF (SELECT coalesce(sum(amount),0) FROM wechat_income_holds WHERE order_id=p.order_id)<>p.income_offset THEN RAISE EXCEPTION 'wechat income hold allocation mismatch';END IF;
 END IF;
 IF TG_TABLE_NAME='wechat_income_holds' THEN
  IF (SELECT coalesce(sum(amount),0) FROM wechat_income_holds WHERE order_id=NEW.order_id)<>(SELECT income_offset FROM wechat_payments WHERE order_id=NEW.order_id)
  THEN RAISE EXCEPTION 'wechat income hold allocation mismatch';END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM wallets w WHERE w.user_id=uid AND
  (w.spendable<(SELECT coalesce(sum(consumption_offset),0) FROM active_wechat_offsets WHERE user_id=uid)
   OR w.withdrawable<(SELECT coalesce(sum(income_offset),0) FROM active_wechat_offsets WHERE user_id=uid)))
 OR EXISTS(SELECT 1 FROM income_lots l JOIN active_wechat_income_holds h ON h.lot_id=l.id WHERE h.user_id=uid GROUP BY l.id,l.remaining HAVING sum(h.amount)>l.remaining)
 OR EXISTS(SELECT 1 FROM wechat_income_holds h JOIN income_lots l ON l.id=h.lot_id JOIN orders ord ON ord.id=h.order_id WHERE h.user_id=uid AND (h.user_id<>l.user_id OR h.user_id<>ord.buyer_id))
 THEN RAISE EXCEPTION 'reserved points cannot be spent twice';END IF;RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS wechat_attempt_hold_guard ON wechat_payments;
CREATE CONSTRAINT TRIGGER wechat_attempt_hold_guard AFTER INSERT OR UPDATE ON wechat_payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_holds();
DROP TRIGGER IF EXISTS wechat_wallet_hold_guard ON wallets;
CREATE CONSTRAINT TRIGGER wechat_wallet_hold_guard AFTER UPDATE ON wallets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_holds();
DROP TRIGGER IF EXISTS wechat_lot_hold_guard ON wechat_income_holds;
CREATE CONSTRAINT TRIGGER wechat_lot_hold_guard AFTER INSERT ON wechat_income_holds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_holds();
DROP TRIGGER IF EXISTS wechat_income_balance_guard ON income_lots;
CREATE CONSTRAINT TRIGGER wechat_income_balance_guard AFTER UPDATE ON income_lots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_holds();
CREATE OR REPLACE FUNCTION guard_wechat_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE;p wechat_payments%ROWTYPE;r wechat_refunds%ROWTYPE;
BEGIN
 SELECT * INTO o FROM orders WHERE id=NEW.order_id;SELECT * INTO p FROM wechat_payments WHERE order_id=NEW.order_id;
 IF NEW.amount<>p.amount OR p.amount+p.consumption_offset+p.income_offset<>o.price OR o.payment_wechat<>p.amount OR o.payment_spendable<>p.amount+p.consumption_offset OR o.payment_withdrawable<>p.income_offset OR o.payment_channel<>'WECHAT' OR o.payment_choice IS DISTINCT FROM 'WECHAT' OR o.paid_at IS NULL
 THEN RAISE EXCEPTION 'wechat receipt does not match paid order';END IF;
 IF TG_TABLE_NAME='wechat_refund_receipts' THEN
  SELECT * INTO r FROM wechat_refunds WHERE order_id=NEW.order_id;
  IF o.status<>'REFUNDED' OR r.amount<>NEW.amount OR NOT EXISTS(SELECT 1 FROM wechat_payment_receipts WHERE order_id=o.id)
  THEN RAISE EXCEPTION 'wechat refund does not match original paid order';END IF;
 END IF;
 IF EXISTS(WITH expected AS (SELECT * FROM expected_ledger_entries WHERE reference=NEW.order_id),actual AS (SELECT * FROM ledger WHERE reference=NEW.order_id)
 SELECT 1 FROM expected e FULL JOIN actual l ON e.user_id=l.user_id AND e.kind=l.kind AND e.reference=l.reference WHERE l.id IS NULL OR e.user_id IS NULL OR (e.spendable_delta,e.sale_frozen_delta,e.withdrawal_frozen_delta,e.withdrawable_delta) IS DISTINCT FROM (l.spendable_delta,l.sale_frozen_delta,l.withdrawal_frozen_delta,l.withdrawable_delta))
 THEN RAISE EXCEPTION 'wechat receipt missing complete clearing ledger';END IF;RETURN NULL;
END; $$;
CREATE INDEX IF NOT EXISTS goods_public_available ON goods(created_at DESC,id) WHERE status='on-sale' AND stock>0;
COMMIT;
