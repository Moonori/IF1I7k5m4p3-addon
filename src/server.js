// F1 Live Sessions — Stremio addon server.
// Endpoints: /manifest.json, /<config>/manifest.json, catalog/meta/stream for
// type "movie" and "tv", plus /status and /debug. Streams are direct portal
// URLs; the addon never relays video bytes.

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseConfig } from './config.js';
import { ALL_CHANNELS_ID, allChannelsMeta } from './all-channels.js';
import { sessionsInWindow } from './espn.js';
import { groupSessionsByGrandPrix, grandPrixMeta, parseGrandPrixId } from './grand-prix.js';
import { sessionMeta } from './meta.js';
import { findSessionStreams } from './session-streams.js';
import { startHarvest, getStatus, harvestConfig } from './harvester.js';
import { TORBOX_REFERRAL } from './format.js';
import { httpLogEnabled } from './log.js';
import {
  analyticsStatus, analyticsSummary, recordStreamRequest, recordVisit,
} from './analytics.js';
import { analyticsPage } from './dashboard.js';
import { redactPath } from './redact.js';
import { configurePage } from './configure.js';

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || '0.0.0.0';

// Admin secret for /admin/refresh. Required — the endpoint is disabled when unset.
const ADMIN_TOKEN = process.env.F1_ADMIN_TOKEN || '';

// Read-only analytics secret. Deliberately separate from the harvest admin
// token: sharing the dashboard must not grant the ability to force a scan.
// Both /analytics and /analytics.json are disabled (404) when unset.
const ANALYTICS_TOKEN = process.env.F1_ANALYTICS_TOKEN || '';

const ADDON_ID = 'community.f1live.zai';
const VERSION = '0.7.1';
const HARVEST_REFRESH_CLIENT = readFileSync(new URL('./client/harvest-refresh.js', import.meta.url), 'utf8');

// Absolute URLs (manifest icon, meta logo) need the public origin. It is
// derived from the request on every host; PUBLIC_BASE_URL is only an optional
// override for unusual proxies. No host-specific setup is required.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const FALLBACK_BASE_URL = 'https://f290f50675d2-f1live.baby-beamup.club';

// The single F1 wordmark (3840×2160, transparent) used for every image this
// addon exposes: addon tile, meta logo, poster, background and favicon. Served
// from this addon so it cannot break from hotlink protection or a dead CDN.
const F1_LOGO_PNG = readFileSync(new URL('../public/f1-logo.png', import.meta.url));
const LOGO_PATH = '/logo.png';
// Kept as an alias for clients that cached a meta response pointing here in
// v0.5.7/v0.5.8; it now serves the same unified logo.
const LEGACY_LOGO_PATH = '/logo-wide.png';
const FALLBACK_LOGO = `${FALLBACK_BASE_URL}${LOGO_PATH}`;

/**
 * Absolute origin for the current request. Orders of preference:
 *  1. PUBLIC_BASE_URL env override (optional).
 *  2. x-forwarded-host / Host when it is a full hostname (Render, Railway,
 *     Fly, Vercel, a custom domain, localhost …).
 *  3. BeamUp's bare app slug, whose public domain adds .baby-beamup.club.
 */
function publicBase(c) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;

  const forwarded = (c.req.header('x-forwarded-host')
    || c.req.header('x-original-host')
    || c.req.header('host')
    || '').split(',')[0].trim();
  const urlHost = new URL(c.req.url).host;
  const host = forwarded || urlHost;
  const protoHeader = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
  const proto = protoHeader || new URL(c.req.url).protocol.replace(':', '');

  // BeamUp passes only "f290f50675d2-f1live" (12 hex chars + app name).
  if (!host.includes('.') && /^[0-9a-f]{12}-[a-z0-9-]+$/i.test(host)) {
    return `https://${host}.baby-beamup.club`;
  }
  if (host.includes('.') || host.startsWith('localhost') || host.startsWith('[')) {
    return `${proto}://${host}`;
  }
  return FALLBACK_BASE_URL;
}

