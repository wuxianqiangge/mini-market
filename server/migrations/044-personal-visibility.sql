BEGIN;
ALTER TABLE goods ADD COLUMN IF NOT EXISTS owner_hidden_at timestamptz;
CREATE OR REPLACE FUNCTION keep_hidden_goods_off_shelf() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.owner_hidden_at IS NOT NULL THEN NEW.status:='off-shelf'; END IF; RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS goods_hidden_status ON goods;
CREATE TRIGGER goods_hidden_status BEFORE INSERT OR UPDATE ON goods FOR EACH ROW EXECUTE FUNCTION keep_hidden_goods_off_shelf();
CREATE TABLE IF NOT EXISTS conversation_preferences (
 user_id uuid NOT NULL REFERENCES users(id),peer_id uuid NOT NULL REFERENCES users(id),
 hidden_before bigint NOT NULL DEFAULT 0,pinned boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,peer_id),CHECK(user_id<>peer_id)
);
GRANT SELECT,INSERT,UPDATE,DELETE ON conversation_preferences TO shop_runtime;
COMMIT;
