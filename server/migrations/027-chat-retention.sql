BEGIN;
CREATE INDEX IF NOT EXISTS messages_retention_age ON messages(created_at,id);
CREATE INDEX IF NOT EXISTS orders_chat_retention_pair ON orders(buyer_id,seller_id);
CREATE INDEX IF NOT EXISTS message_replay_id ON request_keys((result->>'id')) WHERE kind='message';
COMMIT;
