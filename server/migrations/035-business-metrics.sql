BEGIN;
CREATE TABLE IF NOT EXISTS merchant_job_state (
 kind text PRIMARY KEY CHECK(kind IN ('orders','withdrawals')), cursor_id uuid,
 ready boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO merchant_job_state(kind) VALUES('orders'),('withdrawals') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS business_user_totals (
 user_id uuid PRIMARY KEY REFERENCES users(id),
 bought_count bigint NOT NULL DEFAULT 0, bought_minor numeric(30,0) NOT NULL DEFAULT 0,
 sold_count bigint NOT NULL DEFAULT 0, sold_minor numeric(30,0) NOT NULL DEFAULT 0,
 refunded_bought_count bigint NOT NULL DEFAULT 0, refunded_bought_minor numeric(30,0) NOT NULL DEFAULT 0,
 refunded_sold_count bigint NOT NULL DEFAULT 0, refunded_sold_minor numeric(30,0) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS business_user_days (
 user_id uuid NOT NULL REFERENCES users(id), day date NOT NULL,
 bought_count bigint NOT NULL DEFAULT 0,bought_minor numeric(30,0) NOT NULL DEFAULT 0,
 sold_count bigint NOT NULL DEFAULT 0,sold_minor numeric(30,0) NOT NULL DEFAULT 0,
 shipping_count bigint NOT NULL DEFAULT 0,shipping_ms numeric(30,0) NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,day)
);
CREATE INDEX IF NOT EXISTS business_user_days_cleanup ON business_user_days(day,user_id);
CREATE TABLE IF NOT EXISTS business_order_projection (
 order_id uuid PRIMARY KEY REFERENCES orders(id),buyer_id uuid NOT NULL REFERENCES users(id),seller_id uuid NOT NULL REFERENCES users(id),
 price bigint NOT NULL, completed_day date, valid boolean NOT NULL DEFAULT false, refunded boolean NOT NULL DEFAULT false,
 first_shipped_at timestamptz, shipping_day date,shipping_ms bigint
);
CREATE TABLE IF NOT EXISTS business_withdrawal_projection (
 withdrawal_id uuid PRIMARY KEY REFERENCES withdrawals(id),paid_day date,
 paid_amount_minor bigint NOT NULL DEFAULT 0,net_paid_minor bigint NOT NULL DEFAULT 0,
 fees_minor bigint NOT NULL DEFAULT 0,pending_fees_minor bigint NOT NULL DEFAULT 0
);
ALTER TABLE business_order_projection ADD COLUMN IF NOT EXISTS shipping_anomaly boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS business_shipping_anomalies ON business_order_projection(seller_id,order_id) WHERE shipping_anomaly;
CREATE TABLE IF NOT EXISTS business_fee_days (day date PRIMARY KEY,fees_minor numeric(30,0) NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS business_platform_totals (
 id integer PRIMARY KEY CHECK(id=1),paid_amount_minor numeric(30,0) NOT NULL DEFAULT 0,
 net_paid_minor numeric(30,0) NOT NULL DEFAULT 0,fees_minor numeric(30,0) NOT NULL DEFAULT 0,pending_fees_minor numeric(30,0) NOT NULL DEFAULT 0
);
INSERT INTO business_platform_totals(id) VALUES(1) ON CONFLICT DO NOTHING;

-- Source row locks precede projection locks in both triggers and backfill.
-- No financial record is changed: these tables are rebuildable business projections.
CREATE OR REPLACE FUNCTION apply_order_business_metrics(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE;p business_order_projection%ROWTYPE;n business_order_projection%ROWTYPE;
 uid uuid;side integer;delta bigint;refund_delta bigint;sgn integer;c business_order_projection%ROWTYPE;
 cutoff date:=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-89;
BEGIN
 SELECT * INTO o FROM orders WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO p FROM business_order_projection WHERE order_id=p_id FOR UPDATE;
 n.order_id:=o.id;n.buyer_id:=o.buyer_id;n.seller_id:=o.seller_id;n.price:=o.price;
 n.completed_day:=coalesce(p.completed_day,(o.completed_at AT TIME ZONE 'Asia/Shanghai')::date);
 n.valid:=o.status='COMPLETED' AND o.dispute_status<>'open' AND NOT o.risk_hold AND n.completed_day IS NOT NULL;
 n.refunded:=o.status='REFUNDED';
 n.first_shipped_at:=coalesce(p.first_shipped_at,CASE WHEN o.shipped_at>=o.paid_at THEN o.shipped_at END);
 n.shipping_anomaly:=o.completed_at IS NOT NULL AND (o.paid_at IS NULL OR n.first_shipped_at IS NULL);
 n.shipping_day:=p.shipping_day;n.shipping_ms:=p.shipping_ms;
 IF n.shipping_day IS NULL AND o.completed_at IS NOT NULL AND n.first_shipped_at>=o.paid_at THEN
   n.shipping_day:=n.completed_day;n.shipping_ms:=floor(extract(epoch FROM n.first_shipped_at-o.paid_at)*1000)::bigint;
 END IF;
 IF p.order_id IS NOT NULL AND n IS NOT DISTINCT FROM p THEN RETURN; END IF;
 -- Stable order for buyer/seller totals avoids reversed-party projection deadlocks.
 FOR uid IN SELECT unnest(ARRAY[o.buyer_id,o.seller_id]) ORDER BY 1 LOOP
   side:=CASE WHEN uid=o.buyer_id THEN 0 ELSE 1 END;
   INSERT INTO business_user_totals(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
   PERFORM 1 FROM business_user_totals WHERE user_id=uid FOR UPDATE;
   delta:=n.valid::int-coalesce(p.valid::int,0);refund_delta:=n.refunded::int-coalesce(p.refunded::int,0);
   UPDATE business_user_totals SET
     bought_count=bought_count+CASE WHEN side=0 THEN delta ELSE 0 END,
     bought_minor=bought_minor+CASE WHEN side=0 THEN n.price*delta ELSE 0 END,
     sold_count=sold_count+CASE WHEN side=1 THEN delta ELSE 0 END,
     sold_minor=sold_minor+CASE WHEN side=1 THEN n.price*delta ELSE 0 END,
     refunded_bought_count=refunded_bought_count+CASE WHEN side=0 THEN refund_delta ELSE 0 END,
     refunded_bought_minor=refunded_bought_minor+CASE WHEN side=0 THEN n.price*refund_delta ELSE 0 END,
     refunded_sold_count=refunded_sold_count+CASE WHEN side=1 THEN refund_delta ELSE 0 END,
     refunded_sold_minor=refunded_sold_minor+CASE WHEN side=1 THEN n.price*refund_delta ELSE 0 END WHERE user_id=uid;
   FOR sgn IN SELECT unnest(ARRAY[-1,1]) LOOP
     IF sgn=-1 THEN c:=p; ELSE c:=n; END IF;
     IF c.valid AND c.completed_day>=cutoff THEN
       INSERT INTO business_user_days(user_id,day) VALUES(uid,c.completed_day) ON CONFLICT DO NOTHING;
       UPDATE business_user_days SET bought_count=bought_count+CASE WHEN side=0 THEN sgn ELSE 0 END,
         bought_minor=bought_minor+CASE WHEN side=0 THEN c.price*sgn ELSE 0 END,
         sold_count=sold_count+CASE WHEN side=1 THEN sgn ELSE 0 END,
         sold_minor=sold_minor+CASE WHEN side=1 THEN c.price*sgn ELSE 0 END WHERE user_id=uid AND day=c.completed_day;
     END IF;
     IF side=1 AND c.shipping_day>=cutoff AND c.shipping_ms IS NOT NULL THEN
       INSERT INTO business_user_days(user_id,day) VALUES(uid,c.shipping_day) ON CONFLICT DO NOTHING;
       UPDATE business_user_days SET shipping_count=shipping_count+sgn,shipping_ms=shipping_ms+c.shipping_ms*sgn
         WHERE user_id=uid AND day=c.shipping_day;
     END IF;
   END LOOP;
 END LOOP;
 INSERT INTO business_order_projection SELECT n.* ON CONFLICT(order_id) DO UPDATE SET
   completed_day=excluded.completed_day,valid=excluded.valid,refunded=excluded.refunded,
   first_shipped_at=excluded.first_shipped_at,shipping_day=excluded.shipping_day,shipping_ms=excluded.shipping_ms,shipping_anomaly=excluded.shipping_anomaly;
END $$;
CREATE OR REPLACE FUNCTION apply_withdrawal_business_metrics(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w withdrawals%ROWTYPE;p business_withdrawal_projection%ROWTYPE;n business_withdrawal_projection%ROWTYPE;
 cutoff date:=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-89;
BEGIN
 SELECT * INTO w FROM withdrawals WHERE id=p_id FOR UPDATE;IF NOT FOUND THEN RETURN;END IF;
 SELECT * INTO p FROM business_withdrawal_projection WHERE withdrawal_id=p_id FOR UPDATE;
 n.withdrawal_id:=w.id;n.paid_amount_minor:=0;n.net_paid_minor:=0;n.fees_minor:=0;n.pending_fees_minor:=0;
 IF w.status='paid' THEN
   n.paid_day:=(w.settled_at AT TIME ZONE 'Asia/Shanghai')::date;
   n.paid_amount_minor:=w.amount;n.net_paid_minor:=w.net;n.fees_minor:=w.fee;
 ELSIF w.status<>'rejected' THEN n.pending_fees_minor:=w.fee;END IF;
 IF p.withdrawal_id IS NOT NULL AND n IS NOT DISTINCT FROM p THEN RETURN;END IF;
 UPDATE business_platform_totals SET paid_amount_minor=paid_amount_minor+n.paid_amount_minor-coalesce(p.paid_amount_minor,0),
   net_paid_minor=net_paid_minor+n.net_paid_minor-coalesce(p.net_paid_minor,0),
   fees_minor=fees_minor+n.fees_minor-coalesce(p.fees_minor,0),
   pending_fees_minor=pending_fees_minor+n.pending_fees_minor-coalesce(p.pending_fees_minor,0) WHERE id=1;
 IF p.paid_day>=cutoff THEN UPDATE business_fee_days SET fees_minor=fees_minor-p.fees_minor WHERE day=p.paid_day;END IF;
 IF n.paid_day>=cutoff THEN INSERT INTO business_fee_days(day,fees_minor) VALUES(n.paid_day,n.fees_minor)
   ON CONFLICT(day) DO UPDATE SET fees_minor=business_fee_days.fees_minor+excluded.fees_minor;END IF;
 INSERT INTO business_withdrawal_projection SELECT n.* ON CONFLICT(withdrawal_id) DO UPDATE SET
   paid_day=excluded.paid_day,paid_amount_minor=excluded.paid_amount_minor,net_paid_minor=excluded.net_paid_minor,
   fees_minor=excluded.fees_minor,pending_fees_minor=excluded.pending_fees_minor;
END $$;
CREATE OR REPLACE FUNCTION project_order_business_metrics() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM apply_order_business_metrics(NEW.id);RETURN NEW;END $$;
CREATE OR REPLACE FUNCTION project_withdrawal_business_metrics() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM apply_withdrawal_business_metrics(NEW.id);RETURN NEW;END $$;
DROP TRIGGER IF EXISTS order_business_metrics ON orders;
CREATE TRIGGER order_business_metrics AFTER INSERT OR UPDATE OF status,dispute_status,risk_hold,paid_at,shipped_at,completed_at ON orders FOR EACH ROW EXECUTE FUNCTION project_order_business_metrics();
DROP TRIGGER IF EXISTS withdrawal_business_metrics ON withdrawals;
CREATE TRIGGER withdrawal_business_metrics AFTER INSERT OR UPDATE OF status,settled_at ON withdrawals FOR EACH ROW EXECUTE FUNCTION project_withdrawal_business_metrics();
GRANT SELECT,INSERT,UPDATE,DELETE ON business_user_totals,business_user_days,business_order_projection,
 business_withdrawal_projection,business_fee_days,business_platform_totals,merchant_job_state TO shop_runtime;
COMMIT;
