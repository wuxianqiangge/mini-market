BEGIN;
CREATE TABLE IF NOT EXISTS merchant_rank_generations (
 id bigserial PRIMARY KEY,status text NOT NULL CHECK(status IN ('building','ready','retiring')),
 policy_revision bigint NOT NULL,policy jsonb NOT NULL,as_of timestamptz NOT NULL DEFAULT clock_timestamp(),
 cursor_id uuid,published_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_merchant_rank_build ON merchant_rank_generations((status)) WHERE status='building';
CREATE INDEX IF NOT EXISTS merchant_rank_ready ON merchant_rank_generations(id DESC) WHERE status='ready';
CREATE TABLE IF NOT EXISTS merchant_rank_entries (
 generation bigint NOT NULL REFERENCES merchant_rank_generations(id),seller_id uuid NOT NULL REFERENCES users(id),
 score integer NOT NULL CHECK(score BETWEEN 0 AND 10000),rating_score integer NOT NULL,speed_score integer NOT NULL,
 review_count bigint NOT NULL,review_sum bigint NOT NULL,ship_count bigint NOT NULL,ship_ms numeric(30,0) NOT NULL,
 PRIMARY KEY(generation,seller_id)
);
CREATE INDEX IF NOT EXISTS merchant_rank_scores ON merchant_rank_entries(generation,score DESC,seller_id);
CREATE INDEX IF NOT EXISTS merchant_risk_orders ON orders(seller_id) WHERE risk_hold;
GRANT SELECT,INSERT,UPDATE,DELETE ON merchant_rank_generations,merchant_rank_entries TO shop_runtime;
GRANT USAGE,SELECT ON SEQUENCE merchant_rank_generations_id_seq TO shop_runtime;
COMMIT;
