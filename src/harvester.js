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
import { getSecret } from './proxy.js';
import {
  isF1Channel, channelPriority, languageOf, tagsOf, isAlive, mapLimited,
} from './matching.js';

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
  refreshMs: intEnv('F1_REFRESH_MS', 30 * 60 * 1000),
  verifyConcurrency: intEnv('F1_VERIFY_CONCURRENCY', 8),
  probeConcurrency: intEnv('F1_PROBE_CONCURRENCY', 24),
  probe: boolEnv('F1_PROBE', true),
  reddit: boolEnv('F1_REDDIT', false),
  file: process.env.F1_HARVEST_FILE || path.join(process.cwd(), 'data', 'harvest.json'),
};

const EMPTY_STATE = () => ({
  version: 1,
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
// text. The state file is encrypted with a key derived from the instance's
// proxy secret (env vars / the 0600 secret file).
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

function loadState() {
  try {
    const raw = fs.readFileSync(CONFIG.file, 'utf8');
    const parsed = decryptState(raw);
    const base = EMPTY_STATE();
    return {
      ...base,
      ...parsed,
      running: false,
      stats: { ...base.stats, ...(parsed.stats ?? {}) },
      portals: Array.isArray(parsed.portals) ? parsed.portals : [],
      hits: Array.isArray(parsed.hits) ? parsed.hits : [],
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

let state = loadState();
let running = null;
// Migrate a legacy plaintext file as soon as it is loaded, so credentials do
// not linger on disk until the first scan.
if (loadedLegacyPlaintext) saveState();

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

    if (CONFIG.probe) {
      // IPTV portals commonly enforce max_connections=1. Probing every feed of
      // a portal at once gets the account banned and poisons the cache with
      // feeds that answer 401 a minute later. Probe one feed per host at a
      // time, while different hosts still run in parallel.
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
          const probed = [];
          for (const h of group) probed.push({ ...h, alive: await isAlive(h.url) });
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
