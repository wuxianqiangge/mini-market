BEGIN;
CREATE TABLE IF NOT EXISTS commission_settings (
 id integer PRIMARY KEY CHECK(id=1),max_active integer NOT NULL DEFAULT 5 CHECK(max_active BETWEEN 0 AND 1000),
 max_hours integer NOT NULL DEFAULT 168 CHECK(max_hours BETWEEN 1 AND 8760),revision bigint NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commission_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS commissions (
 id uuid PRIMARY KEY,owner_id uuid NOT NULL REFERENCES users(id),
 type text NOT NULL CHECK(type IN ('monster','companion','other')),title text NOT NULL CHECK(length(title) BETWEEN 1 AND 40),
 description text NOT NULL CHECK(length(description) BETWEEN 1 AND 800),details jsonb NOT NULL DEFAULT '{}',
 quantity integer NOT NULL DEFAULT 1 CHECK(quantity BETWEEN 1 AND 99),budget bigint CHECK(budget BETWEEN 0 AND 100000000),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','completed','cancelled','expired')),
 claim_user_id uuid REFERENCES users(id),moderation text NOT NULL DEFAULT 'pending' CHECK(moderation IN ('visible','pending','hidden')),
 moderation_reason text NOT NULL DEFAULT '',revision bigint NOT NULL DEFAULT 1,
 expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(claim_user_id IS NULL OR claim_user_id<>owner_id)
);
CREATE INDEX IF NOT EXISTS commissions_public_latest ON commissions(type,created_at DESC,id DESC) WHERE moderation='visible' AND status='open';
CREATE INDEX IF NOT EXISTS commissions_public_all ON commissions(created_at DESC,id DESC) WHERE moderation='visible' AND status='open';
CREATE INDEX IF NOT EXISTS commissions_expiring ON commissions(expires_at,id) WHERE moderation='visible' AND status='open';
CREATE INDEX IF NOT EXISTS commissions_owner ON commissions(owner_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS commissions_claimant ON commissions(claim_user_id,created_at DESC,id DESC) WHERE claim_user_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS commission_responses (
 id uuid PRIMARY KEY,commission_id uuid NOT NULL REFERENCES commissions(id),user_id uuid NOT NULL REFERENCES users(id),
 quote bigint CHECK(quote BETWEEN 0 AND 100000000),note text NOT NULL CHECK(length(note) BETWEEN 1 AND 300),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','withdrawn')),revision bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(commission_id,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS commission_one_active_claim ON commission_responses(commission_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS commission_responses_user ON commission_responses(user_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS commission_orders (
 order_id uuid PRIMARY KEY REFERENCES orders(id),commission_id uuid NOT NULL REFERENCES commissions(id),
 response_id uuid NOT NULL REFERENCES commission_responses(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS commission_orders_parent ON commission_orders(commission_id,created_at DESC,order_id);
CREATE TABLE IF NOT EXISTS commission_order_totals (
 commission_id uuid PRIMARY KEY REFERENCES commissions(id),active_count integer NOT NULL DEFAULT 0 CHECK(active_count>=0),
 completed_count integer NOT NULL DEFAULT 0 CHECK(completed_count>=0),total_count integer NOT NULL DEFAULT 0 CHECK(total_count>=0)
);
CREATE TABLE IF NOT EXISTS commission_events (
 id bigserial PRIMARY KEY,commission_id uuid NOT NULL REFERENCES commissions(id),actor text NOT NULL,
 action text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS commission_events_parent ON commission_events(commission_id,id DESC);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'user';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS commission_id uuid REFERENCES commissions(id);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='messages_commission_kind') THEN
  ALTER TABLE messages ADD CONSTRAINT messages_commission_kind CHECK((message_kind='user' AND commission_id IS NULL) OR (message_kind='commission_system' AND commission_id IS NOT NULL));
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS messages_commission ON messages(commission_id,id) WHERE commission_id IS NOT NULL;
CREATE OR REPLACE FUNCTION commission_link_totals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s text;
BEGIN
 SELECT status INTO s FROM public.orders WHERE id=NEW.order_id;
 INSERT INTO public.commission_order_totals(commission_id,active_count,completed_count,total_count)
 VALUES(NEW.commission_id,CASE WHEN s IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING') THEN 1 ELSE 0 END,CASE WHEN s='COMPLETED' THEN 1 ELSE 0 END,1)
 ON CONFLICT(commission_id) DO UPDATE SET active_count=commission_order_totals.active_count+EXCLUDED.active_count,completed_count=commission_order_totals.completed_count+EXCLUDED.completed_count,total_count=commission_order_totals.total_count+1;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION commission_order_state_totals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.status IS DISTINCT FROM OLD.status THEN
  UPDATE public.commission_order_totals t SET
   active_count=t.active_count+(CASE WHEN NEW.status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING') THEN 1 ELSE 0 END)-(CASE WHEN OLD.status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING') THEN 1 ELSE 0 END),
   completed_count=t.completed_count+(CASE WHEN NEW.status='COMPLETED' THEN 1 ELSE 0 END)-(CASE WHEN OLD.status='COMPLETED' THEN 1 ELSE 0 END)
  FROM public.commission_orders l WHERE l.order_id=NEW.id AND l.commission_id=t.commission_id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION commission_link_totals(),commission_order_state_totals() FROM PUBLIC;
DROP TRIGGER IF EXISTS commission_link_totals ON commission_orders;
CREATE TRIGGER commission_link_totals AFTER INSERT ON commission_orders FOR EACH ROW EXECUTE FUNCTION commission_link_totals();
DROP TRIGGER IF EXISTS commission_order_state_totals ON orders;
CREATE TRIGGER commission_order_state_totals AFTER UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION commission_order_state_totals();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='shop_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON commissions,commission_responses,commission_orders,commission_settings TO shop_runtime;
 GRANT SELECT ON commission_order_totals TO shop_runtime;
 GRANT SELECT,INSERT ON commission_events TO shop_runtime;
 GRANT USAGE,SELECT ON SEQUENCE commission_events_id_seq TO shop_runtime;
END IF; END $$;
COMMIT;
