BEGIN;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('awaiting-payment','pending','shipped','completed','cancelled','refunded'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '怪物';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_spendable bigint NOT NULL DEFAULT 0 CHECK(payment_spendable>=0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_withdrawable bigint NOT NULL DEFAULT 0 CHECK(payment_withdrawable>=0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_expires_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_due_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_eligible_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_due_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS policy jsonb NOT NULL DEFAULT '{"shipping_hours":12,"refund_hours":12,"receipt_days":7}';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_status text NOT NULL DEFAULT 'none' CHECK(dispute_status IN ('none','open','resolved'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_kind text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_reason text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispute_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
UPDATE orders o SET category=g.category FROM goods g WHERE g.id=o.good_id AND o.paid_at IS NULL;
-- Existing orders were paid exclusively from consumption points. Never rewrite old ledger entries.
UPDATE orders SET payment_spendable=price,paid_at=created_at,
  ship_due_at=created_at+interval '12 hours',refund_eligible_at=created_at+interval '12 hours',
  receipt_due_at=CASE WHEN shipped_at IS NOT NULL THEN shipped_at+interval '7 days' ELSE NULL END
  WHERE paid_at IS NULL AND status IN ('pending','shipped','completed');
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_sources_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_sources_check CHECK(
  (status IN ('awaiting-payment','cancelled') AND paid_at IS NULL AND payment_spendable=0 AND payment_withdrawable=0)
  OR (status IN ('pending','shipped','completed','refunded') AND paid_at IS NOT NULL AND payment_spendable+payment_withdrawable=price)
);
DROP INDEX IF EXISTS orders_active_buyer_good;
CREATE UNIQUE INDEX orders_active_buyer_good ON orders(buyer_id,good_id) WHERE status IN ('awaiting-payment','pending','shipped');
CREATE INDEX IF NOT EXISTS orders_payment_due ON orders(payment_expires_at) WHERE status='awaiting-payment';
CREATE INDEX IF NOT EXISTS orders_receipt_due ON orders(receipt_due_at) WHERE status='shipped' AND dispute_status<>'open';
CREATE TABLE IF NOT EXISTS market_rules (
 id integer PRIMARY KEY CHECK(id=1),payment_minutes integer NOT NULL CHECK(payment_minutes BETWEEN 1 AND 60),
 shipping_hours integer NOT NULL CHECK(shipping_hours BETWEEN 1 AND 168),refund_hours integer NOT NULL CHECK(refund_hours BETWEEN 1 AND 336),
 receipt_days integer NOT NULL CHECK(receipt_days BETWEEN 1 AND 30),lock_scope text NOT NULL CHECK(lock_scope IN ('inventory','listing')),
 CHECK(refund_hours>=shipping_hours)
);
INSERT INTO market_rules VALUES(1,15,12,12,7,'inventory') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS order_events (
 id bigserial PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),actor text NOT NULL,action text NOT NULL,note text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id,id);
CREATE TABLE IF NOT EXISTS rule_audit (id bigserial PRIMARY KEY,actor text NOT NULL,settings jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS notifications (
 id bigserial PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),order_id uuid NOT NULL REFERENCES orders(id),kind text NOT NULL,
 content text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,order_id,kind)
);
GRANT SELECT,INSERT ON order_events,rule_audit,notifications TO shop_runtime;
GRANT SELECT,UPDATE ON market_rules TO shop_runtime;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO shop_runtime;
COMMIT;
