BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
CREATE TABLE IF NOT EXISTS ledger_balance_snapshots (
 ledger_id bigint PRIMARY KEY REFERENCES ledger(id),
 before_values jsonb NOT NULL,after_values jsonb NOT NULL,
 historical boolean NOT NULL DEFAULT false,
 CHECK(jsonb_array_length(before_values)=4 AND jsonb_array_length(after_values)=4)
);
GRANT SELECT,INSERT ON ledger_balance_snapshots TO shop_runtime;
CREATE OR REPLACE FUNCTION capture_ledger_balances() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w wallets%ROWTYPE;
BEGIN
 SELECT * INTO STRICT w FROM wallets WHERE user_id=NEW.user_id;
 INSERT INTO ledger_balance_snapshots(ledger_id,before_values,after_values) VALUES(NEW.id,
 jsonb_build_array((w.spendable-NEW.spendable_delta)::text,(w.sale_frozen-NEW.sale_frozen_delta)::text,(w.withdrawal_frozen-NEW.withdrawal_frozen_delta)::text,(w.withdrawable-NEW.withdrawable_delta)::text),
 jsonb_build_array(w.spendable::text,w.sale_frozen::text,w.withdrawal_frozen::text,w.withdrawable::text));
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS ledger_balance_capture ON ledger;
CREATE TRIGGER ledger_balance_capture AFTER INSERT ON ledger FOR EACH ROW EXECUTE FUNCTION capture_ledger_balances();
-- Historical rows are reconstructed from the immutable, per-wallet serialized ledger.
-- The original ledger and balances are never updated.
INSERT INTO ledger_balance_snapshots(ledger_id,before_values,after_values,historical)
SELECT id,jsonb_build_array((s-spendable_delta)::text,(f-sale_frozen_delta)::text,(w-withdrawal_frozen_delta)::text,(i-withdrawable_delta)::text),
 jsonb_build_array(s::text,f::text,w::text,i::text),true
FROM(SELECT l.*,
 sum(spendable_delta) OVER seq s,sum(sale_frozen_delta) OVER seq f,
 sum(withdrawal_frozen_delta) OVER seq w,sum(withdrawable_delta) OVER seq i
 FROM ledger l WINDOW seq AS(PARTITION BY user_id ORDER BY id ROWS UNBOUNDED PRECEDING)) history
ON CONFLICT(ledger_id) DO NOTHING;
DROP TRIGGER IF EXISTS ledger_balances_immutable ON ledger_balance_snapshots;
CREATE TRIGGER ledger_balances_immutable BEFORE UPDATE OR DELETE ON ledger_balance_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
COMMIT;
