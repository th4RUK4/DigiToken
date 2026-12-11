-- DigiToken PostgreSQL Schema
-- Run once against your database:
--   psql $DATABASE_URL -f data/schema.sql

CREATE TABLE IF NOT EXISTS tokens (
    id          TEXT        PRIMARY KEY,
    type        TEXT        NOT NULL CHECK (type IN ('walkin', 'online')),
    service     TEXT        NOT NULL,
    status      TEXT        NOT NULL DEFAULT 'waiting'
                            CHECK (status IN ('waiting', 'serving', 'completed', 'no-show', 'cancelled', 'scheduled')),
    counter     TEXT,
    time        TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata    JSONB       NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS app_state (
    key         TEXT        PRIMARY KEY,
    value       JSONB       NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS notifications (
    id          TEXT        PRIMARY KEY,
    token_id    TEXT        REFERENCES tokens (id) ON DELETE SET NULL,
    channel     TEXT        NOT NULL DEFAULT 'browser'
                            CHECK (channel IN ('browser', 'email', 'sms', 'whatsapp')),
    message     TEXT        NOT NULL,
    status      TEXT        NOT NULL DEFAULT 'delivered',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tokens_status     ON tokens       (status);
CREATE INDEX IF NOT EXISTS idx_tokens_created    ON tokens       (created_at);
CREATE INDEX IF NOT EXISTS idx_notifs_token_id   ON notifications (token_id);
CREATE INDEX IF NOT EXISTS idx_notifs_created    ON notifications (created_at DESC);

CREATE TABLE IF NOT EXISTS customer_locations (
    id               TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
    token_id         TEXT        NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    address          TEXT        NOT NULL DEFAULT '',
    lat              DOUBLE PRECISION,
    lng              DOUBLE PRECISION,
    geocode_status   TEXT        NOT NULL DEFAULT 'pending'
                                 CHECK (geocode_status IN ('pending','ok','failed','error')),
    location_token   TEXT        UNIQUE,
    live_lat         DOUBLE PRECISION,
    live_lng         DOUBLE PRECISION,
    live_reported_at TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cust_loc_token_id  ON customer_locations (token_id);
CREATE INDEX IF NOT EXISTS idx_cust_loc_loc_token ON customer_locations (location_token);
