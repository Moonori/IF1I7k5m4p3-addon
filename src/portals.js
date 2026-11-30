// Minimal Xtream-Codes player_api client shared by the auto-harvester and the
// user's own portal config. Same endpoints VyseTV's IptvClient calls.

const UA = 'VLC/3.0.20 LibVLC/3.0.20';
const enc = encodeURIComponent;

export function normalizeUrl(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

async function request(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function api(portal, params, timeoutMs) {
  const base = normalizeUrl(portal.url);
  const qs = new URLSearchParams({ username: portal.username, password: portal.password, ...params });
  const text = await request(`${base}/player_api.php?${qs}`, timeoutMs);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Check the portal login. Returns a verified portal or null. */
export async function verifyPortal(portal, { timeoutMs = 7000 } = {}) {
  const body = await api(portal, {}, timeoutMs);
  if (!body || typeof body !== 'object') return null;
  const info = body.user_info ?? body;
  const auth = String(info?.auth ?? '');
  const status = String(info?.status ?? '').toLowerCase();
  const ok = auth === '1' || status === 'active' || Object.hasOwn(body, 'user_info');
  if (!ok) return null;
  return {
    ...portal,
    url: normalizeUrl(portal.url),
    name: String(info?.username ?? portal.username),
    expiry: info?.exp_date ?? null,
    maxConnections: String(info?.max_connections ?? '1'),
    activeConnections: String(info?.active_cons ?? '0'),
    alive: true,
    checkedAt: Date.now(),
  };
}

/** Live streams for a portal. */
export async function getLiveStreams(portal, { timeoutMs = 15000 } = {}) {
  const arr = await api(portal, { action: 'get_live_streams' }, timeoutMs);
  if (!Array.isArray(arr)) return [];
  return arr
    .map((o) => ({
      id: String(o.stream_id ?? o.id ?? ''),
      name: String(o.name ?? o.title ?? ''),
      icon: String(o.stream_icon ?? o.cover ?? ''),
      categoryId: String(o.category_id ?? ''),
      epgChannelId: String(o.epg_channel_id ?? ''),
      containerExt: String(o.container_extension ?? 'ts') || 'ts',
    }))
    .filter((s) => s.id && s.name);
}

function decodeB64(value) {
  const s = String(value ?? '');
  if (!s) return '';
  try { return Buffer.from(s, 'base64').toString('utf8').trim(); } catch { return s; }
}

function parseTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 1_000_000_000) return new Date(n * 1000);
  const d = new Date(String(value).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** get_short_epg for one stream; returns [{title, desc, start, stop, lang}]. */
export async function shortEpg(portal, streamId, { limit = 4, timeoutMs = 9000 } = {}) {
  if (!streamId) return [];
  const body = await api(portal, {
    action: 'get_short_epg',
    stream_id: streamId,
    limit: String(limit),
  }, timeoutMs);
  if (!body) return [];
  const list = Array.isArray(body) ? body : (body.epg_listings ?? []);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list) {
    const start = parseTimestamp(e.start_timestamp ?? e.start);
    const stop = parseTimestamp(e.stop_timestamp ?? e.end);
    if (!start || !stop) continue;
    out.push({
      title: decodeB64(e.title),
      desc: decodeB64(e.description ?? e.desc),
      start,
      stop,
      lang: e.lang ?? e.language ?? null,
    });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

export function streamUrl(portal, stream, ext = 'ts') {
  const base = normalizeUrl(portal.url);
  const e = stream.containerExt || ext || 'ts';
  return `${base}/live/${enc(portal.username)}/${enc(portal.password)}/${enc(stream.id)}.${e}`;
}