function logoUrl(base) {
  return `${base}${LOGO_PATH}`;
}

// The same sessions are exposed as `movie` items (shows up in Stremio's
// Discover tab and in AIOStreams' normal stream pipeline) and as `tv`
// channels (Stremio's Live TV section). Clients that only understand one of
// the two still get a working addon.
const TYPES = ['movie', 'tv'];

const app = new Hono();
app.use('/*', cors());

// Dynamic pages must never be cached at the edge. Cloudflare was serving
// /status and /configure for up to 4 hours (cf-cache-status: HIT), which froze
// the harvest counters and could also freeze stream lists. The addon serves
// only live JSON/HTML, so nothing is cacheable.
app.use('*', async (c, next) => {
  await next();
  // The logo is immutable content, so it keeps its own long-lived cache header
  // instead of the global no-store.
  const pathname = new URL(c.req.url).pathname;
  if (pathname === LOGO_PATH || pathname === LEGACY_LOGO_PATH) return;
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  c.header('CDN-Cache-Control', 'no-store');
  c.header('Cloudflare-CDN-Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  c.header('Expires', '0');
});

// ── request trace (shown at /debug) ──────────────────────────────────────
// Keeps the last few requests so we can see exactly what a client
// (Stremio vs AIOStreams) asked for when something does not render.
const recent = [];
app.use('/*', async (c, next) => {
  const started = Date.now();
  await next();
  // Redact before the path is stored or logged. `/<config>/...` carries
  // portal credentials, and `?token=` carries an admin secret.
  const path = redactPath(new URL(c.req.url).pathname + new URL(c.req.url).search);
  const entry = {
    at: new Date().toISOString(),
    method: c.req.method,
    path,
    status: c.res.status,
    ms: Date.now() - started,
    ua: (c.req.header('user-agent') || '').slice(0, 90),
    origin: (c.req.header('origin') || '').slice(0, 90),
  };
  recent.push(entry);
  if (recent.length > 60) recent.shift();
  if (httpLogEnabled()) console.log(`[http] ${entry.method} ${path} ${entry.status} ${entry.ms}ms ua="${entry.ua}"`);
});

// ── analytics: aggregate, non-blocking ───────────────────────────────────
// Operator routes and immutable assets are excluded, as are failed requests
// (a 404 probe or a broken config is not a viewing session). recordVisit()
// never throws and never awaits storage on the request path.
const ANALYTICS_EXCLUDED = /^\/(?:logo(?:-wide)?\.png|favicon\.ico|robots\.txt|status|debug|admin(?:\/|$)|analytics(?:\.json)?\/?$)/;

function clientIdentity(c) {
  const cf = (c.req.header('cf-connecting-ip') || '').trim();
  if (cf) return cf;
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  const real = (c.req.header('x-real-ip') || '').trim();
  if (real) return real;
  return c.env?.incoming?.socket?.remoteAddress || 'unknown';
}

app.use('/*', async (c, next) => {
  await next();
  if (c.req.method !== 'GET' || c.res.status >= 400) return;
  if (ANALYTICS_EXCLUDED.test(new URL(c.req.url).pathname)) return;
  recordVisit(clientIdentity(c));
});

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Gate for the read-only analytics surface. Returns a Response to send, or
 * null when the caller is authorised. Unset token = disabled (404), matching
 * the existing admin endpoint; a wrong token is 401.
 */
function analyticsGate(c) {
  if (!ANALYTICS_TOKEN) {
    return c.json({ error: 'analytics disabled (F1_ANALYTICS_TOKEN not set)' }, 404);
  }
  const header = c.req.header('authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const supplied = bearer || c.req.query('token') || '';
  if (!supplied || !safeEqual(supplied, ANALYTICS_TOKEN)) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  return null;
}

function analyticsDays(c) {
  const n = Number(c.req.query('days'));
  if (!Number.isFinite(n)) return 30;
  return Math.max(7, Math.min(90, Math.floor(n)));
}

function manifest(base = '', configured = false) {
  const search = [{ name: 'search', isRequired: false }];
  const behaviorHints = {
    configurable: true,
    adult: false,
    p2p: false,
  };
  // The bare manifest keeps the public status checker at needs-config instead
  // of probing volatile portals. Configured installs omit the flag, exactly as
  // NexoTV does, so Stremio does not loop back to its Configure button.
  if (!configured) behaviorHints.configurationRequired = true;
  return {
    id: ADDON_ID,
    version: VERSION,
    name: 'F1 Live',
    description: 'Ready to enter the cockpit?',
    logo: base ? logoUrl(base) : FALLBACK_LOGO,
    background: base ? logoUrl(base) : FALLBACK_LOGO,
    types: TYPES,
    resources: ['catalog', 'meta', 'stream'],
    idPrefixes: ['f1es'],
    catalogs: [
      { type: 'movie', id: 'f1', name: 'F1 Sessions', extra: search },
      { type: 'movie', id: 'f1-channels', name: 'F1 Channels' },
      { type: 'tv', id: 'f1', name: 'F1 Sessions', extra: search },
      { type: 'tv', id: 'f1-channels', name: 'F1 Channels' },
    ],
    behaviorHints,
  };
}

// Root redirects to configure page
app.get('/', (c) => c.redirect('/configure'));

// Configure page
app.get('/configure', (c) => c.html(configurePage({
  status: getStatus(), harvest: harvestConfig(), version: VERSION, referral: TORBOX_REFERRAL,
})));
app.get('/:config/configure', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  return c.html(configurePage({
    prefill: cfg, status: getStatus(), harvest: harvestConfig(), version: VERSION, referral: TORBOX_REFERRAL,
  }));
});
app.get('/manifest.json', (c) => c.json(manifest(publicBase(c))));

// The F1 wordmark served by this addon, used for every image surface.
function png(c, buffer) {
  return c.body(buffer, 200, {
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
}
app.get(LOGO_PATH, (c) => png(c, F1_LOGO_PNG));
app.get(LEGACY_LOGO_PATH, (c) => png(c, F1_LOGO_PNG));

app.get('/status', async (c) => {
  if (c.req.query('refresh')) startHarvest({ force: true });
  return c.json(getStatus());
});

// ── admin: force a harvest right now ─────────────────────────────────────
// Visit /admin/refresh?token=<F1_ADMIN_TOKEN>. Disabled (404) when
// F1_ADMIN_TOKEN is not configured.
app.get('/admin/refresh', (c) => {
  if (!ADMIN_TOKEN) return c.json({ error: 'admin endpoint disabled (F1_ADMIN_TOKEN not set)' }, 404);
  if (c.req.query('token') !== ADMIN_TOKEN) return c.json({ error: 'unauthorized' }, 401);
  startHarvest({ force: true }).catch((e) => console.error(`[harvest] ${e.message}`));
  const status = getStatus();
  // Behind the BeamUp/Cloudflare proxy the request URL host is the internal
  // container address, so build the public URL from the resolved origin.
  const statusUrl = `${publicBase(c)}/status`;
  return c.json({
    ok: true,
    message: 'Harvest started. Poll /status until running=false.',
    running: status.running,
    statusUrl,
  });
});

// Human-readable sanity check: what the addon advertises and which sessions it
// currently knows about. Cheap (ESPN is cached), safe to open in a browser.
app.get('/debug', async (c) => {
  const now = Date.now();
  const list = await sessionsInWindow(new Date(now - 7 * 864e5), new Date(now + 21 * 864e5));
  return c.json({
    version: VERSION,
    types: TYPES,
    catalogs: manifest().catalogs.map((x) => `${x.type}/${x.id}`),
    sessionCount: list.length,
    sessions: list.map((s) => ({
      id: s.id,
      name: `${s.shortName} — ${s.label}`,
      start: s.start.toISOString(),
    })),
    harvest: getStatus(),
    analytics: analyticsStatus(),
    recentRequests: recent.slice(-40),
  });
});

// ── operator analytics (read-only) ───────────────────────────────────────
// Separate token from /admin/refresh. `?token=` is accepted for a browser
// address bar; API clients can send `Authorization: Bearer <token>`.
app.get('/ui/harvest-refresh.js', (c) => c.body(HARVEST_REFRESH_CLIENT, 200, {
  'content-type': 'text/javascript; charset=utf-8',
}));

app.get('/analytics.json', async (c) => {
  const denied = analyticsGate(c);
  if (denied) return denied;
  return c.json(await analyticsSummary({ days: analyticsDays(c) }));
});

app.get('/analytics', async (c) => {
  const denied = analyticsGate(c);
  if (denied) return denied;
  const days = analyticsDays(c);
  const data = await analyticsSummary({ days });
  return c.html(analyticsPage({ data, token: ANALYTICS_TOKEN, days, version: VERSION }));
});

// ── unprefixed (default config) resources ────────────────────────────────

// Hono keeps a literal suffix inside a path segment as part of the param name
// (`:id.json` yields a param called `id.json`), so the routes match on the
// segment and strip the `.json` suffix themselves.
function pathParam(c, name) {
  return String(c.req.param(name) ?? '').replace(/\.json$/i, '');
}

function routeType(c) {
  const t = String(c.req.param('type') ?? '').toLowerCase();
  return TYPES.includes(t) ? t : null;
}

// Extra catalog properties arrive as one path segment, e.g. `search=abu%20dhabi`
// or `date=2026-12-06`.
function extraOf(c) {
  const raw = String(c.req.param('extra') ?? '').replace(/\.json$/i, '');
  const params = new URLSearchParams(raw);
  const search = c.req.query('search');
  if (search && !params.has('search')) params.set('search', search);
  return params;
}

app.get('/catalog/:type/:cat', (c) => {
  const type = routeType(c);
  if (!type) return c.json({ metas: [] }, 404);
  return catalogHandler(c, parseConfig(null), type, new URLSearchParams());
});
app.get('/catalog/:type/:cat/:extra', (c) => {
  const type = routeType(c);
  if (!type) return c.json({ metas: [] }, 404);
  return catalogHandler(c, parseConfig(null), type, extraOf(c));
});
app.get('/meta/:type/:id', (c) => {
  const type = routeType(c);
  if (!type) return c.json({ meta: null }, 404);
  return metaHandler(c, parseConfig(null), type);
});
app.get('/stream/:type/:id', (c) => {
  const type = routeType(c);
  if (!type) return c.json({ streams: [] }, 404);
  return streamHandler(c, parseConfig(null));
});

// ── config-carrying resources (Stremio injects the config as path segment) ─

app.get('/:config/manifest.json', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  if (!cfg) return c.json({ error: 'Invalid config — enable auto-discovery.' }, 400);
  return c.json(manifest(publicBase(c), true));
});

app.get('/:config/catalog/:type/:cat', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  const type = routeType(c);
  if (!cfg || !type) return c.json({ metas: [] });
  return catalogHandler(c, cfg, type, new URLSearchParams());
});

app.get('/:config/catalog/:type/:cat/:extra', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  const type = routeType(c);
  if (!cfg || !type) return c.json({ metas: [] });
  return catalogHandler(c, cfg, type, extraOf(c));
});

