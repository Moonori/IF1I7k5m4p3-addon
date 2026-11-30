// Xtream-Codes player_api client — for portals the user has their own credentials for.
// Login, live categories/streams, short EPG (same endpoints VyseTV's IptvClient uses).

import { normalizeUrl } from '../portals.js';

const UA = 'VLC/3.0.20 LibVLC/3.0.20';
const CACHE_MS = 30 * 60 * 1000;
const cache = new Map(); // key -> { at, data }

const enc = encodeURIComponent;

async function api(baseUrl, params, timeoutMs = 15000) {
  const qs = new URLSearchParams(params).toString();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/player_api.php?${qs}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*' },
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Live streams. Cached per portal. */
export async function getLiveStreams(cfg) {
  const base = normalizeUrl(cfg.xtreamUrl);
  const key = `${base}|${cfg.xtreamUser}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  const params = { username: cfg.xtreamUser, password: cfg.xtreamPass, action: 'get_live_streams' };
  const arr = await api(base, params);
  const streams = (Array.isArray(arr) ? arr : [])
    .map((o) => ({
      id: String(o.stream_id ?? o.id ?? ''),
      name: String(o.name ?? o.title ?? ''),
      icon: String(o.stream_icon ?? o.cover ?? ''),
      categoryId: String(o.category_id ?? ''),
      epgChannelId: String(o.epg_channel_id ?? '')
    }))
    .filter((s) => s.id);

  const data = { base, streams };
  cache.set(key, { at: Date.now(), data });
  return data;
}

export function streamUrl(base, cfg, stream, ext = 'ts') {
  return `${base}/live/${enc(cfg.xtreamUser)}/${enc(cfg.xtreamPass)}/${stream.id}.${ext}`;
}

/** get_short_epg for one stream; returns [{title, desc, start, stop}] (base64-decoded titles). */
export async function shortEpg(base, cfg, streamId, limit = 4) {
  try {
    const root = await api(base, {
      username: cfg.xtreamUser, password: cfg.xtreamPass,
      action: 'get_short_epg', stream_id: streamId, limit
    }, 10000);
    const list = Array.isArray(root) ? root : (root?.epg_listings ?? []);
    const dec = (v) => {
      const s = String(v ?? '');
      if (!s) return '';
      try { return Buffer.from(s, 'base64').toString('utf8').trim(); } catch { return s; }
    };
    const ts = (v) => {
      const n = Number(v);
      if (n > 1e9) return new Date(n * 1000);
      const t = new Date(String(v ?? '').replace(' ', 'T'));
      return isNaN(t) ? null : t;
    };
    return list.map((e) => ({
      title: dec(e.title),
      desc: dec(e.description),
      start: ts(e.start_timestamp ?? e.start),
      stop: ts(e.stop_timestamp ?? e.end)
    })).filter((p) => p.start && p.stop);
  } catch {
    return [];
  }
}
