BEGIN;
CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY, openid text NOT NULL UNIQUE, nickname text,
 avatar text NOT NULL DEFAULT '', rename_count integer NOT NULL DEFAULT 0 CHECK(rename_count BETWEEN 0 AND 1),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS wallets (
 user_id uuid PRIMARY KEY REFERENCES users(id),
 spendable bigint NOT NULL DEFAULT 0 CHECK(spendable >= 0),
 sale_frozen bigint NOT NULL DEFAULT 0 CHECK(sale_frozen >= 0),
 withdrawal_frozen bigint NOT NULL DEFAULT 0 CHECK(withdrawal_frozen >= 0),
 withdrawable bigint NOT NULL DEFAULT 0 CHECK(withdrawable >= 0)
);
CREATE TABLE IF NOT EXISTS images (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), filename text NOT NULL UNIQUE,
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 204800), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS images_user ON images(user_id, created_at);
CREATE TABLE IF NOT EXISTS goods (
 id uuid PRIMARY KEY, seller_id uuid NOT NULL REFERENCES users(id), name text NOT NULL,
 category text NOT NULL CHECK(category IN ('怪物','其他')), price bigint NOT NULL CHECK(price BETWEEN 1 AND 100000000),
 stock integer NOT NULL CHECK(stock BETWEEN 0 AND 99), description text NOT NULL DEFAULT '',
 images jsonb NOT NULL, status text NOT NULL DEFAULT 'on-sale' CHECK(status IN ('on-sale','off-shelf')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS goods_public ON goods(status, created_at DESC);
CREATE INDEX IF NOT EXISTS goods_seller ON goods(seller_id, created_at DESC);
ALTER TABLE goods ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION advance_goods_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.revision := OLD.revision + 1; RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS goods_revision ON goods;
CREATE TRIGGER goods_revision BEFORE UPDATE ON goods FOR EACH ROW EXECUTE FUNCTION advance_goods_revision();
CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY, good_id uuid NOT NULL REFERENCES goods(id), buyer_id uuid NOT NULL REFERENCES users(id),
 seller_id uuid NOT NULL REFERENCES users(id), price bigint NOT NULL CHECK(price > 0), snapshot jsonb NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','shipped','completed')),
 tracking text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), shipped_at timestamptz, completed_at timestamptz,
 CHECK(buyer_id <> seller_id)
);
CREATE INDEX IF NOT EXISTS orders_buyer ON orders(buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_seller ON orders(seller_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS orders_active_buyer_good ON orders(buyer_id,good_id) WHERE status <> 'completed';
CREATE TABLE IF NOT EXISTS order_hidden (
 order_id uuid NOT NULL REFERENCES orders(id), user_id uuid NOT NULL REFERENCES users(id), PRIMARY KEY(order_id,user_id)
);
CREATE TABLE IF NOT EXISTS withdrawals (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), amount bigint NOT NULL CHECK(amount >= 1000),
 fee bigint NOT NULL CHECK(fee >= 0), net bigint NOT NULL CHECK(net > 0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','paid','rejected')),
 payout_reference text UNIQUE, note text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), settled_at timestamptz,
 CHECK(amount = fee + net)
);
CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS withdrawals_queue ON withdrawals(status, created_at, id);
CREATE TABLE IF NOT EXISTS ledger (
 id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), kind text NOT NULL, reference uuid NOT NULL,
 spendable_delta bigint NOT NULL DEFAULT 0, sale_frozen_delta bigint NOT NULL DEFAULT 0,
 withdrawal_frozen_delta bigint NOT NULL DEFAULT 0, withdrawable_delta bigint NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,kind,reference)
);
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ledger is append-only'; END; $$;
DROP TRIGGER IF EXISTS ledger_immutable ON ledger;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON ledger FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
CREATE TABLE IF NOT EXISTS request_keys (
 user_id uuid NOT NULL REFERENCES users(id), kind text NOT NULL, key text NOT NULL,
 payload_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,kind,key)
);
CREATE TABLE IF NOT EXISTS messages (
 id bigserial PRIMARY KEY, sender_id uuid NOT NULL REFERENCES users(id), recipient_id uuid NOT NULL REFERENCES users(id),
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 1000), read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS messages_sender ON messages(sender_id, id DESC);
CREATE INDEX IF NOT EXISTS messages_recipient ON messages(recipient_id, id DESC);
CREATE TABLE IF NOT EXISTS searches (
 user_id uuid NOT NULL REFERENCES users(id), term text NOT NULL, day date NOT NULL DEFAULT CURRENT_DATE,
 PRIMARY KEY(user_id,term,day)
);
CREATE INDEX IF NOT EXISTS searches_day ON searches(day);
CREATE TABLE IF NOT EXISTS admin_audit (
 id bigserial PRIMARY KEY, actor text NOT NULL, withdrawal_id uuid NOT NULL REFERENCES withdrawals(id), action text NOT NULL,
 note text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
