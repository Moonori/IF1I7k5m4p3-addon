// Addon configuration passed through the Stremio install URL.
// The whole config is a JSON object, base64url-encoded into the path:
//   /<base64url(config)>/manifest.json
// With no config the defaults apply, so the addon works on a bare
// /manifest.json install (auto-discovery on).

const DEFAULTS = {
  // ── Sources ──
  autoDiscover: true,   // use the public VyseTV Cloud Vault catalog
  redditCatalog: false, // also scrape Reddit IPTV posts (slower, optional)
  xtreamUrl: '',        // optional user-owned Xtream portal
  xtreamUser: '',
  xtreamPass: '',
  m3uUrl: '',           // optional user M3U playlist
  xmltvUrl: '',         // optional XMLTV guide for the M3U playlist

  // ── Matching ──
  englishOnly: true,    // prefer English feeds
  strictEnglish: false, // if true, never fall back to non-English F1 feeds
  epg: true,            // read each feed's TV guide to confirm the session
  probe: true,          // liveness-probe candidate streams
  proxy: true,          // relay streams through the addon (fixes UA/Range/HLS)
  maxStreams: 20,
  firstRunWaitMs: 7000, // how long a first request waits for the auto-scan
  pastHours: 6,         // show sessions that started up to N hours ago
  aheadDays: 14,        // look this many days ahead for sessions
};

const ALLOWED_KEYS = Object.keys(DEFAULTS);

function asBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  return v === true || v === 'true' || v === 1 || v === '1';
}

export function parseConfig(raw) {
  if (!raw || raw === 'none' || raw === '{}') return { ...DEFAULTS };
  let obj;
  try {
    const b64 = String(raw).replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(b64, 'base64').toString('utf8');
    obj = JSON.parse(json);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  } catch {
    return null;
  }

  const cfg = { ...DEFAULTS };
  for (const k of ALLOWED_KEYS) {
    if (obj[k] === undefined || obj[k] === null) continue;
    if (typeof DEFAULTS[k] === 'boolean') cfg[k] = asBool(obj[k], DEFAULTS[k]);
    else if (typeof DEFAULTS[k] === 'number') {
      const n = Number(obj[k]);
      if (Number.isFinite(n) && n >= 0) cfg[k] = n;
    } else cfg[k] = String(obj[k]).slice(0, 2048);
  }

  cfg.maxStreams = Math.max(1, Math.min(50, Math.floor(cfg.maxStreams || 20)));
  cfg.firstRunWaitMs = Math.max(0, Math.min(20000, Math.floor(cfg.firstRunWaitMs || 0)));
  cfg.pastHours = Math.max(0, Math.min(72, cfg.pastHours));
  cfg.aheadDays = Math.max(1, Math.min(30, cfg.aheadDays));

  // A config that turns auto-discovery off must supply at least one source.
  if (!cfg.autoDiscover && !cfg.xtreamUrl && !cfg.m3uUrl) return null;
  return cfg;
}

export function encodeConfig(cfg) {
  const clean = {};
  for (const k of ALLOWED_KEYS) {
    const v = cfg[k];
    if (v === undefined || v === null) continue;
    const def = DEFAULTS[k];
    if (typeof def === 'boolean' && v === def) continue;
    if (typeof def === 'number' && v === def) continue;
    if (typeof def === 'string' && v === '') continue;
    clean[k] = v;
  }
  return Buffer.from(JSON.stringify(clean), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export { DEFAULTS };
