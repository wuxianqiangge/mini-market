BEGIN;
ALTER TABLE delivery_evidence DROP CONSTRAINT IF EXISTS delivery_evidence_images_check;
ALTER TABLE delivery_evidence ADD CONSTRAINT delivery_evidence_images_check CHECK(jsonb_typeof(images)='array' AND jsonb_array_length(images) BETWEEN 0 AND 4);
ALTER TABLE delivery_evidence ALTER COLUMN images SET DEFAULT '[]';
CREATE TABLE IF NOT EXISTS platform_controls(id integer PRIMARY KEY CHECK(id=1),settings jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO platform_controls VALUES(1,'{"new_user_days":7,"new_trade_max":10000,"trade_max":30000,"new_daily_max":30000,"withdraw_min":1000,"withdraw_max":20000,"withdraw_daily_max":30000,"withdraw_daily_count":2,"cooling_days":3,"pair_limit":5,"reciprocal_limit":2,"support_wechat":"xxxxxxxxx","orders_open":true,"withdrawals_open":true,"settlements_open":true}') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS platform_audit(id bigserial PRIMARY KEY,actor text NOT NULL,action text NOT NULL,reference text NOT NULL DEFAULT '',details jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_network_hash text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS risk_hold boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS risk_events(id bigserial PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),user_id uuid NOT NULL REFERENCES users(id),code text NOT NULL,hold boolean NOT NULL,note text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(order_id,code));
CREATE INDEX IF NOT EXISTS risk_events_queue ON risk_events(hold,created_at DESC);
CREATE TABLE IF NOT EXISTS income_lots(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),source_reference uuid NOT NULL,source_kind text NOT NULL,original_amount bigint NOT NULL CHECK(original_amount>0),remaining bigint NOT NULL CHECK(remaining>=0 AND remaining<=original_amount),unlock_at timestamptz,held boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,source_kind,source_reference));
CREATE INDEX IF NOT EXISTS income_lots_user ON income_lots(user_id,held,unlock_at) WHERE remaining>0;
CREATE TABLE IF NOT EXISTS fund_allocations(id bigserial PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),lot_id uuid NOT NULL REFERENCES income_lots(id),kind text NOT NULL,reference uuid NOT NULL,amount bigint NOT NULL CHECK(amount>0),created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(lot_id,kind,reference));
CREATE INDEX IF NOT EXISTS fund_allocations_reference ON fund_allocations(user_id,kind,reference);
-- Existing balances have no source allocation. Preserve the amount and block it for review, never mint funds.
INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,held)
 SELECT gen_random_uuid(),user_id,user_id,'legacy-review',withdrawable,withdrawable,true FROM wallets w WHERE withdrawable>0 AND NOT EXISTS(SELECT 1 FROM income_lots l WHERE l.user_id=w.user_id) ON CONFLICT DO NOTHING;
DROP TRIGGER IF EXISTS platform_audit_immutable ON platform_audit;
CREATE TRIGGER platform_audit_immutable BEFORE UPDATE OR DELETE ON platform_audit FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
DROP TRIGGER IF EXISTS risk_events_immutable ON risk_events;
CREATE TRIGGER risk_events_immutable BEFORE UPDATE OR DELETE ON risk_events FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
DROP TRIGGER IF EXISTS fund_allocations_immutable ON fund_allocations;
CREATE TRIGGER fund_allocations_immutable BEFORE UPDATE OR DELETE ON fund_allocations FOR EACH ROW EXECUTE FUNCTION forbid_trade_audit_mutation();
GRANT SELECT,UPDATE ON platform_controls TO shop_runtime;
GRANT SELECT,INSERT ON platform_audit,risk_events,fund_allocations TO shop_runtime;
GRANT SELECT,INSERT,UPDATE ON income_lots TO shop_runtime;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO shop_runtime;
CREATE OR REPLACE FUNCTION guard_income_lot_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.id,NEW.user_id,NEW.source_reference,NEW.source_kind,NEW.original_amount,NEW.unlock_at,NEW.created_at)
 IS DISTINCT FROM (OLD.id,OLD.user_id,OLD.source_reference,OLD.source_kind,OLD.original_amount,OLD.unlock_at,OLD.created_at)
 THEN RAISE EXCEPTION 'income source and cooling deadline are immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS income_lot_source_guard ON income_lots;
CREATE TRIGGER income_lot_source_guard BEFORE UPDATE ON income_lots FOR EACH ROW EXECUTE FUNCTION guard_income_lot_source();
CREATE OR REPLACE FUNCTION guard_risk_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='COMPLETED' AND OLD.status<>NEW.status AND
 (OLD.risk_hold OR NEW.risk_hold OR NOT coalesce((SELECT (settings->>'settlements_open')::boolean FROM platform_controls WHERE id=1),false))
 THEN RAISE EXCEPTION 'settlement suspended pending risk review'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS order_risk_settlement_guard ON orders;
CREATE TRIGGER order_risk_settlement_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_risk_settlement();
COMMIT;
