BEGIN;
-- Payloads are invalidation hints, never message text, credentials or phone numbers.
-- PostgreSQL delivers NOTIFY only after commit; missed hints are repaired by HTTP reads.
CREATE OR REPLACE FUNCTION public.market_realtime_hint() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='messages' THEN
  IF TG_OP='INSERT' THEN
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.recipient_id,'kind','chat','peerId',NEW.sender_id)::text);
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.sender_id,'kind','chat','peerId',NEW.recipient_id)::text);
  ELSIF NEW.read_at IS DISTINCT FROM OLD.read_at THEN
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.recipient_id,'kind','inbox')::text);
  END IF;
 ELSIF TG_TABLE_NAME='notifications' THEN
  IF TG_OP='INSERT' THEN
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.user_id,'kind','orders','orderId',NEW.order_id)::text);
  ELSIF NEW.read_at IS DISTINCT FROM OLD.read_at THEN
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.user_id,'kind','inbox')::text);
  END IF;
 ELSIF TG_TABLE_NAME='users' THEN
  IF NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
   PERFORM pg_notify('market_realtime',json_build_object('userId',NEW.id,'kind','revoke')::text);
  END IF;
 ELSIF TG_TABLE_NAME='sessions' THEN
  PERFORM pg_notify('market_realtime',json_build_object('userId',OLD.user_id,'kind','revoke')::text);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.market_realtime_hint() FROM PUBLIC;
DROP TRIGGER IF EXISTS messages_realtime ON public.messages;
CREATE TRIGGER messages_realtime AFTER INSERT OR UPDATE OF read_at ON public.messages FOR EACH ROW EXECUTE FUNCTION public.market_realtime_hint();
DROP TRIGGER IF EXISTS notifications_realtime ON public.notifications;
CREATE TRIGGER notifications_realtime AFTER INSERT OR UPDATE OF read_at ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.market_realtime_hint();
DROP TRIGGER IF EXISTS users_realtime ON public.users;
CREATE TRIGGER users_realtime AFTER UPDATE OF closed_at ON public.users FOR EACH ROW EXECUTE FUNCTION public.market_realtime_hint();
DROP TRIGGER IF EXISTS sessions_realtime ON public.sessions;
CREATE TRIGGER sessions_realtime AFTER DELETE ON public.sessions FOR EACH ROW EXECUTE FUNCTION public.market_realtime_hint();
COMMIT;
