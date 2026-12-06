// Background harvester: discovers public Xtream portals, verifies them, scans
// their live channels for F1 feeds, and probes each feed. This is the part that
// makes the addon work without the user supplying an IPTV account.
//
// It mirrors VyseTV's flow:
//   catalog (Cloud Vault / Reddit) -> verify portals -> get_live_streams ->
//   hardcoded-channel keyword filter -> liveness sniffing -> cache.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog, shuffle } from './catalog/index.js';
import { verifyPortal, getLiveStreams, streamUrl } from './portals.js';
import { getSecret } from './secret.js';
import {
  isF1Channel, channelPriority, languageOf, tagsOf, probeStream, mapLimited,
} from './matching.js';
import { isRecentlyVerified, probeFeed } from './playback-health.js';

function intEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function boolEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
}

const CONFIG = {
  targetPortals: intEnv('F1_TARGET_PORTALS', 10),
  maxVerify: intEnv('F1_MAX_VERIFY', 500),
  maxPerPortal: intEnv('F1_MAX_PER_PORTAL', 15),
  refreshMs: intEnv('F1_REFRESH_MS', 5 * 60 * 1000),
  verifyConcurrency: intEnv('F1_VERIFY_CONCURRENCY', 8),
  probeConcurrency: intEnv('F1_PROBE_CONCURRENCY', 24),
  probe: boolEnv('F1_PROBE', true),
  reddit: boolEnv('F1_REDDIT', false),
  file: process.env.F1_HARVEST_FILE || path.join(process.cwd(), 'data', 'harvest.json'),
};

// v2 changed probe semantics: 401/429 is "busy" (unknown), and an unprobed
// feed is no longer assumed alive. Old caches must not be trusted.
const STATE_VERSION = 3;
const DEAD_RECHECK_MS = 15 * 60 * 1000;

const EMPTY_STATE = () => ({
  version: STATE_VERSION,
  updatedAt: 0,
  lastAttemptAt: 0,
  startedAt: 0,
  running: false,
  lastError: null,
  catalogSize: 0,
  stats: {
    portalsTried: 0,
    portalsAlive: 0,
    channelsScanned: 0,
    hitsFound: 0,
    hitsAlive: 0,
  },
  portals: [],
  hits: [],
});

// Portal credentials (and the stream URLs that embed them) must survive a
// restart so cached feeds keep working, but they must not sit on disk in plain
// text. The state file is encrypted with a key derived from the instance
// secret (env vars / the 0600 secret file).
const STATE_KEY = crypto.createHash('sha256')
  .update(`f1-harvest:${getSecret()}`)
  .digest();

/** Encrypt the serialised harvest state for storage. Exported for tests. */
export function encryptState(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', STATE_KEY, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: body.toString('base64'),
  });
}

let loadedLegacyPlaintext = false;
let loadedOldState = false;

/** Decrypt a stored harvest state; legacy plaintext files are returned as-is. */
export function decryptState(raw) {
  const parsed = JSON.parse(raw);
  if (parsed?.v !== 1) {
    loadedLegacyPlaintext = true;
    return parsed;
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    STATE_KEY,
    Buffer.from(parsed.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
  return JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final(),
  ]).toString('utf8'));
}

/**
 * Bring a stored cache up to the current probe semantics.
 *
 * Before v2, 401/429 was stored as `alive: false` and every unprobed sibling
 * on a single-slot account was stored as `alive: true`. Both claims are wrong:
 * one hid valid channels, the other promised untested ones. Loaded feeds start
 * as unknown so the next scan decides.
 */
export function migrateState(parsed) {
  const version = Number(parsed?.version) || 0;
  const old = version < STATE_VERSION;
  const sourceHits = Array.isArray(parsed?.hits) ? parsed.hits : [];
  const hits = old
    ? sourceHits.map((h) => ({ ...h, alive: null, probedAt: null }))
    : sourceHits;
  // The top-level counters are derived from hits; keep the admin stats honest
  // too, otherwise /debug keeps reporting the pre-upgrade alive count.
  const stats = old && parsed?.stats
    ? {
      ...parsed.stats,
      hitsFound: hits.length,
      hitsAlive: hits.filter((h) => h.alive === true).length,
    }
    : parsed?.stats;
  return {
    ...parsed,
    version: STATE_VERSION,
    hits,
    ...(stats ? { stats } : {}),
  };
}

