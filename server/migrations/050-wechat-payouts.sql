BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS payout_channel text NOT NULL DEFAULT 'manual' CHECK(payout_channel IN ('manual','wechat'));
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS payout_revision bigint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS payout_authorizations(
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),merchant_id text NOT NULL,appid text NOT NULL,openid text NOT NULL,scene_id text NOT NULL,
 out_authorization_no text NOT NULL UNIQUE,authorization_id text UNIQUE,status text NOT NULL DEFAULT 'creating',package_info text,
 created_at timestamptz NOT NULL DEFAULT now(),checked_at timestamptz,closed_at timestamptz,error_code text NOT NULL DEFAULT '',
 CHECK(status IN ('creating','unknown','WAIT_USER_CONFIRM','TAKING_EFFECT','CLOSED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS payout_authorization_active ON payout_authorizations(user_id,merchant_id,appid,scene_id) WHERE status<>'CLOSED';
ALTER TABLE payout_authorizations ADD COLUMN IF NOT EXISTS create_lease_until timestamptz;
ALTER TABLE payout_authorizations ADD COLUMN IF NOT EXISTS create_lease_token uuid;
CREATE TABLE IF NOT EXISTS payout_limit_usage(
 day date NOT NULL,merchant_id text NOT NULL,scope text NOT NULL,used bigint NOT NULL DEFAULT 0 CHECK(used>=0),PRIMARY KEY(day,merchant_id,scope)
);
CREATE TABLE IF NOT EXISTS payout_attempts(
 id uuid PRIMARY KEY,withdrawal_id uuid NOT NULL REFERENCES withdrawals(id),attempt_no integer NOT NULL CHECK(attempt_no>0),
 authorization_id uuid NOT NULL REFERENCES payout_authorizations(id),user_id uuid NOT NULL REFERENCES users(id),merchant_id text NOT NULL,appid text NOT NULL,openid text NOT NULL,
 out_bill_no text NOT NULL UNIQUE,transfer_bill_no text UNIQUE,scene_id text NOT NULL,net bigint NOT NULL CHECK(net>0),product_summary text NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','submitting','unknown','ACCEPTED','PROCESSING','TRANSFERING','SUCCESS','FAIL','CANCELLED','blocked')),
 budget_day date NOT NULL,budget_released boolean NOT NULL DEFAULT false,approved_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 next_query_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,lease_token uuid,query_count integer NOT NULL DEFAULT 0,error_code text NOT NULL DEFAULT '',
 UNIQUE(withdrawal_id,attempt_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS payout_attempt_active ON payout_attempts(withdrawal_id) WHERE status NOT IN ('SUCCESS','FAIL','CANCELLED','blocked');
CREATE INDEX IF NOT EXISTS payout_attempt_due ON payout_attempts(next_query_at,id) WHERE status NOT IN ('SUCCESS','FAIL','CANCELLED','blocked');
CREATE TABLE IF NOT EXISTS payout_receipts(
 id text PRIMARY KEY,kind text NOT NULL CHECK(kind IN ('authorization','transfer')),reference uuid NOT NULL,payload_hash text NOT NULL,state text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payout_receipts_reference ON payout_receipts(reference,kind,state);
CREATE OR REPLACE FUNCTION guard_payout_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'payout receipts are immutable'; END; $$;
DROP TRIGGER IF EXISTS payout_receipts_immutable ON payout_receipts;
CREATE TRIGGER payout_receipts_immutable BEFORE UPDATE OR DELETE ON payout_receipts FOR EACH ROW EXECUTE FUNCTION guard_payout_receipt();
CREATE OR REPLACE FUNCTION guard_payout_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.withdrawal_id,NEW.user_id,NEW.merchant_id,NEW.appid,NEW.openid,NEW.authorization_id,NEW.out_bill_no,NEW.scene_id,NEW.net,NEW.product_summary,NEW.budget_day)
 IS DISTINCT FROM (OLD.withdrawal_id,OLD.user_id,OLD.merchant_id,OLD.appid,OLD.openid,OLD.authorization_id,OLD.out_bill_no,OLD.scene_id,OLD.net,OLD.product_summary,OLD.budget_day)
 THEN RAISE EXCEPTION 'payout identity is immutable'; END IF;
 IF OLD.transfer_bill_no IS NOT NULL AND NEW.transfer_bill_no IS DISTINCT FROM OLD.transfer_bill_no THEN RAISE EXCEPTION 'provider bill is immutable'; END IF;
 IF OLD.status IN ('SUCCESS','FAIL','CANCELLED','blocked') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'payout terminal state is immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS payout_identity_guard ON payout_attempts;
CREATE TRIGGER payout_identity_guard BEFORE UPDATE ON payout_attempts FOR EACH ROW EXECUTE FUNCTION guard_payout_identity();
CREATE OR REPLACE FUNCTION guard_withdrawal_channel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.payout_channel<>OLD.payout_channel OR (NEW.amount,NEW.fee,NEW.net,NEW.user_id) IS DISTINCT FROM (OLD.amount,OLD.fee,OLD.net,OLD.user_id)
 THEN RAISE EXCEPTION 'withdrawal terms are immutable'; END IF; RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS withdrawal_channel_guard ON withdrawals;
CREATE TRIGGER withdrawal_channel_guard BEFORE UPDATE ON withdrawals FOR EACH ROW EXECUTE FUNCTION guard_withdrawal_channel();
CREATE OR REPLACE FUNCTION guard_payout_authorization_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.user_id,NEW.merchant_id,NEW.appid,NEW.openid,NEW.scene_id,NEW.out_authorization_no)
 IS DISTINCT FROM (OLD.user_id,OLD.merchant_id,OLD.appid,OLD.openid,OLD.scene_id,OLD.out_authorization_no)
 OR (OLD.authorization_id IS NOT NULL AND NEW.authorization_id IS DISTINCT FROM OLD.authorization_id)
 OR (OLD.status='CLOSED' AND NEW.status<>'CLOSED') THEN RAISE EXCEPTION 'payout authorization identity is immutable'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS payout_authorization_identity_guard ON payout_authorizations;
CREATE TRIGGER payout_authorization_identity_guard BEFORE UPDATE ON payout_authorizations FOR EACH ROW EXECUTE FUNCTION guard_payout_authorization_identity();
CREATE OR REPLACE FUNCTION enforce_payout_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w withdrawals;
BEGIN
 IF TG_TABLE_NAME='withdrawals' THEN SELECT * INTO w FROM withdrawals WHERE id=NEW.id;
 ELSE SELECT * INTO w FROM withdrawals WHERE id=NEW.withdrawal_id; END IF;
 IF w.payout_channel='wechat' AND w.status='paid' AND NOT EXISTS(
   SELECT 1 FROM payout_attempts a JOIN payout_receipts r ON r.reference=a.id AND r.kind='transfer' AND r.state='SUCCESS'
   JOIN ledger l ON l.reference=w.id AND l.user_id=w.user_id AND l.kind='withdrawal-paid' AND l.withdrawal_frozen_delta=-w.amount
   WHERE a.withdrawal_id=w.id AND a.user_id=w.user_id AND a.net=w.net AND a.status='SUCCESS' AND a.transfer_bill_no=w.payout_reference
 ) THEN RAISE EXCEPTION 'verified payout success and settlement ledger required'; END IF;
 IF TG_TABLE_NAME='payout_attempts' AND EXISTS(SELECT 1 FROM payout_attempts WHERE id=NEW.id AND status='SUCCESS') AND w.status<>'paid'
 THEN RAISE EXCEPTION 'successful payout must settle withdrawal atomically'; END IF;
 RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS verified_payout_settlement ON withdrawals;
CREATE CONSTRAINT TRIGGER verified_payout_settlement AFTER INSERT OR UPDATE ON withdrawals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_payout_settlement();
DROP TRIGGER IF EXISTS verified_payout_attempt_settlement ON payout_attempts;
CREATE CONSTRAINT TRIGGER verified_payout_attempt_settlement AFTER INSERT OR UPDATE ON payout_attempts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_payout_settlement();
GRANT SELECT,INSERT,UPDATE ON payout_authorizations,payout_limit_usage,payout_attempts TO shop_runtime;
GRANT SELECT,INSERT ON payout_receipts TO shop_runtime;
COMMIT;
