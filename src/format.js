// Stream presentation helpers.
//
// Stremio renders `name` as the bold first line and `description` as the
// smaller second line. Streams carry name, description, url and the
// `notWebReady` hint required for live HTTP feeds. Never send `title` (Stremio
// aliases it to `description`, so sending both breaks its parser).

import { tagsOf } from './matching.js';
import { isBusyHealth, isRecentlyRechecked, isRecentlyVerified } from './playback-health.js';
import { languageDisplayName } from './media-metadata.js';

// TorBox referral link. Used by the configure page promo/counters and by the
// non-playable status stream that opens it in a browser.
export const TORBOX_REFERRAL =
  'https://torbox.app/subscription?referral=8c0e48b0-1704-4aa7-8216-8b9e21938cdd';

const LANG_NAMES = {
  EN: 'English', ENG: 'English',
  AR: 'Arabic', SA: 'Arabic', AE: 'Arabic', EG: 'Arabic', MA: 'Arabic',
  ES: 'Spanish', DE: 'German', FR: 'French', IT: 'Italian', PT: 'Portuguese',
  NL: 'Dutch', PL: 'Polish', TR: 'Turkish', RU: 'Russian', UK: 'Ukrainian',
  SE: 'Swedish', NO: 'Norwegian', DK: 'Danish', FI: 'Finnish', GR: 'Greek',
  RO: 'Romanian', HU: 'Hungarian', CZ: 'Czech', SK: 'Slovak', BG: 'Bulgarian',
  HR: 'Croatian', RS: 'Serbian', SI: 'Slovenian', LT: 'Lithuanian',
  LV: 'Latvian', EE: 'Estonian', IL: 'Hebrew', FA: 'Persian', UR: 'Urdu',
  HI: 'Hindi', ID: 'Indonesian', MY: 'Malay', PH: 'Filipino', TH: 'Thai',
  VN: 'Vietnamese', CN: 'Chinese', TW: 'Chinese', JP: 'Japanese', KR: 'Korean',
  IN: 'Indian', BR: 'Portuguese', MX: 'Spanish', CA: 'English',
  AU: 'English', NZ: 'English', IE: 'English', ZA: 'English', US: 'English',
  GB: 'English',
};

