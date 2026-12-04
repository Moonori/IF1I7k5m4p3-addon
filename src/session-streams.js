// Turns one F1 session + every available source into a ranked list of feeds.
// Pipeline (VyseTV-style): keyword filter → EPG match → English filter →
// liveness → quality/priority sort.

import { getChannels, programmesFor } from './sources/m3u.js';
import { getLiveStreams, streamUrl, shortEpg } from './sources/xtream.js';
import { shortEpg as portalShortEpg, normalizeUrl } from './portals.js';
import { getHits, ensureFresh, waitForHits, getStatus } from './harvester.js';
import {
  matchesKeywords, epgScore, languageOf, probeStream, mapLimited, tagsOf,
  qualityRank, channelPriority, F1_KEYWORDS, F1_EXCLUDE,
} from './matching.js';
import { sessionGuideTokens } from './espn.js';
import {
  buildStream, channelKey, buildStatusStream, numberDuplicateStreams,
} from './format.js';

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
 * The list starts with one non-playable status row (see `buildStatusStream`).
 * Stremio opens its `externalUrl` in a browser, so it acts as a clickable
 * TorBox referral that also reports the live harvest counters.
 *
 * @param {object} cfg
 * @param {object} session
 * @param {{fast?: boolean, allSources?: boolean}} [options] `allSources`
 *   builds the auto-discovery-only superset without the `maxStreams` cap.
 * @returns {Promise<object[]>}
 */
export async function findSessionStreams(cfg, session, options = {}) {
  const streams = await findRealSessionStreams(cfg, session, options);
  return [buildStatusStream(getStatus(), streams.length), ...streams];
}

/**
 * Turn a session into streams.
 *
 * `fast` (the default) is what client requests use: everything is answered from
 * the harvest cache and already-parsed guide data, with no network calls, so
 * Stremio/AIOStreams get the list immediately instead of timing out.
 */
