BEGIN;
CREATE TABLE IF NOT EXISTS admin_corrections (
 id uuid PRIMARY KEY,public_no bigserial UNIQUE,user_id uuid NOT NULL REFERENCES users(id),amount bigint NOT NULL CHECK(amount<>0 AND abs(amount)<=1000000),
 actor text NOT NULL,reason text NOT NULL,evidence text NOT NULL,external_reference text NOT NULL UNIQUE,request_hash text NOT NULL,
 before_income bigint NOT NULL,after_income bigint NOT NULL CHECK(after_income>=0),created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS admin_refunds (
 order_id uuid PRIMARY KEY REFERENCES orders(id),actor text NOT NULL,reason text NOT NULL,prior_status text NOT NULL CHECK(prior_status IN ('WAITING_DELIVERY','DELIVERED','COMPLETED')),
 amount bigint NOT NULL CHECK(amount>0),created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS admin_income_holds (
 lot_id uuid PRIMARY KEY REFERENCES income_lots(id),active boolean NOT NULL,reason text NOT NULL,actor text NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DROP TRIGGER IF EXISTS admin_corrections_immutable ON admin_corrections;
CREATE TRIGGER admin_corrections_immutable BEFORE UPDATE OR DELETE ON admin_corrections FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
DROP TRIGGER IF EXISTS admin_refunds_immutable ON admin_refunds;
CREATE TRIGGER admin_refunds_immutable BEFORE UPDATE OR DELETE ON admin_refunds FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
GRANT SELECT,INSERT ON admin_corrections,admin_refunds TO shop_runtime;
GRANT SELECT,INSERT,UPDATE ON admin_income_holds TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE admin_corrections_public_no_seq TO shop_runtime;
CREATE INDEX IF NOT EXISTS admin_corrections_user ON admin_corrections(user_id,created_at DESC);
CREATE OR REPLACE VIEW expected_points_ledger_entries AS
 SELECT o.buyer_id user_id,'purchase'::text kind,o.id reference,-o.payment_spendable spendable_delta,0::bigint sale_frozen_delta,0::bigint withdrawal_frozen_delta,-o.payment_withdrawable withdrawable_delta FROM orders o WHERE paid_at IS NOT NULL
 UNION ALL SELECT seller_id,'sale-reserved',id,0,price,0,0 FROM orders WHERE paid_at IS NOT NULL
 UNION ALL SELECT seller_id,'sale-completed',id,0,-price,0,price FROM orders WHERE status='COMPLETED' OR completed_at IS NOT NULL
 UNION ALL SELECT seller_id,'sale-refunded',id,0,-price,0,0 FROM orders WHERE status='REFUNDED'
 UNION ALL SELECT buyer_id,'purchase-refunded',id,payment_spendable,0,0,payment_withdrawable FROM orders WHERE status='REFUNDED'
 UNION ALL SELECT user_id,'withdrawal-reserved',id,0,0,amount,-amount FROM withdrawals
 UNION ALL SELECT user_id,'withdrawal-paid',id,0,0,-amount,0 FROM withdrawals WHERE status='paid'
 UNION ALL SELECT user_id,'withdrawal-rejected',id,0,0,-amount,amount FROM withdrawals WHERE status='rejected'
 UNION ALL SELECT user_id,ledger_kind,reference,consumption,0,0,income FROM point_sources;

CREATE OR REPLACE VIEW expected_ledger_entries AS
 SELECT * FROM expected_points_ledger_entries
 UNION ALL SELECT o.buyer_id,'wechat-order-funded',o.id,r.amount,0,0,0 FROM orders o JOIN wechat_payment_receipts r ON r.order_id=o.id
 UNION ALL SELECT o.buyer_id,'wechat-order-refunded',o.id,-r.amount,0,0,0 FROM orders o JOIN wechat_refund_receipts r ON r.order_id=o.id
 UNION ALL SELECT user_id,'admin-correction',id,0,0,0,amount FROM admin_corrections
 UNION ALL SELECT o.seller_id,'sale-settlement-reversed',o.id,0,o.price,0,-o.price FROM orders o JOIN admin_refunds a ON a.order_id=o.id WHERE a.prior_status='COMPLETED';
GRANT SELECT ON expected_points_ledger_entries,expected_ledger_entries TO shop_runtime;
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
 WHEN OLD.status IN ('WAITING_DELIVERY','DELIVERED','COMPLETED') AND NEW.status='DISPUTED' THEN (role='buyer' AND OLD.status<>'COMPLETED') OR (role='admin' AND EXISTS(SELECT 1 FROM admin_refunds a WHERE a.order_id=OLD.id AND a.actor=current_setting('market.order_actor',true) AND a.prior_status=OLD.status))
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
CREATE OR REPLACE FUNCTION guard_refund_negotiation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor text:=current_setting('market.order_actor',true); role text:=current_setting('market.order_role',true); action text:=current_setting('market.order_action',true); valid boolean:=false;
BEGIN
 IF NEW.dispute_revision IS DISTINCT FROM OLD.dispute_revision AND NOT coalesce(((role='buyer' AND actor=OLD.buyer_id::text AND OLD.status IN ('WAITING_DELIVERY','DELIVERED')) OR (role='admin' AND EXISTS(SELECT 1 FROM admin_refunds a WHERE a.order_id=OLD.id AND a.actor=current_setting('market.order_actor',true) AND a.prior_status=OLD.status))) AND NEW.status='DISPUTED' AND NEW.dispute_revision=OLD.dispute_revision+1,false) THEN RAISE EXCEPTION 'illegal dispute revision'; END IF;
 IF NEW.status='DISPUTED' AND OLD.status IN ('WAITING_DELIVERY','DELIVERED','COMPLETED') AND NEW.dispute_revision<>OLD.dispute_revision+1 THEN RAISE EXCEPTION 'new dispute revision required'; END IF;
 IF ROW(NEW.refund_stage,NEW.refund_response_due_at,NEW.refund_seller_decision,NEW.refund_seller_reason) IS NOT DISTINCT FROM ROW(OLD.refund_stage,OLD.refund_response_due_at,OLD.refund_seller_decision,OLD.refund_seller_reason) THEN RETURN NEW; END IF;
 IF actor IS NULL OR role IS NULL THEN RAISE EXCEPTION 'refund actor required'; END IF;
 IF role='buyer' AND actor<>OLD.buyer_id::text OR role='seller' AND actor<>OLD.seller_id::text THEN RAISE EXCEPTION 'refund participant mismatch'; END IF;
 IF OLD.refund_stage<>'none' AND NEW.refund_response_due_at IS DISTINCT FROM OLD.refund_response_due_at THEN RAISE EXCEPTION 'refund response deadline immutable'; END IF;
 IF OLD.refund_seller_decision<>'' AND ROW(NEW.refund_seller_decision,NEW.refund_seller_reason) IS DISTINCT FROM ROW(OLD.refund_seller_decision,OLD.refund_seller_reason) THEN RAISE EXCEPTION 'seller decision immutable'; END IF;
 valid:=CASE
 WHEN OLD.refund_stage='none' AND NEW.refund_stage='pending_seller' THEN role='buyer' AND OLD.status='WAITING_DELIVERY' AND NEW.status='DISPUTED' AND OLD.refund_eligible_at<=clock_timestamp() AND NEW.dispute_kind='refund' AND NEW.refund_response_due_at=NEW.dispute_at+coalesce((OLD.policy->>'refund_response_hours')::integer,24)*interval '1 hour'
 WHEN OLD.refund_stage='none' AND NEW.refund_stage='platform_review' THEN NEW.status='DISPUTED' AND ((role='buyer' AND OLD.status IN ('WAITING_DELIVERY','DELIVERED')) OR (role='admin' AND EXISTS(SELECT 1 FROM admin_refunds a WHERE a.order_id=OLD.id AND a.actor=current_setting('market.order_actor',true) AND a.prior_status=OLD.status)))
 WHEN OLD.refund_stage='pending_seller' AND NEW.refund_stage='approved' THEN role='seller' AND OLD.refund_response_due_at>clock_timestamp() AND NEW.refund_seller_decision='agree' AND NEW.status='REFUNDING'
 WHEN OLD.refund_stage='pending_seller' AND NEW.refund_stage='platform_review' THEN NEW.status='DISPUTED' AND ((role='seller' AND OLD.refund_response_due_at>clock_timestamp() AND NEW.refund_seller_decision='reject' AND length(btrim(NEW.refund_seller_reason))>0) OR (role='system' AND OLD.refund_response_due_at<=clock_timestamp() AND NEW.refund_seller_decision='timeout') OR (role='admin' AND NEW.refund_seller_decision='admin'))
 WHEN OLD.refund_stage IN ('none','platform_review') AND NEW.refund_stage='approved' THEN role='admin' AND OLD.status='DISPUTED' AND NEW.status='REFUNDING'
 ELSE false END;
 IF NOT coalesce(valid,false) THEN RAISE EXCEPTION 'illegal refund negotiation transition'; END IF;
 RETURN NEW;
END $$;
COMMIT;