app.get('/:config/meta/:type/:id', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  const type = routeType(c);
  if (!cfg || !type) return c.json({ meta: null }, 404);
  return metaHandler(c, cfg, type);
});

app.get('/:config/stream/:type/:id', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  if (!cfg) return c.json({ streams: [] });
  return streamHandler(c, cfg);
});

// ── handlers ─────────────────────────────────────────────────────────────

async function catalogHandler(c, cfg, type, extra = new URLSearchParams()) {
  if (!cfg) return c.json({ metas: [] });
  const cat = pathParam(c, 'cat');
  const logo = logoUrl(publicBase(c));

  // F1 Channels is static and session-independent. Legacy F1 Live URLs remain
  // valid but empty, and must not fall through to the Grand Prix grouping.
  if (cat === 'f1-channels') {
    return c.json({ metas: [allChannelsMeta(type, logo)] }, 200, {
      'cache-control': 'max-age=60',
    });
  }
  if (cat === 'f1-live') {
    return c.json({ metas: [] }, 200, { 'cache-control': 'max-age=60' });
  }

  const now = Date.now();
  const from = new Date(now - (cfg.pastHours ?? 6) * 3600e3);
  const to = new Date(now + (cfg.aheadDays ?? 14) * 24 * 3600e3);
  const list = await sessionsInWindow(from, to);

  // Stremio sends extras as a path segment (`/catalog/movie/f1/search=abu.json`);
  // plain query strings are accepted too.
  const search = String(extra.get('search') ?? c.req.query('search') ?? '').toLowerCase().trim();

  // F1 Sessions shows one Grand Prix per race weekend, plain first and All
  // Sources second. Groups without an ESPN event ID cannot form a valid GP ID.
  const groups = groupSessionsByGrandPrix(list, now)
    .filter((g) => g.eventId != null && g.eventId !== '');

  // Both GP variants share one haystack: names, circuit, country and every
  // session label, so a search for "qualifying" still finds the weekend.
  const haystack = (g) => [
    g.shortName, g.raceName, g.circuit, g.country,
    ...g.sessions.map((s) => s.label),
  ].join(' ').toLowerCase();
  const searched = search ? groups.filter((g) => haystack(g).includes(search)) : groups;

  return c.json({
    metas: searched.flatMap((g) => [
      grandPrixMeta(g, type, false, logo, now),
      grandPrixMeta(g, type, true, logo, now),
    ]),
  }, 200, { 'cache-control': 'max-age=60' });
}

