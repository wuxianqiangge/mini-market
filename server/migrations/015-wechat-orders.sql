BEGIN;
CREATE TABLE IF NOT EXISTS wechat_payments (
 order_id uuid PRIMARY KEY REFERENCES orders(id),
 out_trade_no text NOT NULL UNIQUE CHECK(length(out_trade_no)<=32),
 appid text NOT NULL,mchid text NOT NULL,payer_openid text NOT NULL,
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 100000000),
 prepay_id text,created_at timestamptz NOT NULL DEFAULT now(),next_check_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS wechat_payment_receipts (
 order_id uuid PRIMARY KEY REFERENCES wechat_payments(order_id),transaction_id text NOT NULL UNIQUE,
 amount bigint NOT NULL CHECK(amount>0),success_at timestamptz NOT NULL,proof_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS wechat_refunds (
 order_id uuid PRIMARY KEY REFERENCES wechat_payments(order_id),out_refund_no text NOT NULL UNIQUE,
 amount bigint NOT NULL CHECK(amount>0),created_at timestamptz NOT NULL DEFAULT now(),next_check_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS wechat_refund_receipts (
 order_id uuid PRIMARY KEY REFERENCES wechat_refunds(order_id),refund_id text NOT NULL UNIQUE,
 amount bigint NOT NULL CHECK(amount>0),success_at timestamptz NOT NULL,proof_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION guard_wechat_attempt_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.order_id,NEW.out_trade_no,NEW.appid,NEW.mchid,NEW.payer_openid,NEW.amount,NEW.created_at)
 IS DISTINCT FROM (OLD.order_id,OLD.out_trade_no,OLD.appid,OLD.mchid,OLD.payer_openid,OLD.amount,OLD.created_at)
 THEN RAISE EXCEPTION 'wechat payment terms are immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS wechat_payment_terms ON wechat_payments;
CREATE TRIGGER wechat_payment_terms BEFORE UPDATE ON wechat_payments FOR EACH ROW EXECUTE FUNCTION guard_wechat_attempt_terms();
DROP TRIGGER IF EXISTS wechat_payment_receipts_immutable ON wechat_payment_receipts;
CREATE TRIGGER wechat_payment_receipts_immutable BEFORE UPDATE OR DELETE ON wechat_payment_receipts FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
DROP TRIGGER IF EXISTS wechat_refund_receipts_immutable ON wechat_refund_receipts;
CREATE TRIGGER wechat_refund_receipts_immutable BEFORE UPDATE OR DELETE ON wechat_refund_receipts FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
DROP TRIGGER IF EXISTS wechat_refunds_immutable ON wechat_refunds;
CREATE TRIGGER wechat_refunds_immutable BEFORE UPDATE OR DELETE ON wechat_refunds FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
GRANT SELECT,INSERT,UPDATE ON wechat_payments TO shop_runtime;
GRANT SELECT,INSERT ON wechat_payment_receipts,wechat_refund_receipts,wechat_refunds TO shop_runtime;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_choice_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_choice_check CHECK(
 (paid_at IS NULL AND payment_choice IS NULL) OR
 (paid_at IS NOT NULL AND payment_choice IS NOT NULL AND ((payment_choice='CONSUMPTION' AND payment_spendable=price AND payment_withdrawable=0 AND payment_channel='POINTS')
 OR (payment_choice='WITHDRAWABLE' AND payment_spendable=0 AND payment_withdrawable=price AND payment_channel='POINTS')
 OR (payment_choice='WECHAT' AND payment_spendable+payment_withdrawable=price AND payment_channel='WECHAT') OR payment_choice='LEGACY_MIXED')));
DO $$ BEGIN
 IF to_regclass('public.expected_points_ledger_entries') IS NULL THEN ALTER VIEW expected_ledger_entries RENAME TO expected_points_ledger_entries;END IF;
END $$;
CREATE OR REPLACE VIEW expected_ledger_entries AS
 SELECT * FROM expected_points_ledger_entries
 UNION ALL SELECT o.buyer_id,'wechat-order-funded',o.id,r.amount,0,0,0 FROM orders o JOIN wechat_payment_receipts r ON r.order_id=o.id
 UNION ALL SELECT o.buyer_id,'wechat-order-refunded',o.id,-r.amount,0,0,0 FROM orders o JOIN wechat_refund_receipts r ON r.order_id=o.id;
GRANT SELECT ON expected_ledger_entries TO shop_runtime;
-- A receipt must commit with its matching order and complete clearing ledger.
CREATE OR REPLACE FUNCTION guard_wechat_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE; p wechat_payments%ROWTYPE; r wechat_refunds%ROWTYPE;
BEGIN
 SELECT * INTO o FROM orders WHERE id=NEW.order_id;
 SELECT * INTO p FROM wechat_payments WHERE order_id=NEW.order_id;
 IF NEW.amount<>p.amount OR p.amount<>o.price OR o.payment_channel<>'WECHAT' OR o.payment_choice IS DISTINCT FROM 'WECHAT' OR o.paid_at IS NULL
 THEN RAISE EXCEPTION 'wechat receipt does not match paid order'; END IF;
 IF TG_TABLE_NAME='wechat_refund_receipts' THEN
  SELECT * INTO r FROM wechat_refunds WHERE order_id=NEW.order_id;
  IF o.status<>'REFUNDED' OR r.amount<>NEW.amount OR NOT EXISTS(SELECT 1 FROM wechat_payment_receipts WHERE order_id=o.id)
  THEN RAISE EXCEPTION 'wechat refund does not match original paid order'; END IF;
 END IF;
 IF EXISTS(WITH expected AS (SELECT * FROM expected_ledger_entries WHERE reference=NEW.order_id),actual AS (SELECT * FROM ledger WHERE reference=NEW.order_id)
 SELECT 1 FROM expected e FULL JOIN actual l ON e.user_id=l.user_id AND e.kind=l.kind AND e.reference=l.reference
 WHERE l.id IS NULL OR e.user_id IS NULL OR (e.spendable_delta,e.sale_frozen_delta,e.withdrawal_frozen_delta,e.withdrawable_delta) IS DISTINCT FROM (l.spendable_delta,l.sale_frozen_delta,l.withdrawal_frozen_delta,l.withdrawable_delta))
 THEN RAISE EXCEPTION 'wechat receipt missing complete clearing ledger'; END IF;
 RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS wechat_receipt_guard ON wechat_payment_receipts;
CREATE CONSTRAINT TRIGGER wechat_receipt_guard AFTER INSERT ON wechat_payment_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_receipt();
DROP TRIGGER IF EXISTS wechat_refund_receipt_guard ON wechat_refund_receipts;
CREATE CONSTRAINT TRIGGER wechat_refund_receipt_guard AFTER INSERT ON wechat_refund_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wechat_receipt();
COMMIT;
