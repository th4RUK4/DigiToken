/**
 * scripts/migrate-json-to-pg.js
 *
 * One-time migration: seeds PostgreSQL from the existing data/store.json.
 *
 * Usage (after filling in .env):
 *   node --env-file=.env scripts/migrate-json-to-pg.js
 *
 * Safe to run multiple times — uses INSERT ... ON CONFLICT DO NOTHING.
 */

'use strict';

const path = require('node:path');
const fs   = require('node:fs');
const { transaction } = require('../db');

const STORE_PATH = process.env.STORE_PATH || path.join(__dirname, '..', 'data', 'store.json');

async function main() {
  console.log(`Reading store from: ${STORE_PATH}`);
  const raw   = fs.readFileSync(STORE_PATH, 'utf8');
  const store = JSON.parse(raw);

  const tokens        = Array.isArray(store.tokens)        ? store.tokens        : [];
  const notifications = Array.isArray(store.notifications) ? store.notifications : [];

  console.log(`Found ${tokens.length} tokens and ${notifications.length} notifications.`);

  await transaction(async (client) => {
    // Tokens
    for (const t of tokens) {
      await client.query(
        `INSERT INTO tokens (id, type, service, status, counter, time, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          t.id,
          t.type    || 'online',
          t.service || 'General',
          t.status  || 'waiting',
          t.counter ?? null,
          t.time    ?? null,
          t.createdAt ?? t.created_at ?? new Date().toISOString()
        ]
      );
    }

    // Notifications (insert after tokens so the FK is satisfied)
    for (const n of notifications) {
      await client.query(
        `INSERT INTO notifications (id, token_id, channel, message, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          n.id,
          n.tokenId   ?? n.token_id ?? null,
          n.channel   || 'browser',
          n.message   || '',
          n.status    || 'delivered',
          n.createdAt ?? n.created_at ?? new Date().toISOString()
        ]
      );
    }
  });

  console.log('Migration complete.');
  process.exit(0);
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
