BEGIN;
CREATE TABLE IF NOT EXISTS merchant_rules (
 id integer PRIMARY KEY CHECK(id=1),revision bigint NOT NULL DEFAULT 0,
 quota_enabled boolean NOT NULL DEFAULT false,reviews_enabled boolean NOT NULL DEFAULT false,ranking_enabled boolean NOT NULL DEFAULT false,
 initial_limit integer NOT NULL DEFAULT 5 CHECK(initial_limit BETWEEN 0 AND 1000),
 upgrade_sales_minor bigint NOT NULL DEFAULT 10000 CHECK(upgrade_sales_minor BETWEEN 0 AND 100000000),
 rating_weight integer NOT NULL DEFAULT 70 CHECK(rating_weight BETWEEN 0 AND 100),
 speed_weight integer NOT NULL DEFAULT 30 CHECK(speed_weight BETWEEN 0 AND 100),CHECK(rating_weight+speed_weight=100)
);
INSERT INTO merchant_rules(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS merchant_permissions (
 user_id uuid PRIMARY KEY REFERENCES users(id),level text NOT NULL DEFAULT 'initial' CHECK(level IN ('initial','intermediate')),
 limit_override integer CHECK(limit_override BETWEEN 0 AND 1000),revision bigint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS goods_active_merchant ON goods(seller_id,id) WHERE status='on-sale' AND stock>0;
-- A direct database write cannot bypass the quota. Fail fast if it omitted the
-- outer merchant lock and another transaction owns it, rather than wait with a row lock.
CREATE OR REPLACE FUNCTION guard_merchant_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cap integer; enabled boolean; current_count bigint;
BEGIN
 IF TG_OP='UPDATE' AND NEW.seller_id<>OLD.seller_id THEN RAISE EXCEPTION 'merchant owner is immutable';END IF;
 IF NEW.status<>'on-sale' OR NEW.stock<=0 THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' AND OLD.status='on-sale' AND OLD.stock>0 THEN RETURN NEW;END IF;
 SELECT quota_enabled,initial_limit INTO enabled,cap FROM merchant_rules WHERE id=1;
 IF NOT coalesce(enabled,false) THEN RETURN NEW;END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('merchant-quota:'||NEW.seller_id::text,0)) THEN
   RAISE EXCEPTION 'merchant quota busy, retry transaction' USING ERRCODE='40001';END IF;
 SELECT coalesce(limit_override,cap) INTO cap FROM (SELECT 1) x LEFT JOIN merchant_permissions p ON p.user_id=NEW.seller_id;
 SELECT count(*) INTO current_count FROM goods WHERE seller_id=NEW.seller_id AND status='on-sale' AND stock>0 AND id<>NEW.id;
 IF current_count>=cap THEN RAISE EXCEPTION 'merchant active listing quota exceeded' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS merchant_capacity ON goods;
CREATE TRIGGER merchant_capacity BEFORE INSERT OR UPDATE OF status,stock,seller_id ON goods FOR EACH ROW EXECUTE FUNCTION guard_merchant_capacity();
GRANT SELECT,INSERT,UPDATE ON merchant_rules,merchant_permissions TO shop_runtime;
COMMIT;
