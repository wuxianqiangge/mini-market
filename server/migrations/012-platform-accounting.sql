BEGIN;
-- Only a migration/finance administrator may register an independently verified source.
-- No public or administrator HTTP endpoint issues points.
CREATE TABLE IF NOT EXISTS point_sources (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id),
 ledger_kind text NOT NULL DEFAULT 'points-issued',
 reference uuid NOT NULL,
 consumption bigint NOT NULL DEFAULT 0 CHECK(consumption>=0),
 income bigint NOT NULL DEFAULT 0 CHECK(income>=0),
 external_reference text NOT NULL UNIQUE CHECK(length(external_reference) BETWEEN 1 AND 200),
 verified_by text NOT NULL CHECK(length(verified_by) BETWEEN 1 AND 100),
 evidence_reference text NOT NULL CHECK(length(evidence_reference) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(consumption+income>0),
 CHECK(ledger_kind NOT IN ('purchase','sale-reserved','sale-completed','purchase-refunded','sale-refunded','withdrawal-reserved','withdrawal-paid','withdrawal-rejected')),
 UNIQUE(user_id,ledger_kind,reference)
);
REVOKE ALL ON point_sources FROM shop_runtime;
GRANT SELECT ON point_sources TO shop_runtime;
DROP TRIGGER IF EXISTS point_sources_immutable ON point_sources;
CREATE TRIGGER point_sources_immutable BEFORE UPDATE OR DELETE ON point_sources FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE OR REPLACE VIEW expected_ledger_entries AS
 SELECT o.buyer_id user_id,'purchase'::text kind,o.id reference,-o.payment_spendable spendable_delta,0::bigint sale_frozen_delta,0::bigint withdrawal_frozen_delta,-o.payment_withdrawable withdrawable_delta FROM orders o WHERE paid_at IS NOT NULL
 UNION ALL SELECT seller_id,'sale-reserved',id,0,price,0,0 FROM orders WHERE paid_at IS NOT NULL
 UNION ALL SELECT seller_id,'sale-completed',id,0,-price,0,price FROM orders WHERE status='COMPLETED'
 UNION ALL SELECT seller_id,'sale-refunded',id,0,-price,0,0 FROM orders WHERE status='REFUNDED'
 UNION ALL SELECT buyer_id,'purchase-refunded',id,payment_spendable,0,0,payment_withdrawable FROM orders WHERE status='REFUNDED'
 UNION ALL SELECT user_id,'withdrawal-reserved',id,0,0,amount,-amount FROM withdrawals
 UNION ALL SELECT user_id,'withdrawal-paid',id,0,0,-amount,0 FROM withdrawals WHERE status='paid'
 UNION ALL SELECT user_id,'withdrawal-rejected',id,0,0,-amount,amount FROM withdrawals WHERE status='rejected'
 UNION ALL SELECT user_id,ledger_kind,reference,consumption,0,0,income FROM point_sources;
GRANT SELECT ON expected_ledger_entries TO shop_runtime;

CREATE OR REPLACE FUNCTION guard_business_ledger_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w wallets%ROWTYPE; t record;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM expected_ledger_entries e WHERE e.user_id=NEW.user_id AND e.kind=NEW.kind AND e.reference=NEW.reference
   AND (e.spendable_delta,e.sale_frozen_delta,e.withdrawal_frozen_delta,e.withdrawable_delta)=
       (NEW.spendable_delta,NEW.sale_frozen_delta,NEW.withdrawal_frozen_delta,NEW.withdrawable_delta))
 THEN RAISE EXCEPTION 'ledger entry has no matching verified business source'; END IF;
 SELECT * INTO w FROM wallets WHERE user_id=NEW.user_id;
 SELECT coalesce(sum(spendable_delta),0) spendable,coalesce(sum(sale_frozen_delta),0) sale,
  coalesce(sum(withdrawal_frozen_delta),0) withdrawal,coalesce(sum(withdrawable_delta),0) available INTO t FROM ledger WHERE user_id=NEW.user_id;
 IF (w.spendable,w.sale_frozen,w.withdrawal_frozen,w.withdrawable) IS DISTINCT FROM (t.spendable,t.sale,t.withdrawal,t.available)
 THEN RAISE EXCEPTION 'wallet balance does not match immutable ledger'; END IF;
 RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS ledger_business_guard ON ledger;
CREATE CONSTRAINT TRIGGER ledger_business_guard AFTER INSERT ON ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_business_ledger_entry();

CREATE OR REPLACE FUNCTION guard_wallet_ledger_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_wallet wallets%ROWTYPE; totals record;
BEGIN
 SELECT * INTO current_wallet FROM wallets WHERE user_id=NEW.user_id;
 SELECT coalesce(sum(spendable_delta),0) spendable,coalesce(sum(sale_frozen_delta),0) sale,
  coalesce(sum(withdrawal_frozen_delta),0) withdrawal,coalesce(sum(withdrawable_delta),0) available INTO totals FROM ledger WHERE user_id=NEW.user_id;
 IF (current_wallet.spendable,current_wallet.sale_frozen,current_wallet.withdrawal_frozen,current_wallet.withdrawable)
  IS DISTINCT FROM (totals.spendable,totals.sale,totals.withdrawal,totals.available)
 THEN RAISE EXCEPTION 'wallet balance does not match immutable ledger'; END IF;
 RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS wallet_ledger_totals_guard ON wallets;
CREATE CONSTRAINT TRIGGER wallet_ledger_totals_guard AFTER INSERT OR UPDATE ON wallets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_wallet_ledger_totals();

CREATE OR REPLACE FUNCTION guard_reference_ledger_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(WITH expected AS (SELECT * FROM expected_ledger_entries WHERE reference=NEW.id),
 actual AS (SELECT * FROM ledger WHERE reference=NEW.id)
 SELECT 1 FROM expected e FULL JOIN actual l ON e.user_id=l.user_id AND e.kind=l.kind AND e.reference=l.reference
 WHERE l.id IS NULL OR e.user_id IS NULL OR
  (e.spendable_delta,e.sale_frozen_delta,e.withdrawal_frozen_delta,e.withdrawable_delta) IS DISTINCT FROM
  (l.spendable_delta,l.sale_frozen_delta,l.withdrawal_frozen_delta,l.withdrawable_delta))
 THEN RAISE EXCEPTION 'business transaction is missing balanced ledger entries'; END IF;
 RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS orders_ledger_guard ON orders;
CREATE CONSTRAINT TRIGGER orders_ledger_guard AFTER INSERT OR UPDATE ON orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_reference_ledger_totals();
DROP TRIGGER IF EXISTS withdrawals_ledger_guard ON withdrawals;
CREATE CONSTRAINT TRIGGER withdrawals_ledger_guard AFTER INSERT OR UPDATE ON withdrawals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_reference_ledger_totals();
COMMIT;
