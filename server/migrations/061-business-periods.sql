CREATE INDEX CONCURRENTLY IF NOT EXISTS wechat_payment_success_period ON wechat_payment_receipts(success_at) INCLUDE(amount);
CREATE INDEX CONCURRENTLY IF NOT EXISTS wechat_refund_success_period ON wechat_refund_receipts(success_at) INCLUDE(amount);
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_paid_period ON orders(paid_at) INCLUDE(id,payment_spendable,payment_withdrawable) WHERE paid_at IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_refunded_period ON orders(refunded_at) INCLUDE(id,payment_spendable,payment_withdrawable) WHERE status='REFUNDED';
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_completed_period ON orders(completed_at,id) WHERE status='COMPLETED';