async function metaHandler(c, cfg, type) {
  if (!cfg) return c.json({ meta: null }, 404);
  const id = pathParam(c, 'id');
  const logo = logoUrl(publicBase(c));

  if (id === ALL_CHANNELS_ID) {
    return c.json({ meta: allChannelsMeta(type, logo) }, 200, { 'cache-control': 'max-age=120' });
  }

  // Old session IDs keep their exact response. GP IDs resolve through the same
  // wide schedule window as the stream handler.
  const s = await findSession(id);
  if (s) return c.json({ meta: sessionMeta(s, type, true, logo) }, 200, { 'cache-control': 'max-age=120' });

  const parsed = parseGrandPrixId(id);
  const group = parsed ? await findGrandPrix(parsed.eventId) : null;
  if (!group) return c.json({ meta: null }, 404);
  return c.json(
    { meta: grandPrixMeta(group, type, parsed.allSources, logo, Date.now(), true) },
    200,
    { 'cache-control': 'max-age=120' },
  );
}

async function streamHandler(c, cfg) {
  const started = Date.now();
  // TV videos append the scheduled start to the GP ID: `<gpId>:epg:<iso>`.
  const id = pathParam(c, 'id').replace(/:epg:.*$/i, '');
  if (!cfg) return c.json({ streams: [] });

  const isAllChannels = id === ALL_CHANNELS_ID;
  const parsed = isAllChannels ? null : parseGrandPrixId(id);
  const allSources = isAllChannels || (parsed?.allSources ?? false);
  let s;
  if (isAllChannels) {
    // This static ID has no ESPN identity. A synthetic on-air window preserves
    // the normal LIVE labels while the all-sources pipeline reads auto feeds.
    const now = Date.now();
    s = {
      id, type: 'Race', label: 'Race', shortName: 'Formula 1', raceName: 'Formula 1', circuit: '',
      start: new Date(now - 90 * 60 * 1000),
      end: new Date(now + 90 * 60 * 1000),
    };
  } else {
    s = await findSession(id);
    if (!s && parsed) {
      const group = await findGrandPrix(parsed.eventId);
      if (group) s = group.primary;
    }
  }
  if (!s) {
    // The schedule can roll over between the catalog and the stream request
    // (or a client can hold an id from a cached catalog). The feed list does
    // not actually depend on the session record, so answer anyway instead of
    // returning an empty list. Use a plausible on-air window: a 1970 date would
    // make scheduleLabel() render "Ended" under every feed.
    if (httpLogEnabled()) {
      console.warn(`[stream] session ${id} not in current schedule; serving cached feeds`);
    }
    const now = Date.now();
    s = {
      id, type: '', label: '', shortName: '', raceName: '', circuit: '',
      start: new Date(now - 90 * 60 * 1000),
      end: new Date(now + 90 * 60 * 1000),
    };
  }

  let feeds = [];
  try {
    feeds = await findSessionStreams(cfg, s, { fast: true, allSources });
  } catch (e) {
    // Stremio expects a 200 with a streams array; an empty list degrades
    // gracefully, but the failure is logged with enough context to debug.
    console.error(`[stream] ${s.id} failed: ${e?.message ?? e}${e?.stack ? `\n${e.stack.split('\n').slice(1, 4).join('\n')}` : ''}`);
  }
  const playable = feeds.filter((f) => f?.url).length;
  if (httpLogEnabled()) console.log(`[stream] ${s.id} -> ${feeds.length} feeds in ${Date.now() - started}ms`);

  // The status row is not playable, so `playable` is the true stream count.
  // This is the metric the dashboard headline reports, not the broader
  // "touched the addon" visit recorded by the middleware.
  recordStreamRequest(clientIdentity(c), { hasStreams: playable > 0 });

  return c.json({ streams: feeds }, 200, { 'cache-control': 'no-store' });
}

