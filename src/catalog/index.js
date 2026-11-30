// Combined portal catalog: Cloud Vault (always), Reddit (optional), plus test
// overrides (F1_CATALOG_FILE / F1_CATALOG_URL). Results are cached in memory.

import fs from 'node:fs/promises';
import { loadCloudVault } from './cloudvault.js';
import { loadRedditCatalog } from './reddit.js';

const TTL_MS = Number(process.env.F1_CATALOG_TTL_MS || 6 * 3600 * 1000);

let cache = { at: 0, portals: [] };
let inflight = null;

function normalizePortal(raw) {
  if (!raw) return null;
  const url = String(raw.url ?? raw.host ?? raw.portal ?? (Array.isArray(raw) ? raw[0] : '') ?? '')
    .trim().replace(/\/+$/, '');
  const username = String(raw.username ?? raw.user ?? (Array.isArray(raw) ? raw[1] : '') ?? '').trim();
  const password = String(raw.password ?? raw.pass ?? (Array.isArray(raw) ? raw[2] : '') ?? '').trim();
  if (!/^https?:\/\//i.test(url) || !username || !password) return null;
  return { url, username, password, source: String(raw.source ?? 'Catalog') };
}

function dedupe(portals) {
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

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function loadOverride() {
  const file = process.env.F1_CATALOG_FILE;
  const url = process.env.F1_CATALOG_URL;
  if (!file && !url) return null;
  let text;
  if (file) text = await fs.readFile(file, 'utf8');
  else {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
    text = await res.text();
  }
  const parsed = JSON.parse(text);
  const rows = Array.isArray(parsed) ? parsed : (parsed.portals ?? []);
  return rows.map(normalizePortal).filter(Boolean);
}

/** Load the portal catalog, using a fresh in-memory copy when possible. */
export async function loadCatalog({ reddit = false, force = false } = {}) {
  if (!force && cache.portals.length && Date.now() - cache.at < TTL_MS) {
    return cache.portals;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    const override = await loadOverride().catch(() => null);
    if (override) {
      cache = { at: Date.now(), portals: dedupe(override) };
      return cache.portals;
    }

    const jobs = [loadCloudVault()];
    if (reddit) jobs.push(loadRedditCatalog());
    const results = await Promise.allSettled(jobs);
    const portals = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) portals.push(...r.value);
    }
    if (portals.length) cache = { at: Date.now(), portals: dedupe(portals) };
    return cache.portals;
  })().finally(() => { inflight = null; });

  return inflight;
}