async function findRealSessionStreams(cfg, session, { fast = true, allSources = false } = {}) {
  const [auto, m3u, xt] = await Promise.all([
    autoCandidates(cfg, fast),
    // All Sources is auto-discovery only: user M3U/Xtream feeds stay in the
    // plain list and must never leak into the "every source" view.
    allSources ? [] : m3uCandidates(cfg),
    allSources ? [] : xtreamCandidates(cfg),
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

  // 5. Liveness. Auto hits were already probed during harvest and must never
  //    be re-probed from a request: doing so can take the account's only slot
  //    away from a viewer. User sources are probed here when allowed to.
  if (cfg.probe && !fast) {
    const probeDeadline = Date.now() + PROBE_BUDGET_MS;
    const needProbe = chosen.filter((c) =>
      (c.source === 'M3U' || c.source === 'Xtream')
      && (c.alive === undefined || c.alive === null));
    if (needProbe.length) {
      const probed = await mapLimited(needProbe.slice(0, 40), PROBE_CONCURRENCY, async (c) => {
        if (Date.now() > probeDeadline) return c; // leave unknown; never block the reply
        const result = await probeStream(c.url);
        // A 401/429 is "busy", not dead: keep it unknown so a max_connections=1
        // account is not hidden while it is already serving a viewer.
        c.alive = result.state === 'alive' ? true : result.state === 'busy' ? null : false;
        return c;
      });
      // mapLimited mutates the same objects; nothing else to merge.
      void probed;
    }
  }

  // Prefer feeds that answered; if every probe failed, still return candidates.
  // All Sources is a superset: keep verified and unverified feeds, but never a
  // feed the harvester confirmed dead, even when it is the only one left.
  if (allSources) {
    chosen = chosen.filter((c) => c.alive !== false);
  } else {
    const anyAlive = chosen.some((c) => c.alive === true);
    if (anyAlive) chosen = chosen.filter((c) => c.alive !== false);
    if (!chosen.length) chosen = candidates;
  }

  const aliveRank = (c) => (c.alive === true ? 2 : c.alive === false ? 0 : 1);
  const rank = (a, b) =>
    (aliveRank(b) - aliveRank(a))
    || (b.score - a.score)
    || (Number(b.english) - Number(a.english))
    || (qualityRank(b.quality) - qualityRank(a.quality))
    || (b.priority - a.priority)
    || a.name.localeCompare(b.name);
  chosen.sort(rank);

  const now = Date.now();
  const live = session?.start?.getTime() <= now && session?.end?.getTime() >= now;
  // All Sources is a flat superset: same-channel backups and unverified feeds
  // stay, with no per-account allowance and no maxStreams cap.
  const picked = allSources ? chosen : pickDiverseFeeds(chosen, cfg, rank);

  // Streams point straight at the portal: the addon never relays video bytes.
  const streams = picked.map((f) => buildStream(f, {
    url: f.url,
    live,
    session,
  }));
  return numberDuplicateStreams(streams);
}

/**
 * Pick at most `maxStreams` feeds, aiming for channel coverage first: one feed
 * per logical channel, spreading accounts one round at a time so no single
 * account dominates the start of the list.
 */
function pickDiverseFeeds(chosen, cfg, rank) {
  // A portal account can only carry max_connections streams at once, but one
  // account often mirrors the same top channel on every portal. Picking one
  // feed per account first filled the list with "Race Data Feed" backups and
  // hid every other channel. Prioritise channel coverage instead: choose the
  // best feed for each distinct channel, spreading accounts one round at a
  // time so no single account dominates the start of the list.
  const accountKey = (f) => {
    if (f.portal?.url) return `${f.portal.url}|${f.portal.username ?? ''}`;
    if (f.source === 'Xtream') return `xtream|${cfg.xtreamUrl}|${cfg.xtreamUser}`;
    if (f.source === 'M3U') return `m3u|${cfg.m3uUrl}`;
    try {
      const u = new URL(f.url);
      const parts = u.pathname.split('/');
      const liveIndex = parts.indexOf('live');
      return `${u.origin}|${liveIndex >= 0 ? parts[liveIndex + 1] ?? '' : ''}`;
    } catch {
      return f.url;
    }
  };
  const channelKeyOf = (f) => channelKey(f.name);
  const byChannel = new Map();
  for (const f of chosen) {
    const key = channelKeyOf(f);
    if (!byChannel.has(key)) byChannel.set(key, []);
    byChannel.get(key).push(f);
  }
  const limit = Math.max(1, Math.min(50, Number(cfg.maxStreams) || 20));
  const picked = [];
  const usedChannels = new Set();
  const perAccount = new Map();
  // An auto account that never answered a probe is busy (or unreachable), so
  // only one of its feeds is useful as a fallback. A healthy account can carry
  // several distinct channels.
  const verifiedAccounts = new Set();
  for (const f of chosen) {
    if (f.source === 'Auto' && f.alive === true) verifiedAccounts.add(accountKey(f));
  }
  const canUse = (f, allowance) => {
    const account = accountKey(f);
    const count = perAccount.get(account) ?? 0;
    if (f.source === 'Auto' && !verifiedAccounts.has(account)) return count < 1;
    return count < allowance;
  };
  // Raise the per-account allowance only when no unpicked channel can fit.
  // This keeps the first pass spread across accounts, then still surfaces
  // channels that exist on only one account.
  for (let allowance = 1; picked.length < limit && usedChannels.size < byChannel.size; allowance += 1) {
    let progress = false;
    for (const [key, feeds] of byChannel) {
      if (picked.length >= limit) break;
      if (usedChannels.has(key)) continue;
      const feed = feeds.find((f) => canUse(f, allowance));
      if (!feed) continue;
      const account = accountKey(feed);
      perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
      usedChannels.add(key);
      picked.push(feed);
      progress = true;
    }
    // At this allowance no remaining channel can fit. Raising it lets an
    // account carry another channel; at `limit` every account qualifies.
    if (!progress && allowance >= limit) break;
  }
  picked.sort(rank);
  return picked;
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
  // Include unknown feeds as backups. A feed that could not be probed because
  // its single-slot account was busy is not dead, and dropping it would leave
  // the list with no alternatives when that account is the only source.
  // Confirmed-dead feeds only appear when there is nothing better at all.
  const all = getHits();
  const usable = all.filter((h) => h.alive !== false);
  const list = usable.length ? usable : all;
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
