// Rolling playback validation. After each harvest, check the next small batch
// instead of re-probing every feed. Unknown and stale feeds go first; a full
// pass normally finishes inside the 30-minute Verified Only window.

import { getHits, saveHarvestState, harvestConfig } from './harvester.js';
import {
  applyDetailedResult, isDueForValidation, isRecentlyVerified, probeFeed,
} from './playback-health.js';
import { canonicalAccountKey, scheduleProbe } from './probe-scheduler.js';

let rolling = null;
let queued = false;

export { isDueForValidation };

function applyResultByUrl(url, result) {
  // A harvest can replace state.hits while a probe is in flight. Apply to the
  // current object by URL rather than to a detached pre-harvest snapshot.
  const current = getHits().find((hit) => hit.url === url);
  if (current) applyDetailedResult(current, result);
}

function groupByAccount(candidates) {
  const groups = new Map();
  for (const candidate of candidates) {
    const key = canonicalAccountKey(candidate);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }
  return groups;
}

async function runRollingValidation() {
  if (!harvestConfig().probe) return;
  const accounts = groupByAccount(getHits());
  await Promise.all([...accounts.entries()].map(([key, hits]) => scheduleProbe(key, async () => {
    // Re-evaluate eligibility when queued work reaches the front of the account.
    // Recently verified feeds go last; unknown and oldest checks go first.
    const eligible = hits.filter((hit) => isDueForValidation(hit));
    eligible.sort((a, b) => Number(isRecentlyVerified(a)) - Number(isRecentlyVerified(b))
      || (Number(a.probedAt) || 0) - (Number(b.probedAt) || 0));
    // At most five harvest cycles for a full pass on a normal account.
    const batch = eligible.slice(0, Math.max(2, Math.ceil(hits.length / 5)));
    for (const hit of batch) {
      try {
        applyResultByUrl(hit.url, await probeFeed(hit));
      } catch {
        applyResultByUrl(hit.url, { state: 'unknown', status: null, detail: 'unknown' });
      }
    }
    saveHarvestState();
  })));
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
      startRollingValidation().catch((e) => console.error(`[rolling] ${e?.message ?? e}`));
    }
  });
  return rolling;
}
