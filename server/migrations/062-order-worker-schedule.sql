BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
-- Disposable scheduling metadata only. Channel numbers, receipts and failure
-- evidence remain in their existing immutable/financial tables.
CREATE TABLE IF NOT EXISTS order_worker_schedule(
 order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
 next_check_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS order_worker_schedule_due ON order_worker_schedule(next_check_at,order_id);
GRANT SELECT,INSERT,UPDATE,DELETE ON order_worker_schedule TO shop_runtime;
CREATE OR REPLACE FUNCTION schedule_order_worker() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE next_at timestamptz;
BEGIN
 IF TG_OP='UPDATE' AND
  (NEW.status,NEW.payment_channel,NEW.payment_expires_at,NEW.refund_stage,NEW.refund_response_due_at,NEW.receipt_due_at,NEW.risk_hold)
  IS NOT DISTINCT FROM
  (OLD.status,OLD.payment_channel,OLD.payment_expires_at,OLD.refund_stage,OLD.refund_response_due_at,OLD.receipt_due_at,OLD.risk_hold)
 THEN RETURN NEW; END IF;
 next_at=CASE
  WHEN NEW.status='PENDING_PAYMENT' THEN CASE WHEN NEW.payment_channel='WECHAT' THEN clock_timestamp() ELSE NEW.payment_expires_at END
  WHEN NEW.status='REFUNDING' THEN clock_timestamp()
  WHEN NEW.status='DISPUTED' AND NEW.refund_stage='pending_seller' THEN NEW.refund_response_due_at
  WHEN NEW.status='DELIVERED' AND NOT NEW.risk_hold THEN NEW.receipt_due_at
 END;
 IF next_at IS NULL THEN DELETE FROM order_worker_schedule WHERE order_id=NEW.id;
 ELSE INSERT INTO order_worker_schedule(order_id,next_check_at) VALUES(NEW.id,next_at)
  ON CONFLICT(order_id) DO UPDATE SET next_check_at=EXCLUDED.next_check_at;
 END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS orders_worker_schedule ON orders;
CREATE TRIGGER orders_worker_schedule AFTER INSERT OR UPDATE OF status,payment_channel,payment_expires_at,refund_stage,refund_response_due_at,receipt_due_at,risk_hold ON orders FOR EACH ROW EXECUTE FUNCTION schedule_order_worker();
-- One initial backfill; rerunning the migration preserves established rotation.
INSERT INTO order_worker_schedule(order_id,next_check_at)
SELECT id,next_at FROM(SELECT id,CASE
 WHEN status='PENDING_PAYMENT' THEN CASE WHEN payment_channel='WECHAT' THEN clock_timestamp() ELSE payment_expires_at END
 WHEN status='REFUNDING' THEN clock_timestamp()
 WHEN status='DISPUTED' AND refund_stage='pending_seller' THEN refund_response_due_at
 WHEN status='DELIVERED' AND NOT risk_hold THEN receipt_due_at END next_at
 FROM orders WHERE status IN ('PENDING_PAYMENT','REFUNDING','DISPUTED','DELIVERED')) q
WHERE next_at IS NOT NULL ON CONFLICT(order_id) DO NOTHING;
COMMIT;
