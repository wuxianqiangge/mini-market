BEGIN;
CREATE TABLE IF NOT EXISTS site_settings (
 key text PRIMARY KEY,settings jsonb NOT NULL,revision integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO site_settings(key,settings) VALUES('announcement','{"enabled":false,"text":"","startAt":null,"endAt":null}'),
 ('buyer_notifications','{"enabled":false,"state":"trial","templates":{"delivery":{"id":"EXAMPLE_TEMPLATE_BUYER_SHIPMENT_ONLY","fields":{"order":"character_string3","title":"thing11","quantity":"number17","time":"date4","remark":"thing7"}},"refund":{"id":"EXAMPLE_TEMPLATE_BUYER_REFUND_ONLY","fields":{"order":"character_string2","title":"thing25","amount":"amount1","time":"time5","method":"phrase3"}}}}') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS buyer_notification_consents (
 user_id uuid NOT NULL REFERENCES users(id),order_id uuid NOT NULL REFERENCES orders(id),kind text NOT NULL CHECK(kind IN ('delivery','refund')),
 template_id text NOT NULL,accepted_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,order_id,kind)
);
CREATE TABLE IF NOT EXISTS buyer_notification_tasks (
 id bigserial PRIMARY KEY,notification_id bigint NOT NULL UNIQUE REFERENCES notifications(id),user_id uuid NOT NULL REFERENCES users(id),order_id uuid NOT NULL REFERENCES orders(id),
 kind text NOT NULL CHECK(kind IN ('delivery','refund')),status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','skipped')),
 attempts integer NOT NULL DEFAULT 0,due_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),error_code text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS buyer_tasks_due ON buyer_notification_tasks(due_at,id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS buyer_tasks_cleanup ON buyer_notification_tasks(updated_at,id) WHERE status IN ('sent','failed','unknown','skipped');
CREATE INDEX IF NOT EXISTS buyer_tasks_sending ON buyer_notification_tasks(updated_at) WHERE status='sending';
CREATE INDEX IF NOT EXISTS buyer_tasks_failures ON buyer_notification_tasks(updated_at DESC,id DESC) WHERE status IN ('failed','unknown');
CREATE OR REPLACE FUNCTION enqueue_buyer_notification() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind IN ('delivered','refunded') AND EXISTS(
  SELECT 1 FROM orders o JOIN buyer_notification_consents c ON c.order_id=o.id AND c.user_id=o.buyer_id
  JOIN site_settings s ON s.key='buyer_notifications'
  WHERE o.id=NEW.order_id AND o.buyer_id=NEW.user_id AND s.settings->>'enabled'='true'
  AND c.kind=CASE WHEN NEW.kind='delivered' THEN 'delivery' ELSE 'refund' END
  AND c.template_id=s.settings->'templates'->c.kind->>'id') THEN
  INSERT INTO buyer_notification_tasks(notification_id,user_id,order_id,kind,created_at) VALUES(NEW.id,NEW.user_id,NEW.order_id,CASE WHEN NEW.kind='delivered' THEN 'delivery' ELSE 'refund' END,clock_timestamp()) ON CONFLICT DO NOTHING;
  PERFORM pg_notify('market_realtime',json_build_object('kind','buyer-reminder')::text);
 END IF;RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION enqueue_buyer_notification() FROM PUBLIC;
DROP TRIGGER IF EXISTS buyer_notification_created ON notifications;
CREATE TRIGGER buyer_notification_created AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION enqueue_buyer_notification();
-- Only old unpaid-cancellation seller entries; rebuild affected latest pointers safely.
CREATE TEMP TABLE silent_order_threads ON COMMIT DROP AS SELECT DISTINCT n.user_id,n.order_id FROM notifications n JOIN orders o ON o.id=n.order_id WHERE n.user_id=o.seller_id AND n.kind='cancelled' AND o.paid_at IS NULL;
DELETE FROM order_notification_threads t USING silent_order_threads s WHERE t.user_id=s.user_id AND t.order_id=s.order_id;
DELETE FROM notifications n USING orders o WHERE n.order_id=o.id AND n.user_id=o.seller_id AND n.kind='cancelled' AND o.paid_at IS NULL;
INSERT INTO order_notification_threads(user_id,order_id,latest_id) SELECT n.user_id,n.order_id,max(n.id) FROM notifications n JOIN silent_order_threads s ON s.user_id=n.user_id AND s.order_id=n.order_id GROUP BY n.user_id,n.order_id ON CONFLICT(user_id,order_id) DO UPDATE SET latest_id=EXCLUDED.latest_id;
GRANT SELECT,INSERT,UPDATE ON site_settings TO shop_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON buyer_notification_consents TO shop_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON buyer_notification_tasks TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE buyer_notification_tasks_id_seq TO shop_runtime;
COMMIT;
