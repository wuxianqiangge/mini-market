CREATE INDEX CONCURRENTLY IF NOT EXISTS withdrawals_paid_period ON withdrawals(settled_at) INCLUDE(amount,net,fee) WHERE status='paid';