// Decorative bullets and separators IPTV lists put around channel names.
const EDGE_DECOR = /^[\s#✦✧●○◦•▪▫◉◈★☆*|/\\~=+\-–—:;,]+|[\s#✦✧●○◦•▪▫◉◈★☆*|/\\~=+\-–—:;,]+$/g;

// Superscript/modifier quality tags providers add, e.g. "Sky Sport F1 ᶠʰᵈ".
const MODIFIER_LETTERS =
  /[\u02B0-\u02FF\u1D2C-\u1D6A\u1D9B-\u1DBF\u2070-\u209F]/g;

// Region / source prefixes IPTV lists bolt onto channel names: "UK - Sky Sports F1".
const REGION_PREFIX =
  /^(?:UK|US|USA|CA|AU|NZ|DE|FR|ES|IT|PT|NL|PL|TR|RU|UA|AR|IN|MX|BR|IE|SE|NO|DK|FI|GR|RO|HU|CZ|SK|BG|HR|RS|SI|LT|LV|EE|IL|ZA|VIP|VOD|PPV|HD|FHD|UHD|4K|SD)\s*[-|:]\s+/i;

// Trailing quality/format noise; the quality is shown separately.
const QUALITY_TAIL =
  /(?:[\s\-–—|·/]*(?:\(?\b(?:4K|UHD|FHD|HD|SD|HEVC|H\.?265|H\.?264|AVC|50\s*FPS|60\s*FPS|50FPS|60FPS)\b\)?|\(\s*\d{3,4}p\s*\)))+$/i;

// Trailing or mid-name audio tags such as "(ENG)" or "(English)". Region
// codes like "(UK)"/"(US)" and lone superscript numbers are deliberately not
// in this list: they can identify genuinely different feeds.
const LANGUAGE_WORDS = [...new Set([
  ...Object.values(LANG_NAMES),
  'EN',
  'ENG',
])].sort((a, b) => b.length - a.length).join('|');
const LANGUAGE_TAG = new RegExp(`\\s*\\(\\s*(?:${LANGUAGE_WORDS})\\s*\\)`, 'gi');

// Words that should stay upper-case when we tidy an ALL-CAPS channel name.
const KEEP_UPPER = new Set([
  'F1', 'F1TV', 'F2', 'F3', 'TV', 'HD', 'FHD', 'UHD', '4K', '8K', 'SD', 'HDR',
  'ESPN', 'ABC', 'CBS', 'NBC', 'FOX', 'SKY', 'BBC', 'ITV', 'CCTV', 'USA', 'UK',
  'US', 'GP', 'PPV', 'IPTV', 'MBC', 'OSN', 'DAZN', 'VIA', 'TSN', 'RTL', 'ARD',
  'ZDF', 'ORF', 'SRF', 'NOS', 'SVT', 'DR', 'YLE', 'MTV', 'VTM', 'TF1', 'CANAL',
]);

/** A clean channel name without the quality suffix or list decoration. */
export function cleanChannelName(raw) {
  const original = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return 'Unknown channel';
  let s = original.replace(EDGE_DECOR, '');
  // "¹⁰⁸⁰ᵖ" is a 1080p marker written with superscript characters. Remove
  // that sequence specifically; a lone superscript digit may be a channel
  // number and must stay.
  s = s.replace(/¹⁰⁸⁰/g, ' ');
  s = s.replace(MODIFIER_LETTERS, '');
  s = s.replace(/\s+/g, ' ');
  // The language is shown as a badge, so drop a leading "EN:" style tag.
  s = s.replace(/^(?:EN|ENG|ENGLISH|INGLES|INGLÉS)\s*[:|/\-–—]\s*/i, '');
  // "F1 - Sky Sports F1" -> "Sky Sports F1"; keep "F1 TV" intact.
  s = s.replace(/^F1\s*[-|:]\s+(?=\S)/i, '');
  // "UK - Sky Sports F1" / "VIP: Sky Sports F1" -> "Sky Sports F1".
  s = s.replace(REGION_PREFIX, '');
  s = s.replace(/\s*\|\s*/g, ' | ');
  s = s.replace(QUALITY_TAIL, '');
  s = s.replace(/[\s\-–—|·/]+$/g, '').trim();
  return s || original;
}

/** Title-case a fully upper-case name so the list reads like a TV guide. */
function tidyCase(name) {
  if (/[a-z]/.test(name)) return name; // already has normal casing
  return name.split(/(\s+)/).map((word) => {
    if (!word.trim()) return word;
    const bare = word.replace(/[^A-Za-z0-9]/g, '');
    if (!bare) return word;
    if (/\d/.test(bare) || KEEP_UPPER.has(bare.toUpperCase())) return word.toUpperCase();
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }).join('');
}

/** Normalise a few common brand spellings that IPTV lists shout in caps. */
function fixBrands(name) {
  return name
    .replace(/\bF1TV\b/gi, 'F1 TV')
    .replace(/\bSKY\b/g, 'Sky')
    .replace(/\bSPORTS\b/g, 'Sports')
    .replace(/\bSPORT\b/g, 'Sport');
}

/** Display name: clean separators, drop quality tails, tidy SHOUTING names. */
export function displayName(raw) {
  return fixBrands(tidyCase(cleanChannelName(raw)));
}

/**
 * Identity of a channel, independent of quality markers and language tags.
 * Two feeds share a key when only their resolution/commentary label differs.
 */
export function channelKey(raw) {
  const withoutLanguage = String(raw ?? '').replace(LANGUAGE_TAG, ' ');
  return displayName(withoutLanguage)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Human quality label. FHD is the IPTV term for 1080p. */
export function qualityLabel(quality) {
  return { '4K': '4K', FHD: '1080p', HD: 'HD', SD: 'SD' }[quality] ?? null;
}

export function resolutionLabel(feed) {
  const width = Number(feed?.width);
  const height = Number(feed?.height);
  if (width > 0 && height > 0) return `${width}×${height}`;
  return qualityLabel(feed?.quality);
}

export function languageName(feed) {
  if (Array.isArray(feed?.languages) && feed.languages.length) {
    const code = feed.languages.includes('eng')
      ? 'eng'
      : feed.defaultLanguage ?? feed.languages[0];
    const observed = languageDisplayName(code);
    if (observed) return observed;
  }
  if (feed.english) return 'English';
  const tag = String(feed.langTag || tagsOf(feed.name).lang || '').toUpperCase();
  if (LANG_NAMES[tag]) return LANG_NAMES[tag];
  if (feed.lang === 'other') return 'Non-English';
  return null;
}

/** When a session is not on air yet: "Starts in 45 min" / "Sun 14:00" / "Ended". */
function scheduleLabel(session) {
  const start = session?.start instanceof Date ? session.start : new Date(session?.start ?? NaN);
  const end = session?.end instanceof Date ? session.end : new Date(session?.end ?? NaN);
  if (Number.isNaN(start.getTime())) return null;
  const now = Date.now();
  if (!Number.isNaN(end.getTime()) && end.getTime() < now) return 'Ended';
  const minutes = Math.round((start.getTime() - now) / 60000);
  if (minutes <= 0) return 'Starts soon';
  if (minutes <= 90) return `Starts in ${minutes} min`;
  return start.toLocaleString(undefined, {
    weekday: 'short', hour: '2-digit', minute: '2-digit',
  });
}

/** A short source label: hostname without scheme, port, or final TLD label. */
export function sourceDomain(url) {
  try {
    const host = new URL(String(url)).hostname.replace(/^www\./i, '');
    if (!host) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
    const parts = host.split('.');
    return parts.length > 1 ? parts.slice(0, -1).join('.') : host;
  } catch {
    return null;
  }
}

/**
 * Build a plain Stremio stream object: a useful first line (the channel) and a
 * compact second line (language · quality · live/schedule · guide).
 *
 * Only `description` is sent, never `title`: Stremio's core deserialises
 * `title` as an alias of `description`, so sending both makes serde fail with a
 * duplicate field and the whole stream list is dropped ("No streams were found").
 */
export function buildStream(feed, { url, live = false, session = null } = {}) {
  const name = displayName(feed.name);
  const firstLine = [];
  const quality = resolutionLabel(feed);
  if (quality) firstLine.push(quality);
  const lang = languageName(feed);
  if (lang) firstLine.push(lang);
  if (live) firstLine.push('LIVE');
  else {
    const schedule = scheduleLabel(session);
    if (schedule) firstLine.push(schedule);
  }

  // Auto-discovered Xtream portals' raw .ts endpoints stall Stremio's live
  // player after a short buffer; their HLS twins play continuously. Detailed
  // probes validate this same playback URL, and non-auto links are never rewritten.
  const sourceName = String(feed.source ?? '').toLowerCase();
  const playbackUrl = sourceName === 'auto'
    && typeof url === 'string'
    ? url.replace(/\.ts(?=\?|$)/i, '.m3u8')
    : url;
  const secondLine = [];
  const now = Date.now();
  if (isRecentlyVerified(feed, now)) {
    const minutes = Math.max(0, Math.round((now - feed.probedAt) / 60000));
    secondLine.push(`(✅ ${minutes} ${minutes === 1 ? 'min' : 'mins'} ago)`);
  } else if (isRecentlyRechecked(feed, now)) {
    const minutes = Math.max(0, Math.round((now - feed.recheckedAt) / 60000));
    secondLine.push(`(✔️ ${minutes} ${minutes === 1 ? 'min' : 'mins'} ago)`);
  } else if (isBusyHealth(feed)) secondLine.push('(busy)');
  else secondLine.push('(unverified)');
  const source = sourceDomain(playbackUrl);
  if (source) secondLine.push(`Source: ${source}`);

  const description = `${firstLine.join(' · ')}\n${secondLine.join(' · ')}`;

  return {
    name,
    description,
    url: playbackUrl,
    // These are live HTTP feeds (HLS/MPEG-TS), not MP4/web-ready files.
    // Stremio must use its streaming-player path, not the web player's.
    behaviorHints: { notWebReady: true },
  };
}

/**
 * Prefix every playable feed in display order: `1.`, `2.`, through `N.`.
 * Returns new stream objects and leaves the input untouched.
 */
export function numberStreams(streams) {
  return streams.map((stream, index) => ({
    ...stream,
    name: `${index + 1}. ${stream.name}`,
  }));
}

/**
 * Non-playable playback tip shown directly below Stream Stats. It opens VLC's
 * official site and never carries a playable URL, title, or behaviorHints.
 */
export function buildVlcStream() {
  return {
    name: 'Playback Tip',
    description: 'Having issues with consistency? Play on VLC for more reliable playback.',
    externalUrl: 'https://www.videolan.org/vlc/',
  };
}

/**
 * Non-playable "status" row shown at the top of every stream list.
 *
 * `externalUrl` tells Stremio to open the link in a browser instead of trying to
 * play it. The description carries the live harvest counters and how long until
 * the next scheduled refresh. Deliberately no `title` and no `behaviorHints`:
 * Stremio aliases `title` to `description` and drops the whole list if both are
 * present, and hints are unnecessary here.
 */
export function buildStatusStream(status, shown = null) {
  const hits = Number(status?.hits ?? 0) || 0;
  const alive = Number(status?.aliveHits ?? 0) || 0;
  const shownCount = shown === null || shown === undefined ? null : Number(shown);
  const shownText = Number.isFinite(shownCount) ? ` · Showing ${shownCount}` : '';
  const refreshMinutes = Number(status?.config?.refreshMinutes ?? 5) || 5;
  const updatedAt = Number(status?.updatedAt ?? 0);
  const leftMinutes = updatedAt
    ? Math.max(0, Math.round((updatedAt + refreshMinutes * 60000 - Date.now()) / 60000))
    : null;

  let refreshText;
  if (status?.running) refreshText = 'Next refresh in progress';
  else if (leftMinutes === null) refreshText = 'Next refresh pending';
  else refreshText = `Next refresh in ${leftMinutes} ${leftMinutes === 1 ? 'min' : 'mins'}`;

  return {
    name: '📊 Stream Stats',
    description: `Streams found ${hits} · Alive ${alive}${shownText} · ${refreshText} — Tap for a TorBox Referral`,
    externalUrl: TORBOX_REFERRAL,
  };
}
