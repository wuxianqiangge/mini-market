BEGIN;
-- Existing messages may exceed the new 500-character composer limit. Preserve
-- them; API validation restricts new writes without rewriting historical text.
CREATE INDEX IF NOT EXISTS messages_received_pair_cursor ON messages(recipient_id,sender_id,id DESC);
CREATE INDEX IF NOT EXISTS messages_sent_pair_cursor ON messages(sender_id,recipient_id,id DESC);
CREATE INDEX IF NOT EXISTS messages_unread_recipient ON messages(recipient_id,sender_id,id) WHERE read_at IS NULL;
COMMIT;
