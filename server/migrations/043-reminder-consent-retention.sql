-- Existing pending/terminal reminder indexes are reused; only consent age lacked one.
CREATE INDEX CONCURRENTLY IF NOT EXISTS buyer_consents_retention ON buyer_notification_consents(accepted_at,user_id,order_id,kind);
