// Non-detailed rechecks for feeds with an earlier detailed pass. These checks
// never extend the 30-minute detailed playback verification timestamp.

import { getHits, saveHarvestState, harvestConfig } from './harvester.js';
import { probeStream } from './matching.js';
import { sessionsInWindow } from './espn.js';
import {
  canonicalAccountKey, isAccountBusy, runAccountProbe, scheduleProbe,
} from './probe-scheduler.js';

const RECHECK_INTERVAL_MS = 15 * 60 * 1000;
const SESSION_RECHECK_MS = 2 * 60 * 1000;

const pending = [];
let draining = null;

function lastCheckedAt(hit) {
  return Math.max(Number(hit.recheckedAt) || 0, Number(hit.probedAt) || 0);
}

function hasDetailedPass(hit) {
  return hit.alive === true && Number(hit.probedAt) > 0;
}

function captureCandidate(hit) {
  return {
    url: hit.url,
    probedAt: Number(hit.probedAt),
    accountKey: canonicalAccountKey(hit),
  };
}

function currentDetailedPass(candidate) {
  // Harvests may replace the hit object while the request is queued/in flight.
  const current = getHits().find((hit) => hit.url === candidate.url);
  return current && hasDetailedPass(current)
    && Number(current.probedAt) === candidate.probedAt ? current : null;
}

function applyRecheckByUrl(candidate, result) {
  const current = currentDetailedPass(candidate);
  if (!current) return;
  current.recheckedAt = Date.now();
  if (result.state === 'alive') {
    // A lightweight success updates only its own timestamp. In particular, it
    // cannot resurrect a dead/busy feed or replace newer detailed evidence.
    return;
  } else if (result.state === 'busy') {
    current.alive = null;
    current.detail = 'busy';
  } else if (result.state === 'dead') {
    current.alive = false;
    current.detail = result.status ? `http-${result.status}` : 'dead';
  } else {
    current.alive = null;
    current.detail = 'unknown';
  }
}

async function performRecheck(session, submittedAt) {
  const now = Date.now();
  const dueByUrl = new Map();
  for (const hit of getHits()) {
    if (!hasDetailedPass(hit)) continue;
    if (now - lastCheckedAt(hit) >= RECHECK_INTERVAL_MS) {
      dueByUrl.set(hit.url, captureCandidate(hit));
    }
  }

  // Discover imminent sessions independently of the routine due list, then
  // union both intents by URL. A busy due list must not hide T-2 work. Session
  // intent belongs to submission time; routine freshness belongs to execution.
  let imminent = session;
  if (!imminent) {
    try {
      const sessions = await sessionsInWindow(
        new Date(submittedAt - 60e3),
        new Date(submittedAt + SESSION_RECHECK_MS + 60e3),
      );
      imminent = sessions.find((s) => s.start.getTime() >= submittedAt
        && s.start.getTime() - submittedAt <= SESSION_RECHECK_MS) ?? null;
    } catch (e) {
      console.error(`[recheck] session discovery failed: ${e?.message ?? e}`);
    }
  }
  if (imminent) {
    const start = imminent.start.getTime();
    if (start - submittedAt >= 0 && start - submittedAt <= SESSION_RECHECK_MS) {
      for (const hit of getHits()) {
        // The two-minute guard also deduplicates an immediately repeated T-2 pass.
        if (hasDetailedPass(hit) && lastCheckedAt(hit) < now - SESSION_RECHECK_MS) {
          dueByUrl.set(hit.url, captureCandidate(hit));
        }
      }
    }
  }

  const groups = new Map();
  for (const candidate of dueByUrl.values()) {
    if (!groups.has(candidate.accountKey)) groups.set(candidate.accountKey, []);
    groups.get(candidate.accountKey).push(candidate);
  }
  await Promise.all([...groups.entries()].map(([key, candidates]) => scheduleProbe(key, async () => {
    for (const candidate of candidates) {
      if (isAccountBusy(key)) break;
      if (!currentDetailedPass(candidate)) continue;
      let result;
      try {
        // Lightweight checks deliberately use the original URL, not playbackProbeUrl.
        result = await runAccountProbe(key, 'lightweight', () => probeStream(candidate.url));
      } catch {
        result = { state: 'unknown', status: null };
      }
      applyRecheckByUrl(candidate, result);
    }
  })));
  if (dueByUrl.size) saveHarvestState();
}

function startDrain() {
  draining = (async () => {
    while (pending.length) {
      const next = pending.shift();
      try {
        await performRecheck(next.session, next.submittedAt);
        next.resolve();
      } catch (error) {
        next.reject(error);
      }
    }
  })().finally(() => {
    draining = null;
    if (pending.length) startDrain();
  });
}

/** Queue routine or explicit-session intent without dropping overlapping calls. */
export function runNonDetailedRecheck(session = null) {
  if (!harvestConfig().probe) return Promise.resolve();
  const submittedAt = Date.now();
  return new Promise((resolve, reject) => {
    pending.push({ session, submittedAt, resolve, reject });
    if (!draining) startDrain();
  });
}
