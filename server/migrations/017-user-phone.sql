ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_ciphertext text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_masked text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

-- A committed claim precedes the external request, including failed/unknown requests.
-- Never recycle these hashes: this also blocks replay with provider test doubles.
CREATE TABLE IF NOT EXISTS phone_authorization_codes (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES users(id),
  consumed_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON phone_authorization_codes TO shop_runtime;
