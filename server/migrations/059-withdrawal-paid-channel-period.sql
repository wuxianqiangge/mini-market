CREATE INDEX CONCURRENTLY IF NOT EXISTS withdrawals_paid_channel_period ON withdrawals(payout_channel,settled_at) INCLUDE(amount,net,fee) WHERE status='paid';
