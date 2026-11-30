// ESPN public scoreboard client for Formula 1 (no key needed).
// One event per Grand Prix weekend; competitions hold the sessions (FP1..Race, SS/SR sprints).

const ESPN_URL = (a, b) =>
  `https://site.api.espn.com/apis/site/v2/sports/racing/f1/scoreboard?dates=${a}-${b}`;

const UA = 'F1LiveStremioAddon/0.1';
const CACHE_MS = 10 * 60 * 1000;

// One ESPN request feeds every endpoint (catalog, meta, stream). Asking with a
// different date range per endpoint used to mean a second, independent fetch —
// and a single hiccup there made /stream return zero sessions.
const WINDOW_BACK_DAYS = 8;
const WINDOW_AHEAD_DAYS = 22;
const RETRY_AFTER_FAILURE_MS = 60 * 1000;

const cache = new Map(); // 'scoreboard' -> { at, data }
let lastGood = [];

export const F1_LOGO =
  'https://a.espncdn.com/combiner/i?img=/i/teamlogos/leagues/500/f1.png&w=200&h=200';

const SESSION_LABELS = {
  FP1: 'Practice 1', FP2: 'Practice 2', FP3: 'Practice 3',
  Qual: 'Qualifying', Race: 'Race', SS: 'Sprint Shootout', SR: 'Sprint'
};

function ymd(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
}

async function fetchJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Sessions for [from, to] as Date objects (UTC days inclusive). Sorted by start time. */
export async function sessions(from, to) {
  const hit = cache.get('scoreboard');
  if (hit && Date.now() - hit.at < CACHE_MS) return inWindow(hit.data, from, to);

  const now = Date.now();
  const rangeFrom = new Date(now - WINDOW_BACK_DAYS * 864e5);
  const rangeTo = new Date(now + WINDOW_AHEAD_DAYS * 864e5);

  let body = null;
  try {
    body = await fetchJson(ESPN_URL(ymd(rangeFrom), ymd(rangeTo)));
  } catch {
    body = null;
  }

  if (body) {
    const data = parseScoreboard(body);
    lastGood = data;
    cache.set('scoreboard', { at: Date.now(), data });
    return inWindow(data, from, to);
  }

  // ESPN hiccup: serve the last known schedule instead of an empty list, and
  // retry soon rather than caching the failure for ten minutes.
  const fallback = hit?.data?.length ? hit.data : lastGood;
  cache.set('scoreboard', { at: Date.now() - CACHE_MS + RETRY_AFTER_FAILURE_MS, data: fallback });
  return inWindow(fallback, from, to);
}

function inWindow(data, from, to) {
  return data.filter((s) => s.end >= from && s.start <= to);
}

export function parseScoreboard(body) {
  const leagueLogo = body?.leagues?.[0]?.logos?.[0]?.href ?? null;
  const out = [];
  for (const ev of body?.events ?? []) {
    const raceName = cleanName(ev.name ?? ev.shortName ?? 'Grand Prix');
    const shortName = cleanName(ev.shortName ?? raceName);
    const circuit = ev.circuit?.fullName ?? ev.circuit?.address?.city ?? '';
    const country = ev.circuit?.address?.country ?? '';
    const round = ev.uid?.split('~e:')?.[0] ?? ev.id;
    for (const comp of ev.competitions ?? []) {
      const type = comp.type?.abbreviation ?? '';
      if (!SESSION_LABELS[type] && !comp.type?.name) continue;
      const start = comp.startDate ?? comp.date;
      if (!start) continue;
      const end = comp.endDate ?? null;
      const state = comp.status?.type?.state ?? 'pre'; // pre | in | post
      const broadcasts = [
        ...(comp.broadcasts ?? []).flatMap((b) => b.names ?? []),
        ...(comp.geoBroadcasts ?? [])
          .map((g) => g?.media?.shortName)
          .filter(Boolean)
      ];
      out.push({
        id: `f1es${comp.id ?? ev.id}`,
        eventId: ev.id,
        type,                                  // FP1, Qual, Race, SS, SR
        label: SESSION_LABELS[type] ?? comp.type?.name ?? type,
        raceName, shortName,
        circuit, country,
        round,
        start: new Date(start),
        end: end ? new Date(end) : defaultEnd(start, type),
        state,
        broadcasts,
        leagueLogo: leagueLogo ?? F1_LOGO
      });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * Sessions overlapping the [from, to] window. ESPN's date-range query is loose
 * (it returns weekends that merely touch the range), so filter client-side.
 */
export async function sessionsInWindow(from, to) {
  const all = await sessions(from, to);
  return all.filter((s) => s.end >= from && s.start <= to);
}

// ESPN sometimes omits session end; give each a plausible length.
function defaultEnd(startIso, type) {
  const hours = { FP1: 1, FP2: 1, FP3: 1, Qual: 1, SS: 1, SR: 1, Race: 2.5 };
  return new Date(new Date(startIso).getTime() + (hours[type] ?? 1.5) * 3600 * 1000);
}

// ESPN names carry sponsor prefixes: "Qatar Airways Qatar Grand Prix" → "Qatar Grand Prix"
function cleanName(name) {
  return name
    .replace(/^FORMULA\s*1\s*/i, '')
    .replace(/^(Heineken|MSC Cruises|Qatar Airways|Etihad Airways|Aramco|AWS|Crypto\.com|Lenovo|Pirelli|Rolex|Formula 1|MSC)\s+/i, '')
    .replace(/\s+Grand Prix$/i, ' Grand Prix')
    .trim();
}

/** Popular keywords this session's EPG/guide text should contain for a match. */
export function sessionGuideTokens(s) {
  const toks = new Set();
  const add = (t) => { if (t) toks.add(t.toLowerCase()); };
  add(s.type === 'Race' ? 'race' : s.label.toLowerCase());
  add(s.shortName.toLowerCase());        // "qatar grand prix"
  const base = s.shortName.toLowerCase().replace(/\s*grand prix\s*/i, '').trim();
  add(base);                              // "qatar"
  if (s.circuit) add(s.circuit.toLowerCase());
  return [...toks].filter((t) => t.length >= 3);
}
