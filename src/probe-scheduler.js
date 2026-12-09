// One completion-driven scheduler for every background media probe. Accounts
// hold their queued work until it drains; different accounts share two slots.
// A busy response pauses only that account and never discards its remainder.

import { normalizeUrl } from './portals.js';
import { recordProbeMetric } from './probe-telemetry.js';

const MAX_ACTIVE_ACCOUNTS = 2;
const BUSY_COOLDOWN_MS = 5 * 60 * 1000;
const accounts = new Map();
const waiting = [];
const busyAccounts = new Map();
let activeAccounts = 0;
let busyTimer = null;

function normalizedPortal(raw) {
  const value = normalizeUrl(raw);
  if (!value) return '';
  try {
    const url = new URL(value);
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.href.replace(/\/$/, '');
  } catch {
    return value;
  }
}

/**
 * Canonical scheduling identity for auto portal accounts. Credentials stay in
 * memory and are never logged by this module.
 */
export function canonicalAccountKey(feed = {}) {
  if (feed.portal?.url) {
    return `xtream|${normalizedPortal(feed.portal.url)}|${String(feed.portal.username ?? '').trim()}`;
  }

  // Cached auto candidates should still be safe when portal metadata is absent.
  // Recover the account from a standard Xtream playback URL if possible.
  try {
    const url = new URL(String(feed.url));
    const parts = url.pathname.split('/');
    const live = parts.indexOf('live');
    if (live >= 0 && parts[live + 1]) {
      const base = `${url.origin}${parts.slice(0, live).join('/')}`;
      return `xtream|${normalizedPortal(base)}|${decodeURIComponent(parts[live + 1])}`;
    }
  } catch { /* fall through to a conservative per-feed identity */ }
  return `xtream|unknown|${String(feed.url ?? '')}`;
}

function keyFor(account) {
  return typeof account === 'string' ? account : canonicalAccountKey(account);
}

export function accountBusyUntil(account, now = Date.now()) {
  const key = keyFor(account);
  const until = busyAccounts.get(key) ?? 0;
  if (until <= now) {
    if (until) busyAccounts.delete(key);
    return 0;
  }
  return until;
}

export function isAccountBusy(account, now = Date.now()) {
  return accountBusyUntil(account, now) > 0;
}

function armBusyWake() {
  if (busyTimer) {
    clearTimeout(busyTimer);
    busyTimer = null;
  }
  let next = Infinity;
  for (const account of waiting) {
    const until = accountBusyUntil(account.key);
    if (until) next = Math.min(next, until);
  }
  if (!Number.isFinite(next)) return;
  busyTimer = setTimeout(() => {
    busyTimer = null;
    pump();
  }, Math.max(0, next - Date.now()));
  busyTimer.unref?.();
}

function pump() {
  while (activeAccounts < MAX_ACTIVE_ACCOUNTS && waiting.length) {
    const now = Date.now();
    // A blocked account must not prevent unrelated queued accounts from running.
    const index = waiting.findIndex((account) => !isAccountBusy(account.key, now));
    if (index < 0) break;
    const [account] = waiting.splice(index, 1);
    account.queued = false;
    if (!account.tasks.length) {
      if (accounts.get(account.key) === account) accounts.delete(account.key);
      continue;
    }
    account.active = true;
    activeAccounts += 1;
    void drainAccount(account);
  }
  armBusyWake();
}

async function drainAccount(account) {
  try {
    // Tasks appended while this loop awaits are drained before the account
    // releases its global slot. A busy result preserves the remainder instead.
    while (account.tasks.length && !isAccountBusy(account.key)) {
      const task = account.tasks.shift();
      try {
        task.resolve(await task.fn());
      } catch (error) {
        task.reject(error);
      }
    }
  } finally {
    account.active = false;
    activeAccounts -= 1;
    if (account.tasks.length) {
      if (!account.queued) {
        account.queued = true;
        waiting.push(account);
      }
    } else if (accounts.get(account.key) === account && !account.queued) {
      accounts.delete(account.key);
    }
    pump();
  }
}

/** Queue one probe unit. Every returned promise settles, including on errors. */
export function scheduleProbe(account, fn) {
  const key = keyFor(account);
  return new Promise((resolve, reject) => {
    let entry = accounts.get(key);
    if (!entry) {
      entry = { key, tasks: [], active: false, queued: false };
      accounts.set(key, entry);
    }
    entry.tasks.push({ fn, resolve, reject });
    if (!entry.active && !entry.queued) {
      entry.queued = true;
      waiting.push(entry);
    }
    pump();
  });
}

/** Time a real media request and apply its result to the shared account policy. */
export async function runAccountProbe(account, kind, fn, completedAt = null) {
  const key = keyFor(account);
  const startedAt = Date.now();
  try {
    const result = await fn();
    const durationMs = Date.now() - startedAt;
    recordProbeMetric(kind, result?.state ?? 'unknown', durationMs);
    if (result?.state === 'busy') {
      busyAccounts.set(key, (completedAt ?? Date.now()) + BUSY_COOLDOWN_MS);
      pump();
    }
    return result;
  } catch (error) {
    recordProbeMetric(kind, 'unknown', Date.now() - startedAt);
    throw error;
  }
}

export function schedulerStats(now = Date.now()) {
  let busyCount = 0;
  for (const [key, until] of busyAccounts) {
    if (until <= now) busyAccounts.delete(key);
    else busyCount += 1;
  }
  let queuedTasks = 0;
  for (const account of accounts.values()) queuedTasks += account.tasks.length;
  return {
    activeAccounts,
    waitingAccounts: waiting.length,
    queuedTasks,
    busyAccounts: busyCount,
  };
}
