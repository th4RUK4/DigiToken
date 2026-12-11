-- Canonical schema: data/schema.sql
-- Initialize or migrate databases with:
--   psql "$DATABASE_URL" -f data/schema.sql
-- This file is kept as a query reference; do not use it to create the schema.

-- Active queue
-- SELECT id, type, service, status, counter, created_at
-- FROM tokens
-- WHERE status IN ('waiting', 'serving', 'scheduled')
-- ORDER BY created_at;

-- Call the next compatible waiting token
-- UPDATE tokens
-- SET status = 'serving', counter = '1'
-- WHERE id = (
--   SELECT id FROM tokens
--   WHERE status = 'waiting'
--   ORDER BY created_at
--   LIMIT 1
--   FOR UPDATE SKIP LOCKED
-- )
-- RETURNING *;

-- Cancel a waiting token (application requests also verify its private key)
-- UPDATE tokens
-- SET status = 'cancelled'
-- WHERE id = $1 AND status = 'waiting'
-- RETURNING *;

-- Daily queue summary
-- SELECT
--   COUNT(*) AS total_today,
--   COUNT(*) FILTER (WHERE status = 'waiting') AS waiting_count,
--   COUNT(*) FILTER (WHERE status = 'serving') AS serving_count,
--   COUNT(*) FILTER (WHERE status = 'completed') AS completed_count,
--   COUNT(*) FILTER (WHERE status = 'no-show') AS noshow_count
-- FROM tokens
-- WHERE created_at::DATE = CURRENT_DATE;
