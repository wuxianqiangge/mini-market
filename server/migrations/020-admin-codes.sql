ALTER TABLE goods ADD COLUMN IF NOT EXISTS public_no bigserial;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS public_no bigserial;
CREATE UNIQUE INDEX IF NOT EXISTS goods_public_no ON goods(public_no);
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_public_no ON withdrawals(public_no);
GRANT USAGE,SELECT ON SEQUENCE goods_public_no_seq,withdrawals_public_no_seq TO shop_runtime;
DROP TRIGGER IF EXISTS goods_public_number_immutable ON goods;
CREATE TRIGGER goods_public_number_immutable BEFORE UPDATE ON goods FOR EACH ROW EXECUTE FUNCTION protect_public_number();
DROP TRIGGER IF EXISTS withdrawals_public_number_immutable ON withdrawals;
CREATE TRIGGER withdrawals_public_number_immutable BEFORE UPDATE ON withdrawals FOR EACH ROW EXECUTE FUNCTION protect_public_number();
