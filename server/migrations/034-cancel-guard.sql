BEGIN;
CREATE TABLE IF NOT EXISTS purchase_cancel_state (
 user_id uuid PRIMARY KEY REFERENCES users(id),
 consecutive integer NOT NULL DEFAULT 0 CHECK(consecutive>=0),
 window_started_at timestamptz,
 last_cancel_at timestamptz,
 blocked_until timestamptz,
 recent_cancels timestamptz[] NOT NULL DEFAULT '{}',
 CHECK((consecutive=0 AND window_started_at IS NULL AND last_cancel_at IS NULL) OR
       (consecutive>0 AND window_started_at IS NOT NULL AND last_cancel_at IS NOT NULL))
);
ALTER TABLE purchase_cancel_state ADD COLUMN IF NOT EXISTS recent_cancels timestamptz[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='purchase_cancel_state'::regclass AND conname='purchase_cancel_state_recent_cancels_check') THEN
  ALTER TABLE purchase_cancel_state ADD CONSTRAINT purchase_cancel_state_recent_cancels_check CHECK(cardinality(recent_cancels)<=100 AND array_position(recent_cancels,NULL) IS NULL);
 END IF;
END $$;
GRANT SELECT,INSERT,UPDATE ON purchase_cancel_state TO shop_runtime;
COMMIT;
