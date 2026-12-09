// Matching logic ported from VyseTV:
//  - F1 keyword matching with word boundaries   (hardcoded_channels.dart)
//  - language/quality tags from channel names   (live_tv.dart HitTags)
//  - EPG scoring around session time            (match_finder.dart)
//  - partial-content liveness probing           (iptv_network.dart IptvAliveChecker)

// ── F1 channel keywords ──────────────────────────────────────────────────

export const F1_KEYWORDS = [
  'f1', 'formula 1', 'formula one', 'f1 tv', 'f1tv', 'sky f1',
  'sky sports f1', 'grand prix', 'fia f1', 'f1 live', 'f1 racing',
];

export const F1_EXCLUDE = [
  'f2', 'f3', 'formula 2', 'formula 3', 'formula e', 'motogp', 'moto gp',
  'moto2', 'moto3', 'nascar', 'indycar', 'indy car', 'wrc', 'rally',
  'wsbk', 'superbike', 'ufc', 'wwe', 'nba', 'nfl', 'nhl', 'boxing', 'darts',
  'cycling', 'horse racing', 'greyhound', 'karting', 'drag racing',
];

export function matchesKeywords(streamName, keywords = F1_KEYWORDS, exclude = []) {
  const lower = String(streamName ?? '').toLowerCase();
  for (const ex of exclude) {
    if (!ex) continue;
    const e = ex.toLowerCase().trim();
    if (e.length <= 3) {
      if (new RegExp(`(?:^|[^a-z0-9])${escapeRe(e)}(?:$|[^a-z0-9])`).test(lower)) return false;
    } else if (lower.includes(e)) {
      return false;
    }
  }
  for (const kw of keywords) {
    const k = String(kw ?? '').toLowerCase().trim();
    if (!k) continue;
    if (k.length <= 3) {
      if (new RegExp(`(?:^|[^a-z0-9])${escapeRe(k)}(?:$|[^a-z0-9])`).test(lower)) return true;
    } else if (lower.includes(k)) {
      return true;
    }
  }
  return false;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isF1Channel(name) {
  return matchesKeywords(name, F1_KEYWORDS, F1_EXCLUDE);
}

// ── tags from channel names: "EN: Sky Sports F1 HD" → EN / HD ────────────

const LANGS = new Set([
  'AR', 'EN', 'FR', 'TR', 'ES', 'DE', 'IT', 'PT', 'NL', 'PL', 'RU', 'UK', 'US',
  'CA', 'MENA', 'FA', 'UR', 'HI', 'IN', 'BR', 'MX', 'GR', 'RO', 'AL', 'SE', 'NO',
  'DK', 'FI', 'KU', 'HE', 'ID', 'MY', 'PH', 'AF', 'BE', 'CH', 'AT', 'KR', 'JP',
  'AU', 'NZ', 'IE', 'ZA', 'SG', 'HK', 'TW', 'TH', 'VN', 'CN', 'HU', 'CZ', 'SK',
  'BG', 'HR', 'RS', 'SI', 'LT', 'LV', 'EE', 'UA', 'IL', 'SA', 'AE', 'EG', 'MA',
]);

export function tagsOf(name) {
  const tokens = String(name ?? '').toUpperCase().split(/[^A-Z0-9+]+/).filter(Boolean);
  const number = tokens.find((t) => /^\d{1,2}$/.test(t)) ?? null;
  const lang = tokens.find((t) => LANGS.has(t)) ?? null;
  let quality = null;
  if (tokens.some((t) => t === '4K' || t === 'UHD')) quality = '4K';
  else if (tokens.some((t) => t === 'FHD' || t === '1080' || t === '1080P')) quality = 'FHD';
  else if (tokens.includes('HD')) quality = 'HD';
  else if (tokens.includes('SD')) quality = 'SD';
  return { number, lang, quality };
}

const ENGLISH_LANGS = new Set(['EN', 'ENG', 'US', 'USA', 'UK', 'GB', 'GBR', 'CA', 'AU', 'NZ', 'IE', 'ZA']);

const ENGLISH_HINTS = [
  /\b(en|eng|english)\b/i,
  /\b(sky sports? f1|sky f1|f1 tv|f1tv)\b/i,
  /\b(tnt sports|channel 4|espn|fox sports|kayo|optus|stan sport)\b/i,
  /\b(10|ten) ?play\b/i,
  /\b(uk|gb|usa?|australia|canada|ireland)\b/i,
];

/** 'en' | 'other' | 'unknown' */
export function languageOf(name, epgLang = null) {
  if (epgLang) {
    const l = String(epgLang).trim().toLowerCase();
    if (/^(en|eng|english)\b/.test(l)) return 'en';
    if (/^[a-z]{2,3}(?:[-_][a-z]{2,4})?$/.test(l)) return 'other';
  }
  const t = tagsOf(name);
  if (t.lang) return ENGLISH_LANGS.has(t.lang) ? 'en' : 'other';
  const n = String(name ?? '');
  if (ENGLISH_HINTS.some((re) => re.test(n))) return 'en';
  return 'unknown';
}

export function likelyEnglish(name, xmltvLang = null) {
  return languageOf(name, xmltvLang) === 'en';
}

// ── quality / priority ───────────────────────────────────────────────────

export function qualityRank(nameOrQuality) {
  const q = nameOrQuality === '4K' || nameOrQuality === 'FHD' || nameOrQuality === 'HD'
    || nameOrQuality === 'SD'
    ? nameOrQuality
    : tagsOf(nameOrQuality).quality;
  return { '4K': 4, FHD: 3, HD: 2, SD: 1 }[q] ?? 0;
}

/** Higher is better. Used to pick which channels to probe per portal. */
export function channelPriority(name) {
  const n = String(name ?? '');
  let score = 0;
  if (/\bsky sports? f1\b|\bsky f1\b/i.test(n)) score += 50;
  if (/\bf1 tv\b|\bf1tv\b/i.test(n)) score += 45;
  if (/\bformula 1\b|\bformula one\b/i.test(n)) score += 35;
  if (/\bf1\b/i.test(n)) score += 25;
  if (/\bgrand prix\b/i.test(n)) score += 15;
  if (languageOf(n) === 'en') score += 15;
  if (/\b(ppv|event|live)\b/i.test(n)) score += 8;
  return score + qualityRank(n);
}

// ── EPG matching: does a guide entry cover this session and name it? ─────

const GENERIC = new Set([
  'united', 'city', 'real', 'club', 'sporting', 'athletic', 'atletico',
  'inter', 'state', 'university', 'town', 'county', 'rovers', 'wanderers',
  'olympique', 'racing', 'deportivo', 'sport', 'sports', 'team', 'new',
  'saint', 'formula', 'grand', 'prix', 'live', 'coverage', 'race', 'races',
  'qualifying', 'practice', 'sprint', 'shootout', 'session',
]);

export function fold(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function tokensOf(s) {
  return fold(s).split(' ').filter((t) => t.length >= 4 && !GENERIC.has(t));
}

function mentions(text, toks) {
  return toks.some((t) => (t.length >= 6 ? text.includes(t) : text.includes(` ${t} `)));
}

/**
 * Score an XMLTV programme (or Xtream short-EPG entry) against a session.
 * Returns 0..3; >= 1 means the guide names the session.
 */
export function epgScore(programme, session) {
  if (!programme || !session) return 0;
  const from = new Date(session.start.getTime() - 30 * 60 * 1000);
  const to = new Date(session.end.getTime() + 60 * 60 * 1000);
  if (programme.start > to || programme.stop < from) return 0;
  const text = ` ${fold(`${programme.title ?? ''} ${programme.desc ?? ''}`)} `;
  const want = [...new Set([
    ...tokensOf(session.shortName),
    ...tokensOf(session.circuit),
    ...tokensOf(session.raceName),
  ])];
  let score = 0;
  for (const t of want) if (text.includes(t)) score++;
  const label = fold(session.label ?? '');
  const type = fold(session.type ?? '');
  if ((label && text.includes(` ${label} `)) || (type && text.includes(` ${type} `))) score++;
  return Math.min(score, 3);
}

/** Extra signal: the guide title itself mentions Formula 1 / Grand Prix. */
export function epgLooksLikeF1(programme) {
  const text = fold(`${programme?.title ?? ''} ${programme?.desc ?? ''}`);
  return /\b(formula 1|formula one|f1|grand prix)\b/.test(text);
}

// ── liveness probing (Range GET + format sniffing) ───────────────────────

const MIN_BYTES = 16 * 1024;
const MAX_BYTES = 64 * 1024;
const PROBE_TIMEOUT = 8000;

/**
 * Probe one stream URL and report why it failed.
 *
 * A portal with `max_connections=1` answers 401/429 while its only slot is in
 * use. That means the account is busy, not that the channel is dead, so the
 * harvester must not poison the cache with those feeds. Returns:
 *   { state: 'alive' | 'dead' | 'busy' | 'unknown', status: number | null }
 */
export async function probeStream(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
        Accept: '*/*',
        // Ask the portal to close this socket as soon as we are done. A
        // keep-alive socket can keep the account's only slot marked active
        // long after the probe, blocking real playback.
        Connection: 'close',
        Range: `bytes=0-${MAX_BYTES - 1}`,
      },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (res.status === 401 || res.status === 429) {
      return { state: 'busy', status: res.status };
    }
    if (res.status !== 206 && (res.status < 200 || res.status >= 300)) {
      return { state: 'dead', status: res.status };
    }
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (/(text\/html|application\/json|text\/xml|text\/plain)/.test(ct)) {
      return { state: 'dead', status: res.status };
    }
    const reader = res.body?.getReader();
    if (!reader) return { state: 'dead', status: res.status };
    const chunks = [];
    let size = 0;
    try {
      while (size < MIN_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
    } catch { /* partial body is fine */ }
    try { await reader.cancel(); } catch { /* ignore */ }
    const buf = Buffer.concat(chunks);
    if (size === 0) return { state: 'dead', status: res.status };

    const isM3U8 = ct.includes('mpegurl') || url.toLowerCase().includes('.m3u8');
    if (isM3U8) {
      return {
        state: buf.subarray(0, 1024).toString('utf8').includes('#EXTM3U') ? 'alive' : 'dead',
        status: res.status,
      };
    }

    if (buf[0] === 0x47) {
      let ok = true;
      let n = 0;
      for (let i = 0; i + 188 <= buf.length && n < 10; i += 188, n++) {
        if (buf[i] !== 0x47) { ok = false; break; }
      }
      if (ok && n >= 3) return { state: 'alive', status: res.status };
    }
    const s4 = buf.length >= 4 ? buf.subarray(0, 4).toString('latin1') : '';
    if (s4 === 'ftyp') return { state: 'alive', status: res.status };
    const s7 = buf.length >= 7 ? buf.subarray(0, 7).toString('latin1') : '';
    if (s7 === '#EXTM3U' || s7.startsWith('#EXT')) return { state: 'alive', status: res.status };
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { state: 'alive', status: res.status };
    if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return { state: 'alive', status: res.status };
    if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] >= 0xb0) return { state: 'alive', status: res.status };
    if (size >= 32 * 1024) return { state: 'alive', status: res.status };
    return { state: 'dead', status: res.status };
  } catch {
    // A timeout, reset socket, or aborted connection is inconclusive. Only
    // explicit HTTP/media evidence may mark a previously working feed dead.
    return { state: 'unknown', status: null };
  } finally {
    clearTimeout(timer);
    // Abort after cancel too: this destroys the socket instead of leaving the
    // response body half-open on the portal's connection counter.
    try { ctrl.abort(); } catch { /* ignore */ }
  }
}

export async function isAlive(url) {
  return (await probeStream(url)).state === 'alive';
}

// ── concurrency-limited mapping ──────────────────────────────────────────

export async function mapLimited(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
