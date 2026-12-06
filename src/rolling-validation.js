// Rolling playback validation. After each harvest, check the next small batch
// instead of re-probing every feed. Unknown and stale feeds go first; a full
// pass normally finishes inside the 3-hour Verified Only window.

import { getHits, saveHarvestState } from './harvester.js';
import { isRecentlyVerified, probeFeed } from './playback-health.js';

// One shared two-worker pool for auto and user validation. Separate invocations
// cannot create extra account probes beyond this limit.
const workQueue = [];
let activeWorkers = 0;

function mapGlobalLimited(items, limit, fn) {
  return new Promise((resolve, reject) => {
    const results = new Array(items.length);
    const pending = new Set();
    let next = 0;
    const pump = () => {
      if (next >= items.length) {
        if (pending.size === 0) resolve(results);
        return;
      }
      if (activeWorkers >= limit) return;
      activeWorkers += 1;
      const index = next++;
      pending.add(index);
      Promise.resolve().then(() => fn(items[index], index)).then((result) => {
        results[index] = result;
        pending.delete(index);
        activeWorkers -= 1;
        pump();
      }).catch((error) => {
        pending.delete(index);
        activeWorkers -= 1;
        reject(error);
      });
    };
    for (let i = 0; i < limit; i += 1) pump();
  });
}

let rolling = null;
let queued = false;

const DEAD_RECHECK_MS = 15 * 60 * 1000;
const BUSY_RECHECK_MS = 5 * 60 * 1000;
const UNKNOWN_RECHECK_MS = 60 * 1000;
const MAX_USER_HEALTH = 1000;

/** Whether a feed is due for another detailed check right now. */
export function isDueForValidation(hit, now = Date.now()) {
  if (isRecentlyVerified(hit, now)) return false;
  const checkedAt = Number(hit.probedAt) || 0;
  if (hit.alive === false && checkedAt && now - checkedAt < DEAD_RECHECK_MS) return false;
  if (hit.detail === 'busy' && checkedAt && now - checkedAt < BUSY_RECHECK_MS) return false;
  if (hit.alive === null && hit.detail && checkedAt && now - checkedAt < UNKNOWN_RECHECK_MS) return false;
  return true;
}

function accountKey(hit) {
  if (hit.portal?.url) return `${hit.portal.url}|${hit.portal.username ?? ''}`;
  return `${hit.source ?? 'auto'}|unknown`;
}

function applyResult(hit, result) {
  hit.alive = result.state === 'alive' ? true : result.state === 'dead' ? false : null;
  hit.probedAt = Date.now();
  hit.detail = result.state === 'busy' ? 'busy' : result.detail;
}

function applyResultByUrl(url, result) {
  // A harvest can replace state.hits while a probe is in flight. Apply to the
  // current object by URL rather than to a detached pre-harvest snapshot.
  const current = getHits().find((hit) => hit.url === url);
  if (current) applyResult(current, result);
}

async function runRollingValidation() {
  const byAccount = new Map();
  for (const hit of getHits()) {
    const key = accountKey(hit);
    if (!byAccount.has(key)) byAccount.set(key, []);
    byAccount.get(key).push(hit);
  }

  const accounts = [...byAccount.values()];
  await mapGlobalLimited(accounts, 2, async (hits) => {
    // Recently verified feeds go last. Unknown and oldest checks go first.
    const eligible = hits.filter((hit) => isDueForValidation(hit));
    eligible.sort((a, b) => Number(isRecentlyVerified(a)) - Number(isRecentlyVerified(b))
      || (Number(a.probedAt) || 0) - (Number(b.probedAt) || 0));
    // At most five harvest cycles for a full pass on a normal account.
    const batch = eligible.slice(0, Math.max(2, Math.ceil(hits.length / 5)));
    for (const hit of batch) {
      try {
        applyResultByUrl(hit.url, await probeFeed(hit));
      } catch {
        hit.alive = null;
        hit.probedAt = Date.now();
        hit.detail = 'unknown';
      }
    }
    saveHarvestState();
  });
}

/** Start the next rolling batch, sharing one in-flight pass. */
export function startRollingValidation() {
  if (rolling) {
    queued = true;
    return rolling;
  }
  rolling = runRollingValidation().finally(() => {
    rolling = null;
    if (queued) {
      queued = false;
      startRollingValidation();
    }
  });
  return rolling;
}

// User M3U/Xtream sources are not part of the auto harvest, so their health is
// cached separately by URL and refreshed in the background on demand.
const userHealth = new Map();
const userRunning = new Map();
const pendingByAccount = new Map();

function pruneUserHealth() {
  if (userHealth.size <= MAX_USER_HEALTH) return;
  const oldest = [...userHealth.entries()]
    .sort((a, b) => (a[1].probedAt ?? 0) - (b[1].probedAt ?? 0));
  while (userHealth.size > MAX_USER_HEALTH) userHealth.delete(oldest.shift()[0]);
}

function userAccountKey(candidate) {
  if (candidate.source === 'Xtream') {
    return `xtream|${candidate.portal?.url ?? ''}|${candidate.portal?.username ?? ''}`;
  }
  return `m3u|${candidate.m3uUrl ?? ''}`;
}

/** Validate user-source candidates and cache each result by URL. */
async function probeUserGroup(group) {
  for (const candidate of group) {
    const cached = userHealth.get(candidate.url);
    if (cached && isRecentlyVerified(cached)) {
      Object.assign(candidate, cached);
      continue;
    }
    if (!isDueForValidation(candidate)) continue;
    try {
      const result = await probeFeed(candidate);
      applyResult(candidate, result);
    } catch {
      candidate.alive = null;
      candidate.probedAt = Date.now();
      candidate.detail = 'unknown';
    }
    userHealth.set(candidate.url, {
      alive: candidate.alive,
      probedAt: candidate.probedAt,
      detail: candidate.detail,
    });
    pruneUserHealth();
  }
}

/** Validate user-source candidates and cache each result by URL. */
export async function validateUserCandidates(candidates) {
  const groups = new Map();
  for (const candidate of candidates) {
    if (candidate.source !== 'M3U' && candidate.source !== 'Xtream') continue;
    const key = userAccountKey(candidate);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }
  await mapGlobalLimited([...groups.values()], 2, async (group) => {
    const key = userAccountKey(group[0]);
    if (userRunning.has(key)) {
      if (!pendingByAccount.has(key)) pendingByAccount.set(key, new Map());
      const pending = pendingByAccount.get(key);
      for (const candidate of group) pending.set(candidate.url, candidate);
      return userRunning.get(key).then(() => {
        const next = [...pending.values()];
        pendingByAccount.delete(key);
        return probeUserGroup(next);
      });
    }
    const promise = probeUserGroup(group).finally(() => {
      userRunning.delete(key);
      if (!pendingByAccount.has(key)) pendingByAccount.delete(key);
    });
    userRunning.set(key, promise);
    return promise;
  });
}

/**
 * Merge cached user health and schedule stale user feeds for background
 * validation. Never awaits the network: a later request sees the fresh result.
 */
export function applyUserHealth(candidates, cfg = {}) {
  const stale = [];
  for (const candidate of candidates) {
    if (candidate.source !== 'M3U' && candidate.source !== 'Xtream') continue;
    const cached = userHealth.get(candidate.url);
    if (cached) Object.assign(candidate, cached);
    if (isDueForValidation(candidate)) stale.push(candidate);
  }
  if (cfg.probe === false) return candidates;
  if (stale.length) {
    validateUserCandidates(stale).catch((e) => console.error(`[user-health] ${e?.message ?? e}`));
  }
  return candidates;
}
