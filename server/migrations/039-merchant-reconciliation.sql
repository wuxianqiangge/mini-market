BEGIN;
CREATE TABLE IF NOT EXISTS merchant_reconcile_state (
 kind text PRIMARY KEY CHECK(kind IN ('orders','withdrawals','reviews')),cursor_id uuid,
 next_cycle_at timestamptz NOT NULL DEFAULT now(),checked_at timestamptz,
 checked_count bigint NOT NULL DEFAULT 0,repaired_count bigint NOT NULL DEFAULT 0
);
INSERT INTO merchant_reconcile_state(kind) VALUES('orders'),('withdrawals'),('reviews') ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS business_projection_buyer ON business_order_projection(buyer_id);
CREATE INDEX IF NOT EXISTS business_projection_seller ON business_order_projection(seller_id);
GRANT SELECT,INSERT,UPDATE ON merchant_reconcile_state TO shop_runtime;
COMMIT;
