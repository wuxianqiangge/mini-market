-- Separate command so the migration runner can build concurrently outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS order_reviews_admin_page ON order_reviews(created_at DESC,id DESC);
