BEGIN;
DROP TRIGGER IF EXISTS orders_state_guard ON orders;
DROP TRIGGER IF EXISTS orders_state_log ON orders;
DROP TRIGGER IF EXISTS orders_payment_immutable ON orders;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_sources_check;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_from_status text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_channel text NOT NULL DEFAULT 'POINTS';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_choice text;
ALTER TABLE order_events ADD COLUMN IF NOT EXISTS from_state text;
ALTER TABLE order_events ADD COLUMN IF NOT EXISTS to_state text;
UPDATE orders SET status=CASE status WHEN 'awaiting-payment' THEN 'PENDING_PAYMENT' WHEN 'pending' THEN 'WAITING_DELIVERY'
 WHEN 'shipped' THEN 'DELIVERED' WHEN 'completed' THEN 'COMPLETED' WHEN 'cancelled' THEN 'CANCELLED' WHEN 'refunded' THEN 'REFUNDED' ELSE status END
 WHERE status IN ('awaiting-payment','pending','shipped','completed','cancelled','refunded');
UPDATE orders SET dispute_from_status=status,status='DISPUTED' WHERE dispute_status='open' AND status IN ('WAITING_DELIVERY','DELIVERED');
UPDATE orders SET payment_choice=CASE WHEN payment_spendable>0 AND payment_withdrawable>0 THEN 'LEGACY_MIXED'
 WHEN payment_spendable>0 THEN 'CONSUMPTION' ELSE 'WITHDRAWABLE' END WHERE paid_at IS NOT NULL AND payment_choice IS NULL;
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'PENDING_PAYMENT';
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','COMPLETED','DISPUTED','CANCELLED','REFUNDING','REFUNDED'));
ALTER TABLE orders ADD CONSTRAINT orders_payment_sources_check CHECK(
 (status IN ('PENDING_PAYMENT','CANCELLED') AND paid_at IS NULL AND payment_spendable=0 AND payment_withdrawable=0)
 OR (status IN ('WAITING_DELIVERY','DELIVERED','COMPLETED','DISPUTED','REFUNDING','REFUNDED') AND paid_at IS NOT NULL AND payment_spendable+payment_withdrawable=price));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_choice_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_choice_check CHECK(
 (paid_at IS NULL AND payment_choice IS NULL) OR (paid_at IS NOT NULL AND payment_choice IS NOT NULL AND
 ((payment_choice='CONSUMPTION' AND payment_spendable=price AND payment_withdrawable=0)
 OR (payment_choice='WITHDRAWABLE' AND payment_spendable=0 AND payment_withdrawable=price)
 OR (payment_choice='WECHAT' AND payment_spendable+payment_withdrawable=price AND payment_channel='WECHAT') OR payment_choice='LEGACY_MIXED')));
DROP INDEX IF EXISTS orders_active_buyer_good;
CREATE UNIQUE INDEX orders_active_buyer_good ON orders(buyer_id,good_id) WHERE status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING');
DROP INDEX IF EXISTS orders_payment_due;
DROP INDEX IF EXISTS orders_receipt_due;
CREATE INDEX orders_payment_due ON orders(payment_expires_at) WHERE status='PENDING_PAYMENT';
CREATE INDEX orders_receipt_due ON orders(receipt_due_at) WHERE status='DELIVERED';
CREATE TABLE IF NOT EXISTS payment_checks (
 id bigserial PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),channel text NOT NULL,result text NOT NULL,
 note text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS payment_checks_order ON payment_checks(order_id,id);