function loadState() {
  try {
    const raw = fs.readFileSync(CONFIG.file, 'utf8');
    const parsed = decryptState(raw);
    if ((Number(parsed?.version) || 0) < STATE_VERSION) loadedOldState = true;
    const migrated = migrateState(parsed);
    const base = EMPTY_STATE();
    return {
      ...base,
      ...migrated,
      running: false,
      stats: { ...base.stats, ...(migrated.stats ?? {}) },
      portals: Array.isArray(migrated.portals) ? migrated.portals : [],
      hits: Array.isArray(migrated.hits) ? migrated.hits : [],
    };
  } catch {
    // Missing, unreadable or undecryptable (secret rotated) → cold start.
    return EMPTY_STATE();
  }
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(CONFIG.file), { recursive: true });
    const tmp = `${CONFIG.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encryptState(state), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, CONFIG.file);
  } catch (e) {
    // A read-only filesystem should not take the addon down.
    console.error(`[harvest] could not save state: ${e.message}`);
  }
}

/** Persist the shared harvest state after a rolling health update. */
export function saveHarvestState() {
  saveState();
}

let state = loadState();
let running = null;
// Persist legacy plaintext migration and the v1 → v2 flag reset immediately.
if (loadedLegacyPlaintext || loadedOldState) saveState();

function dedupePortals(portals) {
  const seen = new Set();
  const out = [];
  for (const p of portals) {
    const key = `${p.url}|${p.username}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/**
 * Parse an account's `max_connections` value.
 *
 * Missing or invalid defaults to 1 (the safe assumption for free portals).
 * `0` means unlimited on panels that use it that way, so it must not be
 * treated as a single-slot account.
 */
export function connectionLimit(portal) {
  const raw = portal?.maxConnections;
  if (raw === undefined || raw === null || raw === '') return 1;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 1;
}

/**
 * Probe a portal's feeds without taking its last connection away from a
 * viewer.
 *
 * `max_connections=1` accounts are the norm on free portals. Opening every F1
 * feed to test it keeps that single slot busy for minutes and makes playback
 * answer 401 until the portal times the stale session out. One healthy feed is
 * enough to certify the account; the rest of its line-up shares the same slot.
 * A 401/429 means "busy", so it is recorded as unknown, never as dead.
 */
export async function probePortal(portal, hits, previousAlive) {
  // Never inherit `alive: true` from an older scan: only the feeds probed in
  // this pass are verified. A recent dead result is reused briefly, then
  // re-probed; everything else is unknown. This also avoids the old v1 cache
  // (which stored 401 as dead) hiding a feed forever.
  const unprobed = (h) => {
    const previous = previousAlive.get(h.url);
    if (!previous) return { alive: null, probedAt: null, detail: null };
    const freshDead = previous.alive === false
      && previous.probedAt
      && Date.now() - previous.probedAt < DEAD_RECHECK_MS;
    if (freshDead) {
      return { alive: false, probedAt: previous.probedAt, detail: previous.detail };
    }
    // Preserve a recent detailed pass (and busy state) across harvests. Only a
    // later detailed probe should replace it, never an unprobed sibling.
    return {
      alive: previous.alive ?? null,
      probedAt: previous.probedAt ?? null,
      detail: previous.detail ?? null,
    };
  };
  if (!CONFIG.probe) return hits.map((h) => ({ ...h, alive: true }));

  const maxConnections = connectionLimit(portal);
  const budget = Math.min(hits.length, 2);
  const out = [];
  let probed = 0;
  let busy = false;

  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    const previous = previousAlive.get(hit.url);
    if (previous?.alive === true && isRecentlyVerified(previous)) {
      // Do not re-probe a feed that already has a recent detailed pass.
      out.push({ ...hit, alive: previous.alive, probedAt: previous.probedAt, detail: previous.detail });
      continue;
    }
    if (busy || probed >= budget) {
      out.push({ ...hit, ...unprobed(hit) });
      continue;
    }
    const result = await probeFeed(hit);
    probed += 1;
    if (result.state === 'busy') {
      busy = true;
      const previous = previousAlive.get(hit.url);
      if (previous?.alive === true && isRecentlyVerified(previous)) {
        // A busy account is not evidence that a recent detailed pass died.
        out.push({ ...hit, alive: previous.alive, probedAt: previous.probedAt, detail: previous.detail });
      } else {
        out.push({ ...hit, alive: null, probedAt: Date.now(), detail: 'busy' });
      }
      continue;
    }
    if (result.state === 'alive') {
      out.push({ ...hit, alive: true, probedAt: Date.now(), detail: 'ts-ok' });
      if (maxConnections === 1) {
        // One feed is enough to certify this account. The rest of the line-up
        // shares the same slot, so leave it unprobed (unknown) rather than
        // claiming every channel is alive.
        for (let j = i + 1; j < hits.length; j += 1) {
          out.push({ ...hits[j], ...unprobed(hits[j]) });
        }
        return out;
      }
    } else {
      out.push({ ...hit, alive: false, probedAt: Date.now(), detail: result.status ? `http-${result.status}` : 'dead' });
    }
  }
  return out;
}