// The wide schedule window shared by session and Grand Prix lookups: past 7
// days through the next 21, so cached catalog IDs keep resolving for a while
// after a session and for events announced well ahead.
function scheduleLookupWindow() {
  const now = Date.now();
  return { from: new Date(now - 7 * 24 * 3600e3), to: new Date(now + 21 * 24 * 3600e3) };
}

async function findSession(id) {
  const { from, to } = scheduleLookupWindow();
  const list = await sessionsInWindow(from, to);
  return list.find((s) => s.id === id) ?? null;
}

async function findGrandPrix(eventId) {
  const { from, to } = scheduleLookupWindow();
  const list = await sessionsInWindow(from, to);
  return groupSessionsByGrandPrix(list).find((g) => String(g.eventId) === String(eventId)) ?? null;
}

// ── configure page ───────────────────────────────────────────────────────

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'internal error' }, 500);
});

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, async (info) => {
  console.log(`F1 Live addon running on http://${info.address}:${info.port}`);
  if (process.env.F1_AUTO_START !== '0') {
    startHarvest().catch((e) => console.error(`[harvest] ${e.message}`));
  }
  // Background harvest scheduler: force-scans every F1_REFRESH_MS (default 5 min)
  // and logs the outcome so the container logs show each cycle.
  const refreshMs = Number(process.env.F1_REFRESH_MS) || 5 * 60 * 1000;
  setInterval(() => {
    console.log('[scheduler] Running scheduled harvest...');
    startHarvest({ force: true })
      .then((state) => {
        console.log(`[scheduler] harvest done: hits=${state.hits.length} alive=${state.hits.filter((h) => h.alive).length} updatedAt=${new Date(state.updatedAt).toISOString()}`);
      })
      .catch((e) => console.error(`[scheduler] harvest failed: ${e.message}`));
  }, refreshMs);
  console.log(`[scheduler] Harvest scheduled every ${Math.round(refreshMs / 60000)} minutes`);
  // Non-detailed rechecks for already verified feeds run every minute so a
  // T-2 minute session check can happen without waiting for the next harvest.
  const { runNonDetailedRecheck } = await import('./non-detailed-recheck.js');
  runNonDetailedRecheck().catch((e) => console.error(`[recheck] ${e?.message ?? e}`));
  setInterval(() => {
    runNonDetailedRecheck().catch((e) => console.error(`[recheck] ${e?.message ?? e}`));
  }, 60 * 1000);
});
