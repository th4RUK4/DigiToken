-- ============================================================================
-- DigiToken PostgreSQL Database Schema & Query Reference
-- ============================================================================

-- 1. Tokens Table
CREATE TABLE IF NOT EXISTS tokens (
  id BIGSERIAL PRIMARY KEY,
  public_id VARCHAR(20) NOT NULL UNIQUE, -- e.g. 'W-001', 'A-015'
  type VARCHAR(10) NOT NULL CHECK (type IN ('walkin', 'online')),
  service VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'serving', 'completed', 'no-show', 'cancelled')),
  counter_number INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  serving_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_tokens_status_created_at ON tokens(status, created_at);
CREATE INDEX IF NOT EXISTS idx_tokens_public_id ON tokens(public_id);

-- 2. Daily Sequence Counter Table (prevents concurrent duplicate numbers)
CREATE TABLE IF NOT EXISTS token_sequences (
  prefix VARCHAR(2) NOT NULL, -- 'W' or 'A'
  current_date DATE NOT NULL DEFAULT CURRENT_DATE,
  last_number INT NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, current_date)
);

-- 3. Notifications Table
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY,
  token_id BIGINT REFERENCES tokens(id) ON DELETE SET NULL,
  token_public_id VARCHAR(20) REFERENCES tokens(public_id) ON DELETE SET NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'browser'
    CHECK (channel IN ('browser', 'email', 'sms', 'whatsapp')),
  message VARCHAR(500) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'delivered'
    CHECK (status IN ('delivered', 'pending', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_token ON notifications(token_public_id);

-- 4. Customer Locations Table
CREATE TABLE IF NOT EXISTS customer_locations (
    id               TEXT             PRIMARY KEY DEFAULT gen_random_uuid()::text,
    token_id         BIGINT           NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    address          TEXT             NOT NULL DEFAULT '',
    lat              DOUBLE PRECISION,
    lng              DOUBLE PRECISION,
    geocode_status   TEXT             NOT NULL DEFAULT 'pending'
                                      CHECK (geocode_status IN ('pending','ok','failed','error')),
    location_token   TEXT             UNIQUE,
    live_lat         DOUBLE PRECISION,
    live_lng         DOUBLE PRECISION,
    live_reported_at TIMESTAMPTZ,
    created_at       TIMESTAMPTZ      NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cust_loc_token_id  ON customer_locations (token_id);
CREATE INDEX IF NOT EXISTS idx_cust_loc_loc_token ON customer_locations (location_token);

-- ============================================================================
-- PRODUCTION OPERATIONAL SQL QUERIES REFERENCE
-- ============================================================================

-- Query 1: Get Active Queue (Waiting & Serving)
-- SELECT public_id, type, service, status, counter_number, created_at
-- FROM tokens
-- WHERE status IN ('waiting', 'serving')
-- ORDER BY (status = 'serving') DESC, created_at ASC;

-- Query 2: Call Next Token (Atomic with Auto-Completion)
-- BEGIN;
-- -- Complete previous token at Counter 1
-- UPDATE tokens
-- SET status = 'completed', completed_at = NOW()
-- WHERE counter_number = 1 AND status = 'serving';
--
-- -- Call the next waiting token
-- UPDATE tokens
-- SET status = 'serving', counter_number = 1, serving_at = NOW()
-- WHERE id = (
--   SELECT id FROM tokens
--   WHERE status = 'waiting'
--   ORDER BY created_at ASC
--   LIMIT 1
--   FOR UPDATE SKIP LOCKED
-- )
-- RETURNING *;
-- COMMIT;

-- Query 3: Cancel Waiting Token
-- UPDATE tokens
-- SET status = 'cancelled'
-- WHERE public_id = $1 AND status = 'waiting'
-- RETURNING *;

-- Query 4: Daily Analytics Summary
-- SELECT
--   COUNT(*) AS total_today,
--   COUNT(*) FILTER (WHERE status = 'waiting') AS waiting_count,
--   COUNT(*) FILTER (WHERE status = 'serving') AS serving_count,
--   COUNT(*) FILTER (WHERE status = 'completed') AS completed_count,
--   COUNT(*) FILTER (WHERE status = 'no-show') AS noshow_count,
--   COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (serving_at - created_at)) / 60) FILTER (WHERE status = 'completed')), 0) AS avg_wait_mins
-- FROM tokens
-- WHERE created_at::DATE = CURRENT_DATE;
