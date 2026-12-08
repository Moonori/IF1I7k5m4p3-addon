// One completion-driven scheduler for every background media probe. Accounts
// hold their queued work until it drains; different accounts share two slots.

import { normalizeUrl } from './portals.js';

const MAX_ACTIVE_ACCOUNTS = 2;
const accounts = new Map();
const waiting = [];
let activeAccounts = 0;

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

function pump() {
  while (activeAccounts < MAX_ACTIVE_ACCOUNTS && waiting.length) {
    const account = waiting.shift();
    account.queued = false;
    if (!account.tasks.length) {
      if (accounts.get(account.key) === account) accounts.delete(account.key);
      continue;
    }
    account.active = true;
    activeAccounts += 1;
    void drainAccount(account);
  }
}

async function drainAccount(account) {
  try {
    // Tasks appended while this loop awaits are drained before the account
    // releases its global slot, so pending URLs cannot be orphaned.
    while (account.tasks.length) {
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
    if (accounts.get(account.key) === account) accounts.delete(account.key);
    pump();
  }
}

/** Queue one probe unit. Every returned promise settles, including on errors. */
export function scheduleProbe(account, fn) {
  const key = typeof account === 'string' ? account : canonicalAccountKey(account);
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
