BEGIN;
SET LOCAL lock_timeout='5s';
INSERT INTO site_settings(key,settings) VALUES('merchant_notifications','{"enabled":false,"state":"trial","templates":{"order":{"id":"EXAMPLE_TEMPLATE_MERCHANT_ORDER_ONLY","fields":{"order":"character_string22","title":"thing43","amount":"amount4","time":"time40","remark":"thing3"}},"withdrawal":{"id":"EXAMPLE_TEMPLATE_MERCHANT_WITHDRAWAL_ONLY","fields":{"amount":"amount1","status":"phrase2","time":"time4","method":"thing3","remark":"thing5"}}}}') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS merchant_notification_consents(user_id uuid NOT NULL REFERENCES users(id),kind text NOT NULL CHECK(kind IN ('order','withdrawal')),reference_id uuid NOT NULL,template_id text NOT NULL,accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(user_id,kind,reference_id));
CREATE TABLE IF NOT EXISTS merchant_notification_tasks(id bigserial PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),kind text NOT NULL CHECK(kind IN ('order','withdrawal')),reference_id uuid NOT NULL,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','skipped')),template_id text NOT NULL,attempts integer NOT NULL DEFAULT 0,error_code text NOT NULL DEFAULT '',event_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT now(),due_at timestamptz NOT NULL DEFAULT now(),UNIQUE(kind,reference_id));
CREATE INDEX IF NOT EXISTS merchant_tasks_due ON merchant_notification_tasks(due_at,id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS merchant_tasks_retention ON merchant_notification_tasks(updated_at,id) WHERE status IN ('sent','failed','unknown','skipped');
CREATE INDEX IF NOT EXISTS merchant_tasks_sending ON merchant_notification_tasks(updated_at,id) WHERE status='sending';
CREATE INDEX IF NOT EXISTS merchant_consents_retention ON merchant_notification_consents(accepted_at,user_id,kind,reference_id);
CREATE OR REPLACE FUNCTION enqueue_merchant_notification() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid;ref uuid;typ text;at timestamptz;
BEGIN
 IF TG_TABLE_NAME='notifications' THEN
  IF NEW.kind<>'paid' THEN RETURN NEW;END IF;
  SELECT seller_id,id,paid_at INTO uid,ref,at FROM orders WHERE id=NEW.order_id AND seller_id=NEW.user_id AND paid_at IS NOT NULL;
  IF uid IS NULL THEN RETURN NEW;END IF;typ='order';
 ELSE
  IF NEW.status<>'paid' OR OLD.status='paid' OR NEW.settled_at IS NULL OR NEW.payout_reference IS NULL THEN RETURN NEW;END IF;
  uid=NEW.user_id;ref=NEW.id;at=NEW.settled_at;typ='withdrawal';
 END IF;
 INSERT INTO merchant_notification_tasks(user_id,kind,reference_id,template_id,event_at)
 SELECT uid,typ,ref,c.template_id,at FROM merchant_notification_consents c JOIN site_settings s ON s.key='merchant_notifications'
 WHERE c.user_id=uid AND c.kind=typ AND c.reference_id=CASE WHEN typ='order' THEN uid ELSE ref END AND c.accepted_at<=clock_timestamp()
 AND s.settings->>'enabled'='true' AND c.template_id=s.settings->'templates'->typ->>'id' ON CONFLICT DO NOTHING;
 PERFORM pg_notify('market_realtime','{"kind":"merchant-reminder"}');RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION enqueue_merchant_notification() FROM PUBLIC;
DROP TRIGGER IF EXISTS merchant_order_reminder ON notifications;
CREATE TRIGGER merchant_order_reminder AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION enqueue_merchant_notification();
DROP TRIGGER IF EXISTS merchant_withdrawal_reminder ON withdrawals;
CREATE TRIGGER merchant_withdrawal_reminder AFTER UPDATE OF status ON withdrawals FOR EACH ROW EXECUTE FUNCTION enqueue_merchant_notification();
GRANT SELECT,INSERT,UPDATE,DELETE ON merchant_notification_consents,merchant_notification_tasks TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE merchant_notification_tasks_id_seq TO shop_runtime;
COMMIT;
