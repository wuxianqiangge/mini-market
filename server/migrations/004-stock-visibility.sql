BEGIN;
ALTER TABLE goods ADD COLUMN IF NOT EXISTS off_shelf_reason text NOT NULL DEFAULT '';
UPDATE goods SET off_shelf_reason='manual' WHERE status='off-shelf' AND off_shelf_reason='';
UPDATE goods SET status='off-shelf',off_shelf_reason='out-of-stock' WHERE stock=0 AND status='on-sale';
CREATE OR REPLACE FUNCTION guard_stock_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.stock=0 AND NEW.status='on-sale' THEN NEW.status='off-shelf';NEW.off_shelf_reason='out-of-stock';
 ELSIF NEW.stock>0 AND NEW.status='off-shelf' AND NEW.off_shelf_reason='out-of-stock' THEN NEW.status='on-sale';NEW.off_shelf_reason='';
 ELSIF NEW.status='on-sale' THEN NEW.off_shelf_reason='';
 ELSIF NEW.off_shelf_reason='' THEN NEW.off_shelf_reason='manual';
 END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS goods_stock_visibility ON goods;
CREATE TRIGGER goods_stock_visibility BEFORE INSERT OR UPDATE ON goods FOR EACH ROW EXECUTE FUNCTION guard_stock_visibility();
COMMIT;