async function scan() {
  state.running = true;
  state.startedAt = Date.now();
  state.lastAttemptAt = Date.now();
  state.lastError = null;
  state.stats = {
    portalsTried: 0, portalsAlive: 0, channelsScanned: 0, hitsFound: 0, hitsAlive: 0,
  };
  saveState();

  try {
    const catalog = await loadCatalog({ reddit: CONFIG.reddit });
    state.catalogSize = catalog.length;
    if (!catalog.length) throw new Error('portal catalog is empty');

    // Re-check portals that worked last time first, then random fresh ones.
    // Portals loaded from disk have no credentials (redacted on save), so only
    // in-memory portals can be re-verified; the rest come from the catalog.
    const previous = state.portals
      .filter((p) => p && p.alive && p.username && p.password)
      .map(({ alive, checkedAt, ...p }) => p);
    const candidates = dedupePortals([...previous, ...shuffle(catalog)]);

    const alive = [];
    let attempted = 0;
    await mapLimited(candidates, CONFIG.verifyConcurrency, async (portal) => {
      if (alive.length >= CONFIG.targetPortals || attempted >= CONFIG.maxVerify) return;
      attempted++;
      const verified = await verifyPortal(portal);
      if (verified && alive.length < CONFIG.targetPortals) alive.push(verified);
    });

    state.stats.portalsTried = attempted;
    state.stats.portalsAlive = alive.length;
    state.portals = alive;
    if (!alive.length) throw new Error('no catalog portal accepted the login');
    saveState();

    // Pull live channels from every verified portal and keep only F1 feeds.
    const hits = [];
    await mapLimited(alive, 4, async (portal) => {
      let streams;
      try {
        streams = await getLiveStreams(portal);
      } catch {
        return;
      }
      const f1 = streams
        .filter((s) => isF1Channel(s.name))
        .sort((a, b) => channelPriority(b.name) - channelPriority(a.name))
        .slice(0, CONFIG.maxPerPortal);
      for (const s of f1) {
        hits.push({
          id: `${portal.url}|${s.id}`,
          name: s.name,
          icon: s.icon || null,
          url: streamUrl(portal, s),
          source: 'auto',
          portal: {
            url: portal.url,
            username: portal.username,
            password: portal.password,
            name: portal.name || portal.url,
            // Probe budgeting uses this: 1 means one healthy feed certifies
            // the account; 0 means unlimited. Kept with the hit for the cache.
            maxConnections: portal.maxConnections ?? '1',
            activeConnections: portal.activeConnections ?? '0',
          },
          streamId: s.id,
          epgChannelId: s.epgChannelId || '',
          lang: languageOf(s.name),
          quality: tagsOf(s.name).quality,
          priority: channelPriority(s.name),
          alive: null,
        });
      }
    });

    const byUrl = new Map();
    for (const h of hits) if (!byUrl.has(h.url)) byUrl.set(h.url, h);
    let unique = [...byUrl.values()];
    state.stats.channelsScanned = unique.length;

    const previousAlive = new Map();
    for (const h of state.hits) {
      if (h?.url) {
        previousAlive.set(h.url, {
          alive: h.alive ?? null,
          probedAt: Number(h.probedAt) || 0,
          detail: h.detail ?? null,
        });
      }
    }

    if (CONFIG.probe) {
      // IPTV portals commonly enforce max_connections=1. Probe one host at a
      // time, and only a sample per account; opening every feed keeps the only
      // slot busy and poisons the cache with feeds that answer 401 a minute
      // later. Different hosts still run in parallel.
      const hosts = new Map();
      for (const h of unique) {
        let host = '?';
        try { host = new URL(h.url).host; } catch { /* keep fallback */ }
        if (!hosts.has(host)) hosts.set(host, []);
        hosts.get(host).push(h);
      }
      const perHost = await mapLimited(
        [...hosts.values()],
        Math.max(1, Math.min(4, CONFIG.probeConcurrency)),
        async (group) => {
          const byPortal = new Map();
          for (const h of group) {
            const portal = h.portal || {};
            const key = `${portal.url || ''}|${portal.username || ''}`;
            if (!byPortal.has(key)) byPortal.set(key, { portal, hits: [] });
            byPortal.get(key).hits.push(h);
          }
          const probed = [];
          for (const { portal, hits } of byPortal.values()) {
            probed.push(...await probePortal(portal, hits, previousAlive));
          }
          return probed;
        },
      );
      unique = perHost.flat();
    } else {
      unique = unique.map((h) => ({ ...h, alive: true }));
    }

    state.hits = unique;
    state.stats.hitsFound = unique.length;
    state.stats.hitsAlive = unique.filter((h) => h.alive).length;
    state.updatedAt = Date.now();
    saveState();
    // Rolling validation continues in the background after the candidate set is
    // refreshed. Client requests never wait for the full pass.
    const { startRollingValidation } = await import('./rolling-validation.js');
    startRollingValidation().catch((e) => console.error(`[rolling] ${e?.message ?? e}`));
    return state;
  } catch (e) {
    state.lastError = e?.message ?? String(e);
    state.updatedAt = Date.now();
    saveState();
    return state;
  } finally {
    state.running = false;
    saveState();
  }
}

