BEGIN;
CREATE TABLE IF NOT EXISTS risk_reviews(order_id uuid PRIMARY KEY REFERENCES orders(id),actor text NOT NULL,note text NOT NULL,reviewed_at timestamptz NOT NULL DEFAULT now());
INSERT INTO risk_reviews(order_id,actor,note,reviewed_at) SELECT DISTINCT ON(o.id) o.id,a.actor,coalesce(a.details->>'note','历史审核'),a.created_at FROM platform_audit a JOIN orders o ON a.reference=o.id::text WHERE a.action='risk-reviewed' ORDER BY o.id,a.created_at DESC ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS order_job_failures(order_id uuid PRIMARY KEY REFERENCES orders(id),attempts integer NOT NULL DEFAULT 1,last_code text NOT NULL,retry_at timestamptz NOT NULL DEFAULT now()+interval '2 minutes',updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS order_job_failures_retry ON order_job_failures(retry_at);
GRANT SELECT,INSERT,UPDATE ON risk_reviews TO shop_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON order_job_failures TO shop_runtime;
COMMIT;
