/**
 * db.js — PostgreSQL connection pool for DigiToken.
 *
 * All database access goes through this module.
 * The pool is created once and reused across all requests.
 *
 * Required environment variable:
 *   DATABASE_URL  postgresql://user:password@host:5432/dbname
 *
 * Optional (override individual parts of DATABASE_URL):
 *   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

// Load .env automatically if present (supports `npm start` without --env-file on all Node versions)
try {
  const envRaw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
} catch {
  // .env file is optional when environment variables are set directly
}

if (!process.env.DATABASE_URL && !process.env.PGHOST) {
  throw new Error(
    'DATABASE_URL (or PGHOST/PGUSER/PGPASSWORD/PGDATABASE) must be set. ' +
    'Copy .env.example to .env and fill in your PostgreSQL credentials.'
  );
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Individual env vars (PGHOST, PGPORT, etc.) are picked up automatically
  // by the pg driver when DATABASE_URL is not set.
  ssl: process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : false,
  max: 10,                // maximum pool size
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
});

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

/**
 * Run a parameterised query and return all rows.
 * @param {string} text   SQL query with $1, $2 … placeholders
 * @param {Array}  params Parameter values
 * @returns {Promise<Array>}
 */
async function query(text, params = []) {
  const client = await pool.connect();
  try {
    const result = await client.query(text, params);
    return result.rows;
  } finally {
    client.release();
  }
}

/**
 * Run a parameterised query and return only the first row (or null).
 * @param {string} text
 * @param {Array}  params
 * @returns {Promise<Object|null>}
 */
async function queryOne(text, params = []) {
  const rows = await query(text, params);
  return rows[0] ?? null;
}

/**
 * Run multiple statements inside a single transaction.
 * @param {function(client): Promise<any>} fn  Receives a pg client; return value is forwarded.
 * @returns {Promise<any>}
 */
async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Verify the connection is alive. Used by /api/ready.
 * @returns {Promise<void>}
 */
async function ping() {
  await query('SELECT 1');
}

module.exports = { pool, query, queryOne, transaction, ping };
