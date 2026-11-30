// Turns one F1 session + every available source into a ranked list of feeds.
// Pipeline (VyseTV-style): keyword filter → EPG match → English filter →
// liveness → quality/priority sort.

import { getChannels, programmesFor } from './sources/m3u.js';
import { getLiveStreams, streamUrl, shortEpg } from './sources/xtream.js';
import { shortEpg as portalShortEpg, normalizeUrl } from './portals.js';
import { getHits, getAliveHits, ensureFresh, waitForHits } from './harvester.js';
import {
  matchesKeywords, epgScore, languageOf, isAlive, mapLimited, tagsOf,
  qualityRank, channelPriority, F1_KEYWORDS, F1_EXCLUDE,
} from './matching.js';
import { sessionGuideTokens } from './espn.js';
import { getStatus as getHarvestStatus } from './harvester.js';
import { proxyUrl } from './proxy.js';
import { buildStream, displayName } from './format.js';

const PROBE_CONCURRENCY = 12;
const EPG_CONCURRENCY = 6;
const EPG_CACHE_MS = 5 * 60 * 1000;

// Clients (Stremio, AIOStreams) give up on a stream request after a while, so
// the enrichment steps below run against a wall-clock budget instead of
// blocking the response on every slow portal.
const EPG_BUDGET_MS = 8000;
const PROBE_BUDGET_MS = 8000;

const epgCache = new Map(); // key -> { at, programmes }

function epgCached(key, loader) {
  const hit = epgCache.get(key);
  if (hit && Date.now() - hit.at < EPG_CACHE_MS) return Promise.resolve(hit.programmes);
  return loader().then((programmes) => {
    epgCache.set(key, { at: Date.now(), programmes });
    return programmes;
  }).catch(() => []);
}

/**
 * Turn a session into streams.
 *
 * `fast` (the default) is what client requests use: everything is answered from
 * the harvest cache and already-parsed guide data, with no network calls, so
 * Stremio/AIOStreams get the list immediately instead of timing out.
 */
