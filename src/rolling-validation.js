// Rolling playback validation. After each harvest, check bounded batches and
// keep draining while runnable work remains. Unknown and stale feeds go first;
// healthy passes become due at 25 minutes, before their 30-minute TTL expires.

import { getHits, saveHarvestState, harvestConfig } from './harvester.js';
import {
  applyDetailedResult, isDueForValidation, isRecentlyVerified, nextValidationAt, probeFeed,
} from './playback-health.js';
import {
  accountBusyUntil, canonicalAccountKey, isAccountBusy, runAccountProbe, scheduleProbe,
} from './probe-scheduler.js';
import { setRollingTelemetry } from './probe-telemetry.js';

let rolling = null;
let queued = false;
let wakeTimer = null;

export { isDueForValidation, nextValidationAt };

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

function hasRunnableDueWork() {
  for (const [key, hits] of groupByAccount(getHits())) {
    if (isAccountBusy(key)) continue;
    if (hits.some((hit) => isDueForValidation(hit))) return true;
  }
  return false;
}

function nextRollingWakeAt() {
  let next = Infinity;
  for (const [key, hits] of groupByAccount(getHits())) {
    const accountReadyAt = accountBusyUntil(key);
    for (const hit of hits) {
      next = Math.min(next, Math.max(nextValidationAt(hit), accountReadyAt));
    }
  }
  return Number.isFinite(next) ? next : null;
}

function clearRollingWake() {
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
}

function armRollingWake() {
  clearRollingWake();
  if (!harvestConfig().probe) {
    setRollingTelemetry({ nextWakeAt: null });
    return;
  }
  const next = nextRollingWakeAt();
  setRollingTelemetry({ nextWakeAt: next });
  if (next === null) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    startRollingValidation().catch((e) => console.error(`[rolling] ${e?.message ?? e}`));
  }, Math.max(0, next - Date.now()));
  wakeTimer.unref?.();
}

async function runRollingBatch() {
  const accounts = groupByAccount(getHits());
  await Promise.all([...accounts.entries()].map(([key, hits]) => {
    if (isAccountBusy(key)) return null;
    return scheduleProbe(key, async () => {
      // Re-evaluate eligibility when queued work reaches the front of the account.
      // Recently verified feeds go last; unknown and oldest checks go first.
      const eligible = hits.filter((hit) => isDueForValidation(hit));
      eligible.sort((a, b) => Number(isRecentlyVerified(a)) - Number(isRecentlyVerified(b))
        || (Number(a.probedAt) || 0) - (Number(b.probedAt) || 0));
      const batch = eligible.slice(0, Math.max(2, Math.ceil(hits.length / 5)));
      for (const hit of batch) {
        if (isAccountBusy(key)) break;
        try {
          const result = await runAccountProbe(key, 'detailed', () => probeFeed(hit));
          applyResultByUrl(hit.url, result);
        } catch {
          applyResultByUrl(hit.url, { state: 'unknown', status: null, detail: 'unknown' });
        }
      }
      saveHarvestState();
    });
  }));
}

async function runRollingDrain() {
  if (!harvestConfig().probe) return;
  do {
    queued = false;
    await runRollingBatch();
    // Cooldowns make completed work ineligible. New/harvested work and an
    // explicitly queued request are re-evaluated without waiting for a harvest.
  } while (queued || hasRunnableDueWork());
}

/** Start draining due work, sharing one in-flight pass. */
export function startRollingValidation() {
  if (!harvestConfig().probe) {
    stopRollingValidation();
    return Promise.resolve();
  }
  if (rolling) {
    queued = true;
    return rolling;
  }
  clearRollingWake();
  setRollingTelemetry({ running: true, nextWakeAt: null });
  rolling = runRollingDrain().finally(() => {
    rolling = null;
    setRollingTelemetry({ running: false });
    armRollingWake();
  });
  return rolling;
}

/** Cancel a pending wake-up; in-flight probes finish and retain their results. */
export function stopRollingValidation() {
  clearRollingWake();
  queued = false;
  setRollingTelemetry({ nextWakeAt: null });
}