CREATE TABLE IF NOT EXISTS delivery_evidence (
 id uuid PRIMARY KEY,order_id uuid NOT NULL UNIQUE REFERENCES orders(id),seller_id uuid NOT NULL REFERENCES users(id),
 game text NOT NULL,game_server text NOT NULL,recipient text NOT NULL,description text NOT NULL,
 images jsonb NOT NULL CHECK(jsonb_typeof(images)='array' AND jsonb_array_length(images) BETWEEN 1 AND 4),
 evidence_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION guard_order_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor text := current_setting('market.order_actor',true);
 role text := current_setting('market.order_role',true);
 valid boolean := false;
BEGIN
 IF NEW.status=OLD.status THEN RETURN NEW; END IF;
 IF actor IS NULL OR actor='' OR role IS NULL THEN RAISE EXCEPTION 'order state machine context required'; END IF;
 IF role='buyer' AND actor<>OLD.buyer_id::text OR role='seller' AND actor<>OLD.seller_id::text THEN RAISE EXCEPTION 'order participant mismatch'; END IF;
 valid := CASE
 WHEN OLD.status='PENDING_PAYMENT' AND NEW.status='WAITING_DELIVERY' THEN role='buyer'
 WHEN OLD.status='PENDING_PAYMENT' AND NEW.status='CANCELLED' THEN role IN ('buyer','system')
 WHEN OLD.status='WAITING_DELIVERY' AND NEW.status='DELIVERED' THEN role='seller'
 WHEN OLD.status IN ('WAITING_DELIVERY','DELIVERED') AND NEW.status='DISPUTED' THEN role='buyer'
 WHEN OLD.status='DELIVERED' AND NEW.status='COMPLETED' THEN role IN ('buyer','system')
 WHEN OLD.status='DISPUTED' AND NEW.status='COMPLETED' THEN role='admin' AND OLD.dispute_from_status='DELIVERED'
 WHEN OLD.status='DISPUTED' AND NEW.status='REFUNDING' THEN role='admin'
 WHEN OLD.status='REFUNDING' AND NEW.status='REFUNDED' THEN role IN ('system','admin')
 ELSE false END;
 IF NOT coalesce(valid,false) THEN RAISE EXCEPTION 'illegal order transition'; END IF;
 IF NEW.status='CANCELLED' AND NOT EXISTS(SELECT 1 FROM payment_checks WHERE order_id=OLD.id AND result='CLOSED' AND created_at>=transaction_timestamp()) THEN RAISE EXCEPTION 'verified payment closure required'; END IF;
 IF NEW.status='WAITING_DELIVERY' AND NOT EXISTS(SELECT 1 FROM ledger WHERE user_id=OLD.buyer_id AND reference=OLD.id AND kind='purchase' AND spendable_delta=-NEW.payment_spendable AND withdrawable_delta=-NEW.payment_withdrawable) THEN RAISE EXCEPTION 'purchase ledger required'; END IF;
 IF NEW.status='DELIVERED' AND NOT EXISTS(SELECT 1 FROM delivery_evidence WHERE order_id=OLD.id AND seller_id=OLD.seller_id) THEN RAISE EXCEPTION 'delivery evidence required'; END IF;
 IF NEW.status='COMPLETED' THEN
  IF role='system' AND (OLD.dispute_status='open' OR OLD.receipt_due_at IS NULL OR OLD.receipt_due_at>clock_timestamp() OR NOT EXISTS(SELECT 1 FROM delivery_evidence WHERE order_id=OLD.id)) THEN RAISE EXCEPTION 'automatic settlement blocked'; END IF;
  IF NOT EXISTS(SELECT 1 FROM ledger WHERE user_id=OLD.seller_id AND reference=OLD.id AND kind='sale-completed' AND sale_frozen_delta=-OLD.price AND withdrawable_delta=OLD.price) THEN RAISE EXCEPTION 'settlement ledger required'; END IF;
 END IF;
 IF NEW.status='REFUNDED' AND (NOT EXISTS(SELECT 1 FROM ledger WHERE user_id=OLD.buyer_id AND reference=OLD.id AND kind='purchase-refunded' AND spendable_delta=OLD.payment_spendable AND withdrawable_delta=OLD.payment_withdrawable)
  OR NOT EXISTS(SELECT 1 FROM ledger WHERE user_id=OLD.seller_id AND reference=OLD.id AND kind='sale-refunded' AND sale_frozen_delta=-OLD.price)) THEN RAISE EXCEPTION 'refund ledger required'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER orders_state_guard BEFORE UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION guard_order_state();
CREATE OR REPLACE FUNCTION log_order_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>OLD.status THEN
  INSERT INTO order_events(order_id,actor,action,note,from_state,to_state) VALUES(OLD.id,current_setting('market.order_actor'),current_setting('market.order_action'),coalesce(current_setting('market.order_note',true),''),OLD.status,NEW.status);
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER orders_state_log AFTER UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION log_order_state();
CREATE OR REPLACE FUNCTION guard_order_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.buyer_id<>OLD.buyer_id OR NEW.seller_id<>OLD.seller_id OR NEW.good_id<>OLD.good_id OR NEW.price<>OLD.price OR NEW.category<>OLD.category OR NEW.policy<>OLD.policy THEN RAISE EXCEPTION 'order terms are immutable'; END IF;
 IF OLD.paid_at IS NOT NULL AND (NEW.payment_spendable IS DISTINCT FROM OLD.payment_spendable OR NEW.payment_withdrawable IS DISTINCT FROM OLD.payment_withdrawable OR NEW.payment_choice IS DISTINCT FROM OLD.payment_choice OR NEW.paid_at IS DISTINCT FROM OLD.paid_at OR NEW.payment_channel IS DISTINCT FROM OLD.payment_channel) THEN RAISE EXCEPTION 'original order payment is immutable'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER orders_payment_immutable BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_order_payment();
CREATE OR REPLACE FUNCTION forbid_trade_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'trade audit and evidence are append-only'; END; $$;
DROP TRIGGER IF EXISTS order_events_immutable ON order_events;
CREATE TRIGGER order_events_immutable BEFORE UPDATE OR DELETE ON order_events FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
DROP TRIGGER IF EXISTS delivery_evidence_immutable ON delivery_evidence;
CREATE TRIGGER delivery_evidence_immutable BEFORE UPDATE OR DELETE ON delivery_evidence FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
DROP TRIGGER IF EXISTS payment_checks_immutable ON payment_checks;
CREATE TRIGGER payment_checks_immutable BEFORE UPDATE OR DELETE ON payment_checks FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
GRANT SELECT,INSERT ON delivery_evidence,payment_checks TO shop_runtime;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO shop_runtime;
COMMIT;
