// Signed stream relay. IPTV portals frequently reject the player's user agent
// or require a VLC UA / Range request. Relaying also lets us rewrite HLS
// playlists so every segment keeps working through the addon.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import dns from 'node:dns/promises';

const UA = 'VLC/3.0.20 LibVLC/3.0.20';

// Path traversal guard: the secret file must resolve inside the working dir.
function resolveSecretFile() {
  const configured = process.env.PROXY_SECRET_FILE
    || path.join(process.cwd(), 'data', 'proxy-secret');
  const resolved = path.resolve(configured);
  const root = path.resolve(process.cwd());
  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    throw new Error(`PROXY_SECRET_FILE escapes the working directory: ${configured}`);
  }
  return resolved;
}
const SECRET_FILE = resolveSecretFile();

function loadSecret() {
  if (process.env.PROXY_SECRET) return process.env.PROXY_SECRET;
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 16) return s;
  } catch { /* create it below */ }
  const s = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    fs.writeFileSync(SECRET_FILE, s, { encoding: 'utf8', mode: 0o600 });
  } catch { /* ephemeral secret is still usable */ }
  return s;
}

const SECRET = loadSecret();

/** Shared instance secret: signs proxy URLs and encrypts the harvest cache. */
export function getSecret() {
  return SECRET;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}

function hmac(payload) {
  return b64url(crypto.createHmac('sha256', SECRET).update(payload).digest());
}

export function signUrl(url) {
  const payload = b64url(Buffer.from(String(url), 'utf8'));
  return `${payload}.${hmac(payload)}`;
}

export function verifyToken(token) {
  const raw = String(token ?? '');
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = hmac(payload);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const url = fromB64url(payload).toString('utf8');
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

export function proxyUrl(base, url) {
  const b = String(base || '').replace(/\/+$/, '');
  return `${b}/proxy/${signUrl(url)}`;
}

// ── SSRF guard ───────────────────────────────────────────────────────────

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;          // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true;          // private
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a === 203 && b === 113) return true;          // TEST-NET-3
    if (a === 192 && b === 0 && ip.endsWith('.2')) return true; // TEST-NET-1
    if (a >= 224) return true;                        // multicast + reserved
    if (a === 255) return true;                       // broadcast
    return false;
  }
  if (net.isIPv6(ip)) {
    const h = ip.toLowerCase();
    if (h === '::1' || h === '::' || h === '::ffff:0:0') return true;
    if (h.startsWith('fc') || h.startsWith('fd')) return true; // ULA
    if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) return true; // link-local
    if (h.startsWith('::ffff:')) return isPrivateIp(h.slice(7)); // IPv4-mapped
    if (h.startsWith('64:ff9b:')) return isPrivateIp(h.slice(8)); // NAT64 well-known prefix
    if (h.startsWith('100::') || h.startsWith('2001:db8:')) return true; // discard + doc
    if (h.startsWith('ff0')) return true;             // multicast
    return false;
  }
  return false;
}

// Hosts that resolve to loopback/private addresses from the public internet.
const REBINDING_HOSTS = new Set([
  'lvh.me', 'lvh.tv', 'localtest.me', 'local.host', 'nip.io', 'sslip.io',
  '127-0-0-1.sslip.io', 'vcap.me', 'whonow.org', 'reloady.net',
  '1.0.0.127.in-addr.arpa', 'localhost.host', 'customer1.app.localhost.by',
]);

const dnsCache = new Map(); // host -> { at, blocked }
// DNS result cached for an hour: a short TTL lets an attacker rebind a domain
// to a private address between our check and the upstream fetch.
const DNS_CACHE_MS = 60 * 60 * 1000;

async function hostBlocked(host) {
  if (process.env.ALLOW_PRIVATE_STREAMS === '1') return false;
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (net.isIP(h)) return isPrivateIp(h);
  // Every label-numeric subdomain of nip.io/sslip.io style services encodes an IP.
  if (REBINDING_HOSTS.has(h)) return true;
  if ((h.endsWith('.nip.io') || h.endsWith('.sslip.io') || h.endsWith('.lvh.me')
    || h.endsWith('.localtest.me') || h.endsWith('.vcap.me')) && /\d+\.\d+\.\d+\.\d+/.test(h)) {
    return true;
  }
  const hit = dnsCache.get(h);
  if (hit && Date.now() - hit.at < DNS_CACHE_MS) return hit.blocked;
  let blocked = false;
  try {
    const addrs = await dns.lookup(h, { all: true });
    blocked = addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address));
  } catch {
    blocked = false; // let fetch produce the network error
  }
  dnsCache.set(h, { at: Date.now(), blocked });
  return blocked;
}

// ── HLS rewriting ────────────────────────────────────────────────────────

function rewritePlaylist(text, playlistUrl, base) {
  const baseUrl = new URL(playlistUrl);
  return String(text).split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI=(?:"([^"]*)"|'([^']*)')/g, (m, a, b) => {
        const uri = a ?? b ?? '';
        try {
          return `URI="${proxyUrl(base, new URL(uri, baseUrl).href)}"`;
        } catch {
          return m;
        }
      });
    }
    try {
      return proxyUrl(base, new URL(trimmed, baseUrl).href);
    } catch {
      return line;
    }
  }).join('\n');
}

// ── handler ──────────────────────────────────────────────────────────────

const MAX_REDIRECTS = 5;

export async function handleProxy(c) {
  const target = verifyToken(c.req.param('token'));
  if (!target) return c.text('Invalid proxy token', 403);

  let u;
  try { u = new URL(target); } catch { return c.text('Invalid URL', 400); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return c.text('Invalid protocol', 400);

  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
  };
  const range = c.req.header('range');
  if (range) headers.Range = range;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let res;
  let current = target;
  try {
    // Follow redirects manually so every hop is re-checked against the SSRF
    // guard — a malicious portal must not be able to bounce us at the cloud
    // metadata endpoint or any internal service.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const cur = new URL(current);
      headers.Referer = `${cur.protocol}//${cur.host}/`;
      if (await hostBlocked(cur.hostname)) {
        clearTimeout(timer);
        return c.text('Blocked host', 403);
      }
      res = await fetch(current, {
        headers,
        redirect: 'manual',
        signal: ctrl.signal,
      });
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const location = res.headers.get('location');
      if (!location) break;
      try { current = new URL(location, current).href; } catch { break; }
      res.body?.cancel().catch(() => {}); // drain the redirect body
    }
  } catch (e) {
    clearTimeout(timer);
    return c.text(`Upstream error: ${e.message}`, 502);
  }
  clearTimeout(timer);

  if (!res.ok) {
    return c.text(`Upstream HTTP ${res.status}`, res.status === 404 ? 404 : 502);
  }

  const base = process.env.PUBLIC_URL || new URL(c.req.url).origin;
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  const isHls = ct.includes('mpegurl') || /\.m3u8(?:$|\?)/i.test(current);

  if (isHls) {
    const text = await res.text();
    return c.body(rewritePlaylist(text, current, base), 200, {
      'content-type': 'application/vnd.apple.mpegurl',
      'cache-control': 'no-cache, no-store',
      'access-control-allow-origin': '*',
    });
  }

  const outHeaders = {
    'content-type': res.headers.get('content-type') || 'application/octet-stream',
    'cache-control': 'no-cache, no-store',
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
  };
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = res.headers.get(h);
    if (v) outHeaders[h] = v;
  }

  return new Response(res.body, { status: res.status, headers: outHeaders });
}