export async function findSessionStreams(cfg, session, { origin = '', fast = true } = {}) {
  const [auto, m3u, xt] = await Promise.all([
    autoCandidates(cfg, fast),
    m3uCandidates(cfg),
    xtreamCandidates(cfg),
  ]);

  let candidates = dedupe([...auto, ...m3u, ...xt]);

  // 1. Is this even an F1 channel?
  candidates = candidates.filter((c) => matchesKeywords(c.name, F1_KEYWORDS, F1_EXCLUDE));
  if (!candidates.length) return [];

  // 2. Tag language up front so EPG work is spent on the feeds we want.
  for (const c of candidates) {
    if (!c.lang) c.lang = languageOf(c.name, c.epgLang);
    c.english = c.lang === 'en';
    c.priority = c.priority ?? channelPriority(c.name);
  }

  // 3. EPG: score whatever guide data is already on hand. In fast mode we never
  //    call a portal from a client request.
  await applyEpgScores(cfg, candidates, session, {
    network: !fast,
    deadline: Date.now() + EPG_BUDGET_MS,
  });

  // 4. English first. If no English feed exists, keep every F1 feed.
  const english = candidates.filter((c) => c.english);
  let chosen;
  if (cfg.strictEnglish) chosen = english;
  else if (cfg.englishOnly && english.length) chosen = english;
  else chosen = candidates;
  if (!chosen.length) return [];

  // 5. Liveness. Auto hits were probed during harvest; user sources are probed
  //    here, but only when we are allowed to spend the time.
  if (cfg.probe && !fast) {
    const probeDeadline = Date.now() + PROBE_BUDGET_MS;
    const needProbe = chosen.filter((c) => c.alive === undefined || c.alive === null);
    if (needProbe.length) {
      const probed = await mapLimited(needProbe.slice(0, 40), PROBE_CONCURRENCY, async (c) => {
        if (Date.now() > probeDeadline) return c; // leave unknown; never block the reply
        c.alive = await isAlive(c.url);
        return c;
      });
      // mapLimited mutates the same objects; nothing else to merge.
      void probed;
    }
  }

  // Prefer feeds that answered; if every probe failed, still return candidates.
  const anyAlive = chosen.some((c) => c.alive === true);
  if (anyAlive) chosen = chosen.filter((c) => c.alive !== false);
  if (!chosen.length) chosen = candidates;

  chosen.sort((a, b) =>
    (b.score - a.score)
    || (Number(b.english) - Number(a.english))
    || (Number(b.alive === true) - Number(a.alive === true))
    || (qualityRank(b.quality) - qualityRank(a.quality))
    || (b.priority - a.priority)
    || a.name.localeCompare(b.name));

  // Many portals carry the same channel. Showing "Sky Sports F1" three times
  // just because three portals list it makes the list noisy, so keep the best
  // entry per channel/quality pair, and at most two quality variants per channel.
  const seen = new Set();
  const perChannel = new Map();
  const unique = [];
  for (const f of chosen) {
    const channel = displayName(f.name).toLowerCase();
    const key = `${channel}|${f.quality ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const count = perChannel.get(channel) ?? 0;
    if (count >= 2) continue;
    perChannel.set(channel, count + 1);
    unique.push(f);
  }

  const now = Date.now();
  const live = session?.start?.getTime() <= now && session?.end?.getTime() >= now;
  const limit = Math.max(1, Math.min(50, Number(cfg.maxStreams) || 20));
  const streams = unique.slice(0, limit).map((f) => {
    const url = cfg.proxy && origin ? proxyUrl(origin, f.url) : f.url;
    return buildStream(f, { url, live, session });
  });

  // Prepend an informational dummy stream (non-playable)
  const harvest = getHarvestStatus();
  const total = harvest.hits ?? 0;
  const alive = harvest.aliveHits ?? 0;
  const ageSec = harvest.ageSeconds ?? 0;
  const ageLabel = ageSec > 0
    ? `${Math.round(ageSec / 60)} min ago`
    : 'never';
  const infoStream = buildInfoStream(total, alive, ageLabel);
  return [infoStream, ...streams];
}

function buildInfoStream(total, alive, ageLabel) {
  return {
    name: '📊  Stream status',
    description: `Found ${total} · Alive ${alive} · Refreshed ${ageLabel}`,
    url: 'about:blank',
  };
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const c of list) {
    const key = c.url;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

// ── auto-discovered portals ──────────────────────────────────────────────

async function autoCandidates(cfg, fast = false) {
  if (!cfg.autoDiscover) return [];
  if (fast) {
    // Cache-only: a client request must never wait on a portal scan. The wait
    // is capped at 4s so first-response latency stays bounded even if the user
    // configured a longer firstRunWaitMs.
    if (!getHits().length) {
      ensureFresh(false);
      await waitForHits(Math.min(4000, Number(cfg.firstRunWaitMs) || 4000));
    }
  } else if (!getHits().length) {
    ensureFresh(false);
    await waitForHits(Math.min(12000, Number(cfg.firstRunWaitMs) || 7000));
  } else {
    ensureFresh(false); // stale cache refreshes in the background
  }
  const alive = getAliveHits();
  const list = alive.length ? alive : getHits();
  return list.map((h) => ({
    id: h.id,
    name: h.name,
    url: h.url,
    source: 'Auto',
    logo: h.icon ?? null,
    lang: h.lang || languageOf(h.name),
    langTag: tagsOf(h.name).lang,
    quality: h.quality || tagsOf(h.name).quality,
    alive: h.alive,
    priority: h.priority ?? channelPriority(h.name),
    portal: h.portal,
    host: h.host || '',
    streamId: h.streamId,
    epgChannelId: h.epgChannelId || '',
    epgProgrammes: cachedProgrammes(h),
  }));
}

/** EPG programmes stored by the harvester, converted back to Dates. */
function cachedProgrammes(hit) {
  if (!Array.isArray(hit.epgProgrammes)) return undefined;
  return hit.epgProgrammes
    .map((p) => ({
      title: p.title,
      desc: p.desc,
      start: p.start instanceof Date ? p.start : new Date(p.start),
      stop: p.stop instanceof Date ? p.stop : new Date(p.stop),
    }))
    .filter((p) => !Number.isNaN(p.start.getTime()) && !Number.isNaN(p.stop.getTime()));
}

// ── user M3U playlist ────────────────────────────────────────────────────

async function m3uCandidates(cfg) {
  if (!cfg.m3uUrl) return [];
  try {
    const { channels, epgIndex } = await getChannels(cfg.m3uUrl, cfg.xmltvUrl);
    return channels
      .filter((c) => /^https?:\/\//i.test(c.url))
      .map((c) => {
        const epgs = programmesFor(
          epgIndex, c,
          new Date(Date.now() - 6 * 3600e3),
          new Date(Date.now() + 14 * 24 * 3600e3),
        );
        const epgLang = epgs.find((p) => p.lang)?.lang ?? null;
        return {
          id: `m3u:${c.url}`,
          name: c.name,
          url: c.url,
          source: 'M3U',
          logo: c.logo || null,
          lang: languageOf(c.name, epgLang),
          langTag: tagsOf(c.name).lang,
          epgLang,
          quality: tagsOf(c.name).quality,
          priority: channelPriority(c.name),
          epgProgrammes: epgs,
        };
      });
  } catch {
    return [];
  }
}

// ── user Xtream portal ───────────────────────────────────────────────────

async function xtreamCandidates(cfg) {
  if (!cfg.xtreamUrl || !cfg.xtreamUser) return [];
  try {
    const { base, streams } = await getLiveStreams(cfg);
    return streams.map((s) => ({
      id: `xt:${s.id}`,
      name: s.name,
      url: streamUrl(base, cfg, s),
      source: 'Xtream',
      logo: s.icon || null,
      lang: languageOf(s.name),
      langTag: tagsOf(s.name).lang,
      quality: tagsOf(s.name).quality,
      priority: channelPriority(s.name),
      streamDbId: s.id,
    }));
  } catch {
    return [];
  }
}

// ── EPG scoring ──────────────────────────────────────────────────────────

async function applyEpgScores(cfg, candidates, session, { network = true, deadline = Infinity } = {}) {
  const guideTokens = sessionGuideTokens(session);

  // Pre-fetched XMLTV programmes (M3U) are free; use them first.
  for (const c of candidates) {
    if (Array.isArray(c.epgProgrammes)) {
      c.score = bestEpgScore(c.epgProgrammes, session);
    }
  }

  if (network && cfg.epg !== false) {
    // Spend EPG calls on the most promising feeds: English first, then priority.
    const targets = candidates
      .filter((c) => !Array.isArray(c.epgProgrammes))
      .sort((a, b) => (Number(b.english) - Number(a.english)) || (b.priority - a.priority))
      .slice(0, 70);

    await mapLimited(targets, EPG_CONCURRENCY, async (c) => {
      let programmes = [];
      if (Date.now() > deadline) {
        // Out of time budget: leave the feed unconfirmed rather than stall.
        c.epgProgrammes = [];
        c.score = 0;
        return c;
      }
      try {
        if (c.source === 'Auto' && c.portal && c.streamId) {
          // Username in the key: two accounts on the same portal can expose
          // different guides, so they must never share a cache entry.
          const key = `auto|${c.portal.url}|${c.portal.username ?? ''}|${c.streamId}`;
          programmes = await epgCached(key, () => portalShortEpg(c.portal, c.streamId, { limit: 4 }));
        } else if (c.source === 'Xtream' && c.streamDbId) {
          const base = normalizeUrl(cfg.xtreamUrl);
          const key = `xt|${base}|${cfg.xtreamUser}|${c.streamDbId}`;
          programmes = await epgCached(key, () => shortEpg(base, cfg, c.streamDbId, 4));
        }
      } catch (e) {
        console.error(`[epg] ${c.source} ${c.streamId ?? c.id}: ${e?.message ?? e}`);
        programmes = [];
      }
      c.epgProgrammes = programmes;
      c.score = bestEpgScore(programmes, session);
      if (!programmes.length && c.epgLang) {
        c.lang = languageOf(c.name, c.epgLang);
        c.english = c.lang === 'en';
      }
    });
  }

  for (const c of candidates) {
    if (typeof c.score !== 'number') c.score = 0;
    // No guide data: fall back to channel-name affinity, below EPG-confirmed.
    if (!c.epgProgrammes?.length && c.score === 0) {
      const nameFold = c.name.toLowerCase();
      c.score = guideTokens.some((t) => nameFold.includes(t)) ? 0.5 : 0;
    }
  }
  return candidates;
}

function bestEpgScore(programmes, session) {
  let best = 0;
  for (const p of programmes) best = Math.max(best, epgScore(p, session));
  return best;
}
