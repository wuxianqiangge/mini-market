ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;
CREATE INDEX IF NOT EXISTS notifications_user_cursor ON notifications(user_id,id DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(user_id,id) WHERE read_at IS NULL;
GRANT UPDATE(read_at) ON notifications TO shop_runtime;
CREATE INDEX IF NOT EXISTS orders_seller_waiting_delivery ON orders(seller_id) WHERE status='WAITING_DELIVERY';
CREATE INDEX IF NOT EXISTS orders_buyer_awaiting_receipt ON orders(buyer_id) WHERE status='DELIVERED';
