-- Run outside a transaction: browsing indexes must not block live review writes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS order_reviews_buyer_page ON order_reviews(buyer_id,created_at DESC,id DESC);
