BEGIN;
ALTER TABLE market_rules ADD COLUMN IF NOT EXISTS refund_response_hours integer NOT NULL DEFAULT 24 CHECK(refund_response_hours BETWEEN 1 AND 168);
DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='market_rules'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%refund_hours >= shipping_hours%' LOOP EXECUTE format('ALTER TABLE market_rules DROP CONSTRAINT %I',c.conname); END LOOP; END $$;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_revision integer NOT NULL DEFAULT 0 CHECK(dispute_revision>=0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_stage text NOT NULL DEFAULT 'none';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_response_due_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_seller_decision text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_seller_reason text NOT NULL DEFAULT '';
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_refund_stage_check;
ALTER TABLE orders ADD CONSTRAINT orders_refund_stage_check CHECK(
 refund_stage='none' OR
 (refund_stage='pending_seller' AND status='DISPUTED' AND dispute_status='open' AND dispute_from_status='WAITING_DELIVERY' AND dispute_kind='refund' AND refund_response_due_at IS NOT NULL AND refund_seller_decision='') OR
 (refund_stage='approved' AND status IN ('REFUNDING','REFUNDED')) OR
 (refund_stage='platform_review' AND status IN ('DISPUTED','DELIVERED','COMPLETED')));
CREATE INDEX IF NOT EXISTS orders_refund_response_due ON orders(refund_response_due_at) WHERE status='DISPUTED' AND refund_stage='pending_seller';
CREATE OR REPLACE FUNCTION guard_refund_negotiation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor text:=current_setting('market.order_actor',true); role text:=current_setting('market.order_role',true); action text:=current_setting('market.order_action',true); valid boolean:=false;
BEGIN
 IF NEW.dispute_revision IS DISTINCT FROM OLD.dispute_revision AND NOT coalesce(role='buyer' AND actor=OLD.buyer_id::text AND OLD.status IN ('WAITING_DELIVERY','DELIVERED') AND NEW.status='DISPUTED' AND NEW.dispute_revision=OLD.dispute_revision+1,false) THEN RAISE EXCEPTION 'illegal dispute revision'; END IF;
 IF NEW.status='DISPUTED' AND OLD.status IN ('WAITING_DELIVERY','DELIVERED') AND NEW.dispute_revision<>OLD.dispute_revision+1 THEN RAISE EXCEPTION 'new dispute revision required'; END IF;
 IF ROW(NEW.refund_stage,NEW.refund_response_due_at,NEW.refund_seller_decision,NEW.refund_seller_reason) IS NOT DISTINCT FROM ROW(OLD.refund_stage,OLD.refund_response_due_at,OLD.refund_seller_decision,OLD.refund_seller_reason) THEN RETURN NEW; END IF;
 IF actor IS NULL OR role IS NULL THEN RAISE EXCEPTION 'refund actor required'; END IF;
 IF role='buyer' AND actor<>OLD.buyer_id::text OR role='seller' AND actor<>OLD.seller_id::text THEN RAISE EXCEPTION 'refund participant mismatch'; END IF;
 IF OLD.refund_stage<>'none' AND NEW.refund_response_due_at IS DISTINCT FROM OLD.refund_response_due_at THEN RAISE EXCEPTION 'refund response deadline immutable'; END IF;
 IF OLD.refund_seller_decision<>'' AND ROW(NEW.refund_seller_decision,NEW.refund_seller_reason) IS DISTINCT FROM ROW(OLD.refund_seller_decision,OLD.refund_seller_reason) THEN RAISE EXCEPTION 'seller decision immutable'; END IF;
 valid:=CASE
 WHEN OLD.refund_stage='none' AND NEW.refund_stage='pending_seller' THEN role='buyer' AND OLD.status='WAITING_DELIVERY' AND NEW.status='DISPUTED' AND OLD.refund_eligible_at<=clock_timestamp() AND NEW.dispute_kind='refund' AND NEW.refund_response_due_at=NEW.dispute_at+coalesce((OLD.policy->>'refund_response_hours')::integer,24)*interval '1 hour'
 WHEN OLD.refund_stage='none' AND NEW.refund_stage='platform_review' THEN role='buyer' AND OLD.status IN ('WAITING_DELIVERY','DELIVERED') AND NEW.status='DISPUTED'
 WHEN OLD.refund_stage='pending_seller' AND NEW.refund_stage='approved' THEN role='seller' AND OLD.refund_response_due_at>clock_timestamp() AND NEW.refund_seller_decision='agree' AND NEW.status='REFUNDING'
 WHEN OLD.refund_stage='pending_seller' AND NEW.refund_stage='platform_review' THEN NEW.status='DISPUTED' AND ((role='seller' AND OLD.refund_response_due_at>clock_timestamp() AND NEW.refund_seller_decision='reject' AND length(btrim(NEW.refund_seller_reason))>0) OR (role='system' AND OLD.refund_response_due_at<=clock_timestamp() AND NEW.refund_seller_decision='timeout') OR (role='admin' AND NEW.refund_seller_decision='admin'))
 WHEN OLD.refund_stage IN ('none','platform_review') AND NEW.refund_stage='approved' THEN role='admin' AND OLD.status='DISPUTED' AND NEW.status='REFUNDING'
 ELSE false END;
 IF NOT coalesce(valid,false) THEN RAISE EXCEPTION 'illegal refund negotiation transition'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_refund_guard ON orders;
CREATE TRIGGER orders_refund_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_refund_negotiation();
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
 WHEN OLD.status='DISPUTED' AND NEW.status='REFUNDING' THEN role='admin' OR (role='seller' AND OLD.refund_stage='pending_seller' AND NEW.refund_stage='approved' AND OLD.refund_response_due_at>clock_timestamp())
 WHEN OLD.status='DISPUTED' AND NEW.status='DELIVERED' THEN role='admin' AND NEW.dispute_status='resolved'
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

CREATE OR REPLACE FUNCTION log_order_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status<>OLD.status OR NEW.refund_stage IS DISTINCT FROM OLD.refund_stage THEN
 INSERT INTO order_events(order_id,actor,action,note,from_state,to_state) VALUES(OLD.id,current_setting('market.order_actor'),current_setting('market.order_action'),coalesce(current_setting('market.order_note',true),''),OLD.status,NEW.status);
 END IF; RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_state_log ON orders;
CREATE TRIGGER orders_state_log AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION log_order_state();
COMMIT;