/** Kick off a scan unless one is already running. */
export function startHarvest({ force = false } = {}) {
  if (running) return running;
  const fresh = state.updatedAt && Date.now() - state.updatedAt < CONFIG.refreshMs;
  if (!force && fresh && state.hits.length) return Promise.resolve(state);
  // Don't hammer the catalog after a failed/empty scan.
  if (!force && state.lastAttemptAt && Date.now() - state.lastAttemptAt < 60_000) {
    return Promise.resolve(state);
  }
  // The wrapper guarantees `running` is cleared even if scan() rejects, so a
  // failed scan can never wedge the harvester into a permanently "running" state.
  running = scan().catch((e) => {
    state.lastError = e?.message ?? String(e);
    state.running = false;
    return state;
  }).finally(() => { running = null; });
  return running;
}

/** Refresh only when the cache is stale. */
export function ensureFresh(force = false) {
  const fresh = state.updatedAt && Date.now() - state.updatedAt < CONFIG.refreshMs;
  if (!force && fresh) return Promise.resolve(state);
  return startHarvest({ force });
}

/** Wait until at least one alive hit exists, or the timeout elapses. */
export async function waitForHits(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.hits.some((h) => h.alive)) return state;
    await new Promise((r) => setTimeout(r, 250));
  }
  return state;
}

export function getHits() {
  return state.hits;
}

export function getAliveHits() {
  return state.hits.filter((h) => h.alive);
}

export function getStatus() {
  const alive = state.hits.filter((h) => h.alive);
  return {
    running: state.running,
    updatedAt: state.updatedAt,
    ageSeconds: state.updatedAt ? Math.round((Date.now() - state.updatedAt) / 1000) : null,
    catalogSize: state.catalogSize,
    stats: state.stats,
    portals: state.portals.length,
    hits: state.hits.length,
    aliveHits: alive.length,
    lastError: state.lastError,
    config: {
      targetPortals: CONFIG.targetPortals,
      maxVerify: CONFIG.maxVerify,
      maxPerPortal: CONFIG.maxPerPortal,
      refreshMinutes: Math.round(CONFIG.refreshMs / 60000),
      probe: CONFIG.probe,
      reddit: CONFIG.reddit,
    },
    sample: alive.slice(0, 8).map((h) => ({ name: h.name, lang: h.lang, quality: h.quality })),
  };
}

export function harvestConfig() {
  return CONFIG;
}
