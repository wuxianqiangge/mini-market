BEGIN;
CREATE TABLE IF NOT EXISTS order_reviews (
 id uuid PRIMARY KEY,order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
 buyer_id uuid NOT NULL REFERENCES users(id),seller_id uuid NOT NULL REFERENCES users(id),
 score integer NOT NULL CHECK(score BETWEEN 0 AND 5),text text NOT NULL CHECK(char_length(text)<=50),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),CHECK(buyer_id<>seller_id)
);
CREATE INDEX IF NOT EXISTS order_reviews_merchant_page ON order_reviews(seller_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS review_moderation (
 review_id uuid PRIMARY KEY REFERENCES order_reviews(id),text_hidden boolean NOT NULL DEFAULT false,
 score_valid boolean NOT NULL DEFAULT true,revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS review_moderation_events (
 id bigserial PRIMARY KEY,review_id uuid NOT NULL REFERENCES order_reviews(id),actor text NOT NULL,
 text_hidden boolean NOT NULL,score_valid boolean NOT NULL,reason text NOT NULL CHECK(char_length(reason) BETWEEN 6 AND 1000),
 revision bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(review_id,revision)
);
CREATE TABLE IF NOT EXISTS merchant_review_totals (
 seller_id uuid PRIMARY KEY REFERENCES users(id),review_count bigint NOT NULL DEFAULT 0 CHECK(review_count>=0),
 review_sum bigint NOT NULL DEFAULT 0 CHECK(review_sum>=0),revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS review_score_projection (
 review_id uuid PRIMARY KEY REFERENCES order_reviews(id),included boolean NOT NULL
);
CREATE OR REPLACE FUNCTION guard_review_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE;
BEGIN
 SELECT * INTO o FROM orders WHERE id=NEW.order_id FOR UPDATE;
 IF o.id IS NULL OR o.buyer_id<>NEW.buyer_id OR o.seller_id<>NEW.seller_id OR o.status<>'COMPLETED'
   OR o.dispute_status='open' OR o.risk_hold THEN RAISE EXCEPTION 'review requires eligible completed order';END IF;
 PERFORM id FROM users WHERE id=ANY(ARRAY[o.buyer_id,o.seller_id]) ORDER BY id FOR NO KEY UPDATE;
 IF EXISTS(SELECT 1 FROM users WHERE id=ANY(ARRAY[o.buyer_id,o.seller_id]) AND closed_at IS NOT NULL) THEN RAISE EXCEPTION 'closed account cannot submit review';END IF;
 IF NOT (SELECT reviews_enabled FROM merchant_rules WHERE id=1) THEN RAISE EXCEPTION 'new reviews are paused';END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION apply_review_score(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r order_reviews%ROWTYPE; included_now boolean; included_before boolean;delta integer;
BEGIN
 SELECT * INTO r FROM order_reviews WHERE id=p_id;
 INSERT INTO merchant_review_totals(seller_id) VALUES(r.seller_id) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM merchant_review_totals WHERE seller_id=r.seller_id FOR UPDATE;
 -- Re-read after the shared lock: a moderator may have committed while we waited.
 SELECT score_valid INTO included_now FROM review_moderation WHERE review_id=p_id;
 included_now:=coalesce(included_now,true);
 SELECT included INTO included_before FROM review_score_projection WHERE review_id=p_id FOR UPDATE;
 IF included_before IS NOT NULL AND included_before=included_now THEN RETURN;END IF;
 delta:=included_now::int-coalesce(included_before::int,0);
 UPDATE merchant_review_totals SET review_count=review_count+delta,review_sum=review_sum+delta*r.score,revision=revision+1 WHERE seller_id=r.seller_id;
 INSERT INTO review_score_projection VALUES(p_id,included_now) ON CONFLICT(review_id) DO UPDATE SET included=excluded.included;
END $$;
CREATE OR REPLACE FUNCTION project_review_score() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='order_reviews' THEN
   INSERT INTO review_moderation(review_id) VALUES(NEW.id);
   PERFORM apply_review_score(NEW.id);
 ELSE PERFORM apply_review_score(NEW.review_id);END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_review_moderation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.review_id<>OLD.review_id OR NEW.revision<>OLD.revision+1 OR NOT EXISTS(
   SELECT 1 FROM review_moderation_events WHERE review_id=OLD.review_id AND revision=NEW.revision
   AND text_hidden=NEW.text_hidden AND score_valid=NEW.score_valid
   AND actor=current_setting('market.review_actor',true)) THEN RAISE EXCEPTION 'audited review moderation required';END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS review_source ON order_reviews;
CREATE TRIGGER review_source BEFORE INSERT ON order_reviews FOR EACH ROW EXECUTE FUNCTION guard_review_source();
DROP TRIGGER IF EXISTS review_original_immutable ON order_reviews;
CREATE TRIGGER review_original_immutable BEFORE UPDATE OR DELETE ON order_reviews FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
DROP TRIGGER IF EXISTS review_events_immutable ON review_moderation_events;
CREATE TRIGGER review_events_immutable BEFORE UPDATE OR DELETE ON review_moderation_events FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
DROP TRIGGER IF EXISTS review_created ON order_reviews;
CREATE TRIGGER review_created AFTER INSERT ON order_reviews FOR EACH ROW EXECUTE FUNCTION project_review_score();
DROP TRIGGER IF EXISTS review_moderation_guard ON review_moderation;
CREATE TRIGGER review_moderation_guard BEFORE UPDATE ON review_moderation FOR EACH ROW EXECUTE FUNCTION guard_review_moderation();
DROP TRIGGER IF EXISTS review_score_changed ON review_moderation;
CREATE TRIGGER review_score_changed AFTER UPDATE ON review_moderation FOR EACH ROW EXECUTE FUNCTION project_review_score();
GRANT SELECT,INSERT ON order_reviews,review_moderation_events TO shop_runtime;
GRANT SELECT,INSERT,UPDATE ON review_moderation,merchant_review_totals,review_score_projection TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE review_moderation_events_id_seq TO shop_runtime;
COMMIT;
