// Reddit catalog scraper, ported from VyseTV's IptvScraper.
// Reddit is an optional secondary source; the addon works without it.
// It reads IPTV-related subreddits, pulls Xtream credentials out of post
// bodies (including base64 and paste-site deep links), and returns portals.

const SUBS = ['IPTV_ZONENEW', 'FreeIPTV', 'iptvguru', 'IPTVfree'];
const OAUTH_UA = 'PlayTorrio/1.3.6 (by /u/PlayTorrioApp)';
const OAUTH_CLIENT_IDS = [
  'ohXpoqrZYub1kg', // Slide for Reddit
  'NOe2iKrPPzwscA', // RedReader
  'JrPdG8Z6dkWNxA', // Stealth
];
const UA = 'Mozilla/5.0 (Linux; Android 11; PlayTorrio) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/122.0 Safari/537.36';

const PASTE_DOMAINS = [
  'paste.sh', 'pastebin.com', 'justpaste.it', 'controlc.com',
  'pastes.dev', 'text.is', 'rentry.co',
];

const B64_RE = /aHR0c[a-zA-Z0-9+/=]{10,}/g;
const RAW_PASTE_RE =
  /https?:\/\/(?:paste\.sh|pastebin\.com|justpaste\.it|controlc\.com|pastes\.dev|text\.is|rentry\.co)\/[a-zA-Z0-9#_=/-]+/gi;

const JUNK = ['type=m3u', 'output=ts', 'password=', 'username=', 'password', 'username'];

let tokenCache = { token: null, expiresAt: 0, clientIdx: 0 };

function cleanPortalUrl(raw) {
  let s = String(raw ?? '').trim().replace(/\s+/g, '');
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

function normalizeUnicode(input) {
  let out = '';
  for (const ch of input) {
    const c = ch.codePointAt(0);
    if ((c >= 0x1D400 && c <= 0x1D419) || (c >= 0x1D434 && c <= 0x1D44D)
      || (c >= 0x1D468 && c <= 0x1D481) || (c >= 0x1D5A0 && c <= 0x1D5B9)
      || (c >= 0x1D5D4 && c <= 0x1D5ED) || (c >= 0x1D608 && c <= 0x1D621)
      || (c >= 0x1D670 && c <= 0x1D689)) {
      out += String.fromCharCode(0x41 + ((c - 0x1D400) % 26));
    } else if ((c >= 0x1D41A && c <= 0x1D433) || (c >= 0x1D44E && c <= 0x1D467)
      || (c >= 0x1D482 && c <= 0x1D49B) || (c >= 0x1D5BA && c <= 0x1D5D3)
      || (c >= 0x1D5EE && c <= 0x1D607) || (c >= 0x1D622 && c <= 0x1D63B)
      || (c >= 0x1D68A && c <= 0x1D6A3)) {
      out += String.fromCharCode(0x61 + ((c - 0x1D41A) % 26));
    } else if (c >= 0xFF01 && c <= 0xFF5E) {
      out += String.fromCharCode(c - 0xFEE0);
    } else {
      out += ch;
    }
  }
  return out;
}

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

function finalize(acc, rawUrl, rawUser, rawPass, source, rawPort) {
  let url = cleanPortalUrl(rawUrl);
  const username = cleanCred(rawUser);
  const password = cleanCred(rawPass);
  if (rawPort && /^\d+$/.test(rawPort) && !/:\d+$/.test(url)) {
    const n = Number(rawPort);
    if (n > 0 && n <= 65535) url += `:${n}`;
  }
  if (!/^https?:\/\/[^/\s]+/i.test(url) || url.length < 10) return;
  if (!hasRealHost(url)) return;
  if (username.length < 3 || password.length < 3) return;
  if (/http/i.test(username) || /http/i.test(password)) return;
  const lu = username.toLowerCase();
  const lp = password.toLowerCase();
  if (/\.(?:php|ts|m3u8?|mp4)$/.test(lp) || /\.php$/.test(lu) || lu === 'play') return;
  if (JUNK.some((j) => lu === j || lp === j || lu.includes(j) || lp.includes(j))) return;
  const key = `${url}|${username}`.toLowerCase();
  if (!acc.has(key)) acc.set(key, { url, username, password, source });
}

/** Extract every plausible Xtream portal from arbitrary text. */
export function extractPortals(rawText, source = 'Reddit') {
  const text = String(rawText ?? '');
  if (text.length < 10) return [];
  const normalized = normalizeUnicode(
    text
      // As in decodeXmlEntities(), decode `&amp;` last to avoid unescaping
      // newly exposed entities such as `&amp;quot;` a second time.
      .replaceAll('&quot;', '"')
      .replaceAll('&amp;', '&')
      .replace(/<(?:p|br|div|li|h\d)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  );
  const acc = new Map();

  // 1. URL query params, user first.
  const userFirst = /(https?:\/\/[^?\s"'<]+)\?(?:[^\s"'<]*?&)?(?:username|user|usr|login|account)=([^&\s"'<]+)\s*&(?:[^\s"'<]*?&)?(?:password|pass|pwd)=([^&\s"'<]+)/gi;
  for (const m of normalized.matchAll(userFirst)) finalize(acc, m[1], m[2], m[3], source);

  // 2. URL query params, password first.
  const passFirst = /(https?:\/\/[^?\s"'<]+)\?(?:[^\s"'<]*?&)?(?:password|pass|pwd)=([^&\s"'<]+)\s*&(?:[^\s"'<]*?&)?(?:username|user|usr|login|account)=([^&\s"'<]+)/gi;
  for (const m of normalized.matchAll(passFirst)) finalize(acc, m[1], m[3], m[2], source);

  // 3. Labelled blocks: Portal/Host/URL ... Username ... Password [Port].
  const labelled = /(?:Portal(?:-URL)?|Host(?:\s*URL)?|Panel|Server|Real-URL|URL|M3U(?:-Link)?|Link|Servidor|H[ôo]te|Сервер|🌐|🌍|🔗|📡)\s*[:=➤\-•*|]?\s*(https?:\/\/[^\s<"'\n]+)[\s\S]{1,600}?(?:Username|User|Usr|Usu[áa]rio|Usuario|Utilisateur|Login|Account|Compte|Логин|👤|🗣️)\s*[:=➤\-•*|]?\s*([^\s|<"'\n]+)[\s\S]{1,300}?(?:Password|Pass|Pwd|Senha|Contrase[ñn]a|Clave|Mot\s*de\s*passe|Пароль|🔑|🔒|🔐)\s*[:=➤\-•*|]?\s*([^\s|<"'\n]+)(?:[\s\S]{1,200}?(?:Port|Porta|Puerto|Порт)\s*[:=➤\-•*|]?\s*(\d+))?/gi;
  for (const m of normalized.matchAll(labelled)) finalize(acc, m[1], m[2], m[3], source, m[4]);

  // 4. Stream URI path: http://host:port/live/user/pass/123.ts
  const streamPath = /(https?:\/\/[^\s/]+(?::\d+)?)\/(?:live|movie|series)\/([^/\s]+)\/([^/\s]+)\/\d+/gi;
  for (const m of normalized.matchAll(streamPath)) finalize(acc, m[1], m[2], m[3], source);

  // 5. Line combo: host:user:pass, host|user|pass, host user pass.
  const combo = /(?:^|\n)\s*(https?:\/\/[a-zA-Z0-9.\-_]+(?::\d+)?(?:\/[^\s:|,\t\n]*)?)\s*[:|,\t ]\s*([a-zA-Z0-9_\-.@]+)\s*[:|,\t ]\s*([a-zA-Z0-9_\-.@!#$%^&*+=]+)/g;
  for (const m of normalized.matchAll(combo)) finalize(acc, m[1], m[2], m[3], source);

  return [...acc.values()];
}

async function httpText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json,*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getToken() {
  const now = Date.now();
  if (tokenCache.token && now < tokenCache.expiresAt) return tokenCache.token;
  for (let i = 0; i < OAUTH_CLIENT_IDS.length; i++) {
    const idx = (tokenCache.clientIdx + i) % OAUTH_CLIENT_IDS.length;
    const clientId = OAUTH_CLIENT_IDS[idx];
    const basic = Buffer.from(`${clientId}:`).toString('base64');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch('https://www.reddit.com/api/v1/access_token', {
        method: 'POST',
        headers: {
          'User-Agent': OAUTH_UA,
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'https://oauth.reddit.com/grants/installed_client',
          device_id: 'DO_NOT_TRACK_THIS_DEVICE',
        }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.access_token) {
          tokenCache = {
            token: data.access_token,
            expiresAt: now + (Number(data.expires_in || 3600) - 60) * 1000,
            clientIdx: idx,
          };
          return data.access_token;
        }
      }
    } catch { /* try the next client id */ } finally {
      clearTimeout(timer);
    }
  }
  tokenCache.clientIdx = (tokenCache.clientIdx + 1) % OAUTH_CLIENT_IDS.length;
  tokenCache.token = null;
  tokenCache.expiresAt = 0;
  return null;
}

async function fetchPostsOauth(sub, after, token) {
  const base = `https://oauth.reddit.com/r/${sub}/new?limit=100&sort=new&raw_json=1`;
  const url = after ? `${base}&after=${encodeURIComponent(after)}` : base;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': OAUTH_UA, Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trimStart().startsWith('{')) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPostsRss(sub) {
  const url = `https://www.reddit.com/r/${sub}/new/.rss?limit=25`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': OAUTH_UA, Accept: 'application/atom+xml, application/xml, */*' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const body = await res.text();
    return body.includes('<entry>') ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function decodeXmlEntities(s) {
  return String(s ?? '')
    // Decode the escape introducer last. Otherwise `&amp;lt;` becomes `&lt;`
    // and is immediately decoded a second time into `<`.
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&#32;', ' ')
    .replaceAll('&amp;', '&');
}

/**
 * Parse a paste URL and verify its actual HTTP(S) hostname. A domain is valid
 * only as an exact match or a real subdomain; matching text in the path, query,
 * username, or a lookalike hostname does not count.
 */
function parsePasteUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  // A trailing dot is the fully-qualified form of the same DNS hostname.
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const domain = PASTE_DOMAINS.find((d) => host === d || host.endsWith(`.${d}`));
  return domain ? { parsed, domain } : null;
}

export function isPasteSite(url) {
  return parsePasteUrl(url) !== null;
}

function lastPathSegment(parsed) {
  const path = parsed.pathname || '';
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

export async function fetchPaste(url) {
  const paste = parsePasteUrl(url);
  // Never download an invalid, non-HTTP(S), or non-allowlisted URL. Enforce the
  // allowlist here too, rather than relying only on the caller's isPasteSite().
  if (!paste) return null;

  const { parsed, domain } = paste;
  const path = parsed.pathname || '';
  if (domain === 'pastebin.com' && !path.includes('/raw/')) {
    return httpText(`https://pastebin.com/raw/${lastPathSegment(parsed)}`);
  }
  if (domain === 'pastes.dev') {
    return httpText(`https://api.pastes.dev/${lastPathSegment(parsed)}`);
  }
  if (domain === 'rentry.co' && !path.includes('/raw')) {
    return httpText(`https://rentry.co/${lastPathSegment(parsed)}/raw`);
  }
  if (domain === 'paste.sh') {
    // Encrypted paste.sh links need its client-side decryptor; skip them.
    return null;
  }
  return httpText(parsed.href);
}

function postBodies(posts) {
  const out = [];
  for (const post of posts) {
    const data = post?.data ?? post;
    if (!data) continue;
    const title = String(data.title ?? '');
    const body = `${title} ${String(data.selftext ?? '')}`.trim();
    out.push({ title, body });
  }
  return out;
}

/**
 * Load portals from the IPTV subreddits. This is intentionally best-effort:
 * Reddit rate-limits and sometimes blocks OAuth apps, and the Cloud Vault
 * catalog alone is enough for the addon to work.
 */
export async function loadRedditCatalog({ maxResults = 80, maxDeepLinks = 12 } = {}) {
  const acc = new Map();
  const token = await getToken();
  let deepLinks = 0;

  for (const sub of SUBS) {
    if (acc.size >= maxResults) break;
    let posts = [];

    if (token) {
      const json = await fetchPostsOauth(sub, null, token);
      const children = json?.data?.children;
      if (Array.isArray(children)) posts = children;
    }

    if (!posts.length) {
      const rss = await fetchPostsRss(sub);
      if (rss) {
        const entryRe = /<entry>(.*?)<\/entry>/gs;
        const titleRe = /<title[^>]*>(.*?)<\/title>/s;
        const contentRe = /<content[^>]*>(.*?)<\/content>/s;
        for (const m of rss.matchAll(entryRe)) {
          const entry = m[1];
          const title = decodeXmlEntities(titleRe.exec(entry)?.[1] ?? '');
          const content = decodeXmlEntities(contentRe.exec(entry)?.[1] ?? '')
            .replace(/<(?:p|br|div|li|h\d)[^>]*>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          posts.push({ data: { title, selftext: content } });
        }
      }
    }

    for (const { title, body } of postBodies(posts)) {
      if (acc.size >= maxResults) break;
      for (const p of extractPortals(`${title} ${body}`, 'Reddit')) {
        const key = `${p.url}|${p.username}`.toLowerCase();
        if (!acc.has(key)) acc.set(key, p);
      }
    }

    // Base64-encoded paste links and raw paste links inside post bodies.
    for (const { body } of postBodies(posts)) {
      if (deepLinks >= maxDeepLinks || acc.size >= maxResults) break;
      const links = new Set();
      for (const m of body.matchAll(B64_RE)) {
        try {
          const decoded = Buffer.from(m[0], 'base64').toString('utf8');
          if (decoded.startsWith('http') && isPasteSite(decoded)) links.add(decoded);
          else if (!decoded.startsWith('http') && decoded.includes(':')) {
            for (const p of extractPortals(decoded, 'Reddit (decoded)')) {
              const key = `${p.url}|${p.username}`.toLowerCase();
              if (!acc.has(key)) acc.set(key, p);
            }
          }
        } catch { /* not base64 */ }
      }
      for (const m of body.matchAll(RAW_PASTE_RE)) links.add(m[0]);
      for (const link of [...links].slice(0, 3)) {
        if (deepLinks++ >= maxDeepLinks) break;
        const text = await fetchPaste(link);
        if (!text) continue;
        for (const p of extractPortals(text, 'Reddit (deep)')) {
          const key = `${p.url}|${p.username}`.toLowerCase();
          if (!acc.has(key)) acc.set(key, p);
        }
      }
    }
  }

  return [...acc.values()].slice(0, maxResults);
}
