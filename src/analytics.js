// Private usage analytics for the operator dashboard.
//
// Privacy model: a visitor is identified only by an HMAC of their address
// scoped to one UTC day. The day is part of the key, so two days' hashes
// cannot be linked. Raw addresses are never logged or stored. Rows are
// aggregate counts plus the day-scoped hashes, and hashes are deleted after
// the retention window.
//
// Storage: Turso (libSQL). Set TURSO_DATABASE_URL / TURSO_AUTH_TOKEN in
// production. With neither set, a local libSQL file is used so the dashboard
// works out of the box in development.

import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { getSecret } from './secret.js';

const RETENTION_DAYS = 40;

function boolEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
}

function envValue(...names) {
  for (const name of names) {
    const v = process.env[name];
    if (v !== undefined && v !== '') return v;
  }
  return '';
}

export function analyticsEnabled() {
  return boolEnv('F1_ANALYTICS', true);
}

const REMOTE_URL = envValue('TURSO_DATABASE_URL');
const AUTH_TOKEN = envValue('TURSO_AUTH_TOKEN');
const LOCAL_FILE = envValue('F1_ANALYTICS_DB')
  || path.join(process.cwd(), 'data', 'analytics.db');

const DB_URL = REMOTE_URL
  || `file:${path.resolve(LOCAL_FILE).replace(/\\/g, '/')}`;

export const DB_LABEL = REMOTE_URL ? 'Turso (remote)' : 'libSQL (local file)';

// A dedicated salt keeps analytics hashes independent from the harvest
// encryption key. F1_ANALYTICS_SECRET is optional; the instance secret is a
// safe fallback because the day is mixed into every hash.
const ANALYTICS_SECRET = envValue('F1_ANALYTICS_SECRET')
  || crypto.createHmac('sha256', getSecret()).update('f1-analytics-v1').digest('hex');

// ── pure helpers (exported for tests) ────────────────────────────────────

/** UTC calendar day key, e.g. 2026-12-02. */
export function utcDay(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Shift a day key by whole days (UTC). */
export function shiftDay(day, delta) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * Day-scoped one-way visitor id. The key itself is derived from the salt and
 * the day, so hashes from different days cannot be joined.
 */
export function visitorHash(day, identity, secret = ANALYTICS_SECRET) {
  const key = crypto.createHmac('sha256', secret).update(`day:${day}`).digest();
  return crypto.createHmac('sha256', key)
    .update(String(identity))
    .digest('base64url');
}

/**
 * Build a dense daily series from sparse rows. Days without a row are zero,
 * which keeps the chart honest instead of collapsing idle days.
 */
export function buildSeries(rows, from, to, fields = ['uniques']) {
  const byDay = new Map((rows || []).map((r) => [r.day, r]));
  const out = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const row = byDay.get(day);
    const point = { date: day };
    for (const field of fields) point[field] = Number(row?.[field]) || 0;
    out.push(point);
  }
  return out;
}

