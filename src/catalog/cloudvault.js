// Public Xtream portal catalog — the same "Cloud Vault" database VyseTV ships with.
// It is a gzipped CSV of (host, username, password, ...). Nothing is invented here:
// the addon only reuses the public catalog URLs found in VyseTV's IptvScraper.

import zlib from 'node:zlib';

export const CLOUD_VAULT_PRIMARY =
  'https://pub-38f23eb5f3304328b9774fadfa233a38.r2.dev/xtreamity-plus-db.csv.gz';
export const CLOUD_VAULT_BACKUP =
  'https://s3.us-west-004.backblazeb2.com/Xtream-STBemu/xtreamity-plus-db.csv.gz';

const UA = 'Mozilla/5.0 (Linux; Android 11; PlayTorrio) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/122.0 Safari/537.36';

const JUNK = ['type=m3u', 'output=ts', 'password=', 'username=', 'password', 'username'];

/** CSV line splitter that understands double-quoted fields. */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function cleanPortalUrl(raw) {
  let s = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return '';
  const q = s.indexOf('?');
  if (q >= 0) s = s.slice(0, q);
  if (s.includes('@')) s = `http://${s.slice(s.lastIndexOf('@') + 1)}`;
  s = s.replace(
    /\/(?:get|live|movie|series|portal|c|index|playlist|player_api|xmltv|index\.php|portal\.php)\.php$/i,
    '',
  );
  while (s.endsWith('/')) s = s.slice(0, -1);
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s;
}

function cleanCred(raw) {
  let s = String(raw ?? '').trim();
  while (/^[=:➤•]/.test(s)) s = s.slice(1).trim();
  s = s.split(/[\s\n&?|<>]/)[0] ?? '';
  return s.replace(/[,;]+$/, '');
}

/** A real portal host has a dotted name or is an IP literal; single labels are junk. */
function hasRealHost(url) {
  try {
    const h = new URL(url).hostname;
    if (!h) return false;
    if (h.startsWith('[')) return true; // IPv6 literal
    return h.includes('.');
  } catch {
    return false;
  }
}

/** Turn a CSV row into a validated portal, or null. */
export function portalFromRow(row, source = 'Cloud Vault') {
  if (!Array.isArray(row) || row.length < 3) return null;
  const url = cleanPortalUrl(row[0]);
  const username = cleanCred(row[1]);
  const password = cleanCred(row[2]);
  if (!/^https?:\/\/[^/\s]+/i.test(url) || url.length < 10) return null;
  if (!hasRealHost(url)) return null;
  if (username.length < 3 || password.length < 3) return null;
  if (/http/i.test(username) || /http/i.test(password)) return null;
  const lu = username.toLowerCase();
  const lp = password.toLowerCase();
  if (/\.(?:php|ts|m3u8?|mp4)$/.test(lp) || /\.php$/.test(lu) || lu === 'play') return null;
  if (JUNK.some((j) => lu === j || lp === j || lu.includes(j) || lp.includes(j))) return null;
  return { url, username, password, source };
}

export function parsePortalCsv(text, source = 'Cloud Vault') {
  const seen = new Set();
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = portalFromRow(parseCsvLine(line), source);
    if (!p) continue;
    // VyseTV dedupes on the credential pair; host+user also keeps alternate
    // mirrors of the same account, which is useful when one mirror is down.
    const key = `${p.url}|${p.username}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

async function fetchBytes(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: '*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** Download and parse the public Cloud Vault catalog. Tries the R2 copy, then Backblaze. */
export async function loadCloudVault({ timeoutMs = 25000 } = {}) {
  let lastErr;
  for (const url of [CLOUD_VAULT_PRIMARY, CLOUD_VAULT_BACKUP]) {
    try {
      const bytes = await fetchBytes(url, timeoutMs);
      if (!bytes.length) throw new Error('empty catalog');
      let text;
      // R2 serves .gz; Backblaze may serve the same bytes. Sniff the gzip magic.
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        text = zlib.gunzipSync(bytes).toString('utf8');
      } else {
        text = bytes.toString('utf8');
      }
      const portals = parsePortalCsv(text);
      if (portals.length) return portals;
      throw new Error('catalog contained no usable portals');
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('Cloud Vault unavailable');
}
