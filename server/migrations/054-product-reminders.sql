BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS merchant_product_reminders(
 user_id uuid NOT NULL REFERENCES users(id),good_id uuid NOT NULL REFERENCES goods(id),template_id text NOT NULL,
 granted integer NOT NULL DEFAULT 0 CHECK(granted>=0),used integer NOT NULL DEFAULT 0 CHECK(used>=0 AND used<=granted),
 PRIMARY KEY(good_id,template_id)
);
CREATE TABLE IF NOT EXISTS merchant_reminder_grants(
 user_id uuid NOT NULL REFERENCES users(id),grant_key text NOT NULL,good_id uuid NOT NULL REFERENCES goods(id),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,grant_key)
);
CREATE INDEX IF NOT EXISTS merchant_product_reminders_user ON merchant_product_reminders(user_id,template_id);
CREATE INDEX IF NOT EXISTS orders_product_reminder_pending ON orders(good_id,paid_at,id) WHERE status='WAITING_DELIVERY' AND NOT risk_hold;
CREATE INDEX IF NOT EXISTS merchant_reminder_grants_cleanup ON merchant_reminder_grants(created_at,user_id,grant_key);
ALTER TABLE merchant_notification_tasks ADD COLUMN IF NOT EXISTS quota_reserved boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION enqueue_merchant_notification() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid;ref uuid;typ text;at timestamptz;gid uuid;
BEGIN
 IF TG_TABLE_NAME='notifications' THEN
  IF NEW.kind<>'paid' THEN RETURN NEW;END IF;
  SELECT seller_id,id,paid_at,good_id INTO uid,ref,at,gid FROM orders WHERE id=NEW.order_id AND seller_id=NEW.user_id AND paid_at IS NOT NULL;
  IF uid IS NULL THEN RETURN NEW;END IF;typ='order';
 ELSE
  IF NEW.status<>'paid' OR OLD.status='paid' OR NEW.settled_at IS NULL OR NEW.payout_reference IS NULL THEN RETURN NEW;END IF;
  uid=NEW.user_id;ref=NEW.id;at=NEW.settled_at;typ='withdrawal';
 END IF;
 INSERT INTO merchant_notification_tasks(user_id,kind,reference_id,template_id,event_at)
 SELECT uid,typ,ref,c.template_id,at FROM merchant_notification_consents c JOIN site_settings s ON s.key='merchant_notifications'
 WHERE c.user_id=uid AND c.kind=typ AND (c.reference_id=CASE WHEN typ='order' THEN uid ELSE ref END OR typ='order' AND c.reference_id=gid)
 AND c.accepted_at<=clock_timestamp() AND s.settings->>'enabled'='true' AND c.template_id=s.settings->'templates'->typ->>'id'
 ON CONFLICT DO NOTHING;
 PERFORM pg_notify('market_realtime','{"kind":"merchant-reminder"}');RETURN NEW;
END;$$;
GRANT SELECT,INSERT,UPDATE ON merchant_product_reminders TO shop_runtime;
GRANT SELECT,INSERT,DELETE ON merchant_reminder_grants TO shop_runtime;
COMMIT;
