ALTER TABLE users ADD COLUMN IF NOT EXISTS public_no bigserial;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS public_no bigserial;
CREATE UNIQUE INDEX IF NOT EXISTS users_public_no ON users(public_no);
CREATE UNIQUE INDEX IF NOT EXISTS orders_public_no ON orders(public_no);
GRANT USAGE,SELECT ON SEQUENCE users_public_no_seq,orders_public_no_seq TO shop_runtime;
CREATE OR REPLACE FUNCTION protect_public_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.public_no IS DISTINCT FROM OLD.public_no THEN RAISE EXCEPTION 'public number is immutable'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_public_number_immutable ON users;
CREATE TRIGGER users_public_number_immutable BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION protect_public_number();
DROP TRIGGER IF EXISTS orders_public_number_immutable ON orders;
CREATE TRIGGER orders_public_number_immutable BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION protect_public_number();

CREATE TABLE IF NOT EXISTS order_notification_threads(
 user_id uuid NOT NULL REFERENCES users(id),order_id uuid NOT NULL REFERENCES orders(id),
 latest_id bigint NOT NULL REFERENCES notifications(id),PRIMARY KEY(user_id,order_id)
);
CREATE INDEX IF NOT EXISTS notification_threads_latest ON order_notification_threads(user_id,latest_id DESC);
CREATE INDEX IF NOT EXISTS notifications_thread_cursor ON notifications(user_id,order_id,id DESC);
CREATE INDEX IF NOT EXISTS notifications_thread_unread ON notifications(user_id,order_id,id) WHERE read_at IS NULL;
CREATE OR REPLACE FUNCTION update_notification_thread() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 INSERT INTO order_notification_threads(user_id,order_id,latest_id) VALUES(NEW.user_id,NEW.order_id,NEW.id)
 ON CONFLICT(user_id,order_id) DO UPDATE SET latest_id=greatest(order_notification_threads.latest_id,EXCLUDED.latest_id);
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_thread_created ON notifications;
CREATE TRIGGER notification_thread_created AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION update_notification_thread();
INSERT INTO order_notification_threads(user_id,order_id,latest_id)
 SELECT user_id,order_id,max(id) FROM notifications GROUP BY user_id,order_id
 ON CONFLICT(user_id,order_id) DO UPDATE SET latest_id=greatest(order_notification_threads.latest_id,EXCLUDED.latest_id);
GRANT SELECT ON order_notification_threads TO shop_runtime;
