BEGIN;
-- Sales can complete, a seller can replenish 99 units, then a completed sale
-- can be refunded. Keep every returned unit off shelf instead of rolling back
-- an already verified refund or silently dropping stock with LEAST(...,99).
-- Publication/edit APIs still limit a sellable listing to 99 units.
ALTER TABLE goods DROP CONSTRAINT IF EXISTS goods_stock_check;
ALTER TABLE goods ADD CONSTRAINT goods_stock_check CHECK(stock>=0 AND (status='off-shelf' OR stock<=99));
COMMIT;
