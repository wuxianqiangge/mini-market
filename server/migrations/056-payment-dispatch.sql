BEGIN;
SET LOCAL lock_timeout='5s';
-- Legacy attempts remain unknown. New code explicitly inserts zero before any dispatch.
ALTER TABLE wechat_payments ADD COLUMN IF NOT EXISTS dispatch_count bigint NOT NULL DEFAULT -1;
CREATE OR REPLACE FUNCTION guard_wechat_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.dispatch_count NOT IN (-1,0) THEN RAISE EXCEPTION 'invalid initial payment dispatch'; END IF;
 IF TG_OP='UPDATE' AND NEW.dispatch_count<>OLD.dispatch_count AND NOT (
  (OLD.dispatch_count>=0 AND NEW.dispatch_count=OLD.dispatch_count+1) OR
  (OLD.dispatch_count>=0 AND NEW.dispatch_count=-1) OR
  (OLD.dispatch_count<0 AND NEW.dispatch_count=OLD.dispatch_count-1)
 ) THEN RAISE EXCEPTION 'payment dispatch cannot be reset'; END IF;
 IF NEW.dispatch_count=0 AND NEW.prepay_id IS NOT NULL THEN RAISE EXCEPTION 'prepay requires committed dispatch'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS wechat_dispatch_guard ON wechat_payments;
CREATE TRIGGER wechat_dispatch_guard BEFORE INSERT OR UPDATE ON wechat_payments FOR EACH ROW EXECUTE FUNCTION guard_wechat_dispatch();
COMMIT;