export function changePct(current, previous) {
  if (!previous) return current > 0 ? null : 0; // null = "new", rendered as an em dash
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/**
 * Summarise a window from daily rows. `rows` is the broad addon-visitor table;
 * `streamRows` is the playable-stream table. Both totals are sums of daily
 * uniques — the only defensible aggregate when identity is day-scoped.
 */
export function summarise(
  rows,
  { days = 30, today = utcDay() } = {},
  streamRows = [],
) {
  const to = today;
  const from = shiftDay(today, -(days - 1));
  const prevTo = shiftDay(from, -1);
  const prevFrom = shiftDay(prevTo, -(days - 1));

  const allSeries = buildSeries(rows, from, to);
  const prevAllSeries = buildSeries(rows, prevFrom, prevTo);
  const streamSeries = buildSeries(streamRows, from, to, ['uniques', 'requests', 'empty']);
  const prevStreamSeries = buildSeries(
    streamRows, prevFrom, prevTo, ['uniques', 'requests', 'empty'],
  );

  // The chart reads the stream series, while the ledger keeps the wider
  // "touched the addon" count beside it.
  const series = allSeries.map((point, i) => ({
    date: point.date,
    uniques: point.uniques,
    streamUniques: streamSeries[i].uniques,
    streamRequests: streamSeries[i].requests,
    streamEmpty: streamSeries[i].empty,
  }));

  const sum = (list, field = 'uniques') => list.reduce(
    (n, x) => n + (Number(x[field]) || 0), 0,
  );
  const windowUniques = sum(allSeries);
  const previousUniques = sum(prevAllSeries);
  const streamUniques = sum(streamSeries);
  const previousStreamUniques = sum(prevStreamSeries);
  const streamRequests = sum(streamSeries, 'requests');
  const streamEmpty = sum(streamSeries, 'empty');

  const peakOf = (list, field = 'uniques', fallback = from) => list.reduce(
    (best, x) => (x[field] > best[field] ? x : best),
    { date: fallback, [field]: 0 },
  );
  const allPeak = peakOf(allSeries);
  const streamPeak = peakOf(streamSeries);
  const pick = (day) => series.find((x) => x.date === day)
    ?? { date: day, uniques: 0, streamUniques: 0, streamRequests: 0, streamEmpty: 0 };

  return {
    timezone: 'UTC',
    range: { days, from, to },
    active: {
      // Sum of each day's uniques, not a deduplicated person count. Named for
      // what it actually measures (the API and the dashboard both say so).
      visitorDays: windowUniques,
      previous: previousUniques,
      changePct: changePct(windowUniques, previousUniques),
      average: Math.round((windowUniques / days) * 10) / 10,
      peak: { date: allPeak.date, uniques: allPeak.uniques },
    },
    stream: {
      // A stream visitor is a person who received at least one playable feed
      // that day. Requests include zero-result lists, so the empty rate shows
      // when the addon was reached but had nothing playable to return.
      visitorDays: streamUniques,
      previous: previousStreamUniques,
      changePct: changePct(streamUniques, previousStreamUniques),
      average: Math.round((streamUniques / days) * 10) / 10,
      peak: { date: streamPeak.date, uniques: streamPeak.uniques },
      requests: streamRequests,
      empty: streamEmpty,
      emptyPct: streamRequests
        ? Math.round((streamEmpty / streamRequests) * 1000) / 10
        : 0,
    },
    today: pick(today),
    yesterday: pick(shiftDay(today, -1)),
    series,
  };
}

// ── storage ──────────────────────────────────────────────────────────────

let client = null;
let createClient = null;
let readyPromise = null;
let unavailableUntil = 0;
let lastError = '';
let lastNoticeAt = 0;
let lastRetentionDay = '';
let tail = Promise.resolve();

const seen = new Map(); // in-process dedupe so polling clients cost one write

// Loaded lazily so a platform without the libSQL native binding fails only the
// dashboard, never the addon's startup or stream serving. Remote Turso uses the
// HTTP-only entry point, so production never needs the native SQLite binding.
async function getClient() {
  if (!client) {
    if (!createClient) {
      const mod = REMOTE_URL
        ? await import('@libsql/client/http')
        : await import('@libsql/client');
      createClient = mod.createClient;
    }
    client = createClient({ url: DB_URL, authToken: AUTH_TOKEN || undefined });
  }
  return client;
}

function noteError(e) {
  lastError = e?.message ?? String(e);
  const now = Date.now();
  if (now - lastNoticeAt > 60_000) {
    lastNoticeAt = now;
    console.error(`[analytics] ${lastError}`);
  }
  unavailableUntil = now + 60_000;
}

async function init() {
  if (!REMOTE_URL) {
    // libSQL will not create the parent directory for a `file:` database; the
    // default data/ directory does not exist on a fresh clone.
    mkdirSync(path.dirname(path.resolve(LOCAL_FILE)), { recursive: true });
  }
  const db = await getClient();
  await db.batch([
    `CREATE TABLE IF NOT EXISTS analytics_daily (
       day     TEXT PRIMARY KEY,
       uniques INTEGER NOT NULL DEFAULT 0
     )`,
    `CREATE TABLE IF NOT EXISTS analytics_visitors (
       day     TEXT NOT NULL,
       visitor TEXT NOT NULL,
       PRIMARY KEY (day, visitor)
     )`,
    'CREATE INDEX IF NOT EXISTS analytics_visitors_day ON analytics_visitors(day)',
    `CREATE TABLE IF NOT EXISTS analytics_stream_daily (
       day      TEXT PRIMARY KEY,
       uniques  INTEGER NOT NULL DEFAULT 0,
       requests INTEGER NOT NULL DEFAULT 0,
       empty    INTEGER NOT NULL DEFAULT 0
     )`,
    `CREATE TABLE IF NOT EXISTS analytics_stream_visitors (
       day     TEXT NOT NULL,
       visitor TEXT NOT NULL,
       PRIMARY KEY (day, visitor)
     )`,
    'CREATE INDEX IF NOT EXISTS analytics_stream_visitors_day ON analytics_stream_visitors(day)',
  ], 'write');
  lastError = '';
  return db;
}

function ready() {
  if (Date.now() < unavailableUntil) return Promise.reject(new Error(lastError || 'analytics unavailable'));
  if (!readyPromise) {
    readyPromise = init().catch((e) => {
      readyPromise = null;
      noteError(e);
      throw e;
    });
  }
  return readyPromise;
}

/** Writes are serialised so overlapping requests cannot contend. */
function enqueue(task) {
  tail = tail.then(task).catch((e) => noteError(e));
  return tail;
}

async function purgeOldVisitors(day) {
  if (day === lastRetentionDay) return;
  const db = await getClient();
  const cutoff = shiftDay(day, -RETENTION_DAYS);
  await db.batch([
    { sql: 'DELETE FROM analytics_visitors WHERE day < ?', args: [cutoff] },
    { sql: 'DELETE FROM analytics_stream_visitors WHERE day < ?', args: [cutoff] },
  ], 'write');
  lastRetentionDay = day;
}

async function writeVisit(day, visitor, now) {
  await ready();
  const db = await getClient();
  const tx = await db.transaction('write');
  try {
    await tx.execute({
      sql: 'INSERT OR IGNORE INTO analytics_daily (day, uniques) VALUES (?, 0)',
      args: [day],
    });
    const inserted = await tx.execute({
      sql: 'INSERT OR IGNORE INTO analytics_visitors (day, visitor) VALUES (?, ?)',
      args: [day, visitor],
    });
    if (inserted.rowsAffected > 0) {
      await tx.execute({
        sql: 'UPDATE analytics_daily SET uniques = uniques + 1 WHERE day = ?',
        args: [day],
      });
    }
    await tx.commit();
    lastError = '';
  } catch (e) {
    try { await tx.rollback(); } catch { /* transaction already closed */ }
    throw e;
  }
  await purgeOldVisitors(day).catch((e) => {
    // Retention is housekeeping: a failure there must not mark the storage
    // unhealthy or drop the visit that was just committed.
    console.error(`[analytics] retention: ${e?.message ?? e}`);
  });
  return now;
}

async function writeStreamRequest(day, visitor, hasStreams, now) {
  await ready();
  const db = await getClient();
  const tx = await db.transaction('write');
  try {
    await tx.execute({
      sql: `INSERT OR IGNORE INTO analytics_stream_daily (day, uniques, requests, empty)
            VALUES (?, 0, 0, 0)`,
      args: [day],
    });
    await tx.execute({
      sql: 'UPDATE analytics_stream_daily SET requests = requests + 1, empty = empty + ? WHERE day = ?',
      args: [hasStreams ? 0 : 1, day],
    });
    if (hasStreams) {
      const inserted = await tx.execute({
        sql: 'INSERT OR IGNORE INTO analytics_stream_visitors (day, visitor) VALUES (?, ?)',
        args: [day, visitor],
      });
      if (inserted.rowsAffected > 0) {
        await tx.execute({
          sql: 'UPDATE analytics_stream_daily SET uniques = uniques + 1 WHERE day = ?',
          args: [day],
        });
      }
    }
    await tx.commit();
    lastError = '';
  } catch (e) {
    try { await tx.rollback(); } catch { /* transaction already closed */ }
    throw e;
  }
  await purgeOldVisitors(day).catch((e) => {
    console.error(`[analytics] retention: ${e?.message ?? e}`);
  });
  return now;
}

/**
 * Record one request for a visitor. Synchronous and never throws: analytics
 * must not be able to fail or delay an addon response.
 */
export function recordVisit(identity, now = Date.now()) {
  if (!analyticsEnabled() || !identity) return;
  const day = utcDay(now);
  let hash;
  try {
    hash = visitorHash(day, identity);
  } catch (e) {
    noteError(e);
    return;
  }
  const key = `${day}|${hash}`;
  if (seen.has(key)) return;
  seen.set(key, now);
  if (seen.size > 20_000) {
    const cutoff = now - 36 * 3600e3;
    for (const [k, t] of seen) if (t < cutoff) seen.delete(k);
    if (seen.size > 50_000) seen.clear();
  }
  enqueue(() => writeVisit(day, hash, now));
}

/**
 * Record a stream-list request. `hasStreams` is true only when the response
 * contained at least one playable feed, so a zero-result list is counted as a
 * request but never as a stream visitor.
 */
export function recordStreamRequest(identity, { hasStreams = false, now = Date.now() } = {}) {
  if (!analyticsEnabled() || !identity) return;
  const day = utcDay(now);
  let hash;
  try {
    hash = visitorHash(day, identity);
  } catch (e) {
    noteError(e);
    return;
  }
  // Every request increments the counters; the visitor insert is idempotent.
  enqueue(() => writeStreamRequest(day, hash, Boolean(hasStreams), now));
}

/** Resolve once all queued writes have been attempted. Used by tests/shutdown. */
export function flushAnalytics() {
  return tail;
}

export async function analyticsSummary({ days = 30, today = utcDay() } = {}) {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days) || 30));
  const from = shiftDay(today, -(safeDays - 1));
  const prevFrom = shiftDay(from, -safeDays);
  try {
    await ready();
    const db = await getClient();
    const res = await db.execute({
      sql: `SELECT day, uniques FROM analytics_daily
            WHERE day >= ? AND day <= ?
            ORDER BY day ASC`,
      args: [prevFrom, today],
    });
    const streamRes = await db.execute({
      sql: `SELECT day, uniques, requests, empty FROM analytics_stream_daily
            WHERE day >= ? AND day <= ?
            ORDER BY day ASC`,
      args: [prevFrom, today],
    });
    lastError = '';
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      storage: DB_LABEL,
      ...summarise(res.rows, { days: safeDays, today }, streamRes.rows),
    };
  } catch (e) {
    return {
      ok: false,
      generatedAt: new Date().toISOString(),
      storage: DB_LABEL,
      error: 'analytics storage unavailable',
      ...summarise([], { days: safeDays, today }),
    };
  }
}

export function analyticsStatus() {
  return {
    enabled: analyticsEnabled(),
    storage: DB_LABEL,
    ready: Boolean(readyPromise) && !lastError,
    // /debug is public; the raw driver error can embed connection details, so
    // it stays in the server log (printed at most once a minute).
    error: lastError ? 'storage unavailable (see server log)' : null,
    retentionDays: RETENTION_DAYS,
  };
}
