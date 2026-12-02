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
import { sessionsInWindow } from './espn.js';
import { findSessionStreams } from './session-streams.js';
import { startHarvest, getStatus, harvestConfig } from './harvester.js';
import { TORBOX_REFERRAL } from './format.js';
import {
  analyticsStatus, analyticsSummary, recordStreamRequest, recordVisit,
} from './analytics.js';
import { analyticsPage } from './dashboard.js';
import { redactPath } from './redact.js';

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || '0.0.0.0';

// Admin secret for /admin/refresh. Required — the endpoint is disabled when unset.
const ADMIN_TOKEN = process.env.F1_ADMIN_TOKEN || '';

// Read-only analytics secret. Deliberately separate from the harvest admin
// token: sharing the dashboard must not grant the ability to force a scan.
// Both /analytics and /analytics.json are disabled (404) when unset.
const ANALYTICS_TOKEN = process.env.F1_ANALYTICS_TOKEN || '';

const ADDON_ID = 'community.f1live.zai';
const VERSION = '0.6.0';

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
  console.log(`[http] ${entry.method} ${path} ${entry.status} ${entry.ms}ms ua="${entry.ua}"`);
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

function manifest(base = '') {
  const search = [{ name: 'search', isRequired: false }];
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
      { type: 'movie', id: 'f1-live', name: 'F1 Live & Upcoming' },
      { type: 'tv', id: 'f1', name: 'F1 Sessions', extra: search },
      { type: 'tv', id: 'f1-live', name: 'F1 Live & Upcoming' },
    ],
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
      adult: false,
      p2p: false,
    },
  };
}

// Root redirects to configure page
app.get('/', (c) => c.redirect('/configure'));

// Configure page
app.get('/configure', (c) => c.html(configurePage()));
app.get('/:config/configure', (c) => {
  const cfg = parseConfig(c.req.param('config'));
  return c.html(configurePage(cfg));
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
  return c.html(analyticsPage({ data, token: ANALYTICS_TOKEN, days }));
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
  if (!cfg) return c.json({ error: 'Invalid config — enable auto-discovery or add an M3U/Xtream source.' }, 400);
  return c.json(manifest(publicBase(c)));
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
  const now = Date.now();
  const from = new Date(now - (cfg.pastHours ?? 6) * 3600e3);
  const to = new Date(now + (cfg.aheadDays ?? 14) * 24 * 3600e3);
  let list = await sessionsInWindow(from, to);

  if (pathParam(c, 'cat') === 'f1-live') {
    const liveUntil = now + 12 * 3600e3;
    list = list.filter((s) => s.end.getTime() >= now && s.start.getTime() <= liveUntil);
  }

  // Stremio sends extras as a path segment (`/catalog/movie/f1/search=abu.json`);
  // plain query strings are accepted too.
  const search = String(extra.get('search') ?? c.req.query('search') ?? '').toLowerCase().trim();
  if (search) {
    list = list.filter((s) =>
      `${s.raceName} ${s.shortName} ${s.circuit} ${s.country} ${s.label}`
        .toLowerCase().includes(search));
  }

  return c.json({ metas: list.map((s) => sessionMeta(s, type, false, logoUrl(publicBase(c)))) }, 200, {
    'cache-control': 'max-age=60',
  });
}

async function metaHandler(c, cfg, type) {
  if (!cfg) return c.json({ meta: null }, 404);
  const s = await findSession(pathParam(c, 'id'));
  if (!s) return c.json({ meta: null }, 404);
  return c.json({ meta: sessionMeta(s, type, true, logoUrl(publicBase(c))) }, 200, { 'cache-control': 'max-age=120' });
}

async function streamHandler(c, cfg) {
  const started = Date.now();
  const id = pathParam(c, 'id');
  if (!cfg) return c.json({ streams: [] });

  let s = await findSession(id);
  if (!s) {
    // The schedule can roll over between the catalog and the stream request
    // (or a client can hold an id from a cached catalog). The feed list does
    // not actually depend on the session record, so answer anyway instead of
    // returning an empty list. Use a plausible on-air window: a 1970 date would
    // make scheduleLabel() render "Ended" under every feed.
    console.warn(`[stream] session ${id} not in current schedule; serving cached feeds`);
    const now = Date.now();
    s = {
      id, type: '', label: '', shortName: '', raceName: '', circuit: '',
      start: new Date(now - 90 * 60 * 1000),
      end: new Date(now + 90 * 60 * 1000),
    };
  }

  let feeds = [];
  try {
    feeds = await findSessionStreams(cfg, s, { fast: true });
  } catch (e) {
    // Stremio expects a 200 with a streams array; an empty list degrades
    // gracefully, but the failure is logged with enough context to debug.
    console.error(`[stream] ${s.id} failed: ${e?.message ?? e}${e?.stack ? `\n${e.stack.split('\n').slice(1, 4).join('\n')}` : ''}`);
  }
  const playable = feeds.filter((f) => f?.url).length;
  console.log(`[stream] ${s.id} -> ${feeds.length} feeds in ${Date.now() - started}ms`);

  // The status row is not playable, so `playable` is the true stream count.
  // This is the metric the dashboard headline reports, not the broader
  // "touched the addon" visit recorded by the middleware.
  recordStreamRequest(clientIdentity(c), { hasStreams: playable > 0 });

  return c.json({ streams: feeds }, 200, { 'cache-control': 'no-store' });
}

async function findSession(id) {
  const from = new Date(Date.now() - 7 * 24 * 3600e3);
  const to = new Date(Date.now() + 21 * 24 * 3600e3);
  const list = await sessionsInWindow(from, to);
  return list.find((s) => s.id === id) ?? null;
}

function sessionMeta(s, type = 'tv', full = false, logo = FALLBACK_LOGO) {
  const now = Date.now();
  const startIso = s.start.toISOString();
  const endIso = s.end.toISOString();
  const isLive = s.start.getTime() <= now && s.end.getTime() >= now;
  const meta = {
    id: s.id,
    type,
    name: `${s.shortName} — ${s.label}`,
    poster: logo,
    // The wordmark is 16:9, so ask clients not to crop it to a 2:3 poster.
    posterShape: type === 'tv' ? 'square' : 'landscape',
    background: logo,
    logo,
    description:
      `${s.raceName} · ${s.label}\n`
      + `${s.circuit}${s.country ? `, ${s.country}` : ''}\n`
      + `Starts ${startIso.replace('T', ' ').slice(0, 16)} UTC\n`
      + `Ends ${endIso.replace('T', ' ').slice(0, 16)} UTC`
      + (s.broadcasts.length ? `\nBroadcasters (US listing): ${s.broadcasts.join(', ')}` : ''),
    releaseInfo: String(s.start.getUTCFullYear()),
    runtime: `${Math.max(1, Math.round((s.end - s.start) / 3600e3))}h`,
    genres: ['Sport', 'Motorsport'],
  };
  if (type === 'tv') {
    meta.behaviorHints = {
      isLive,
      hasScheduledVideos: true,
    };
    if (full) {
      meta.videos = [{
        id: `${s.id}:epg:${startIso}`,
        title: `${s.shortName} — ${s.label}`,
        released: startIso,
        overview: `${s.raceName} ${s.label} at ${s.circuit}`,
        startTime: startIso,
        endTime: endIso,
        runtime: `${Math.max(1, Math.round((s.end - s.start) / 60e3))} min`,
      }];
    }
  }
  return meta;
}

// ── configure page ───────────────────────────────────────────────────────

function configurePage(prefill = null) {
  const status = getStatus();
  const cfg = harvestConfig();
  const refreshMs = cfg.refreshMs || 5 * 60 * 1000;
  const nextRefreshMins = status.updatedAt
    ? Math.max(0, Math.round((status.updatedAt + refreshMs - Date.now()) / 60000))
    : 0;
  const hits = status.hits ?? 0;
  const aliveHits = status.aliveHits ?? 0;
  const refreshIntervalMins = Math.round(refreshMs / 60000);

  // Defaults merged with prefill
  const p = prefill ?? {};
  const autoChecked = p.autoDiscover !== false ? 'checked' : '';
  const redditChecked = p.redditCatalog ? 'checked' : '';
  const enChecked = p.englishOnly !== false ? 'checked' : '';
  const strictChecked = p.strictEnglish ? 'checked' : '';
  const epgChecked = p.epg !== false ? 'checked' : '';
  const maxVal = p.maxStreams ?? 20;
  const waitVal = p.firstRunWaitMs ?? 7000;

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>F1 Live \u2014 Configure</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/logo.png">
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&family=Roboto+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --md-sys-color-primary: #e10600;
    --md-sys-color-on-primary: #ffffff;
    --md-sys-color-primary-container: #ffdad6;
    --md-sys-color-on-primary-container: #3d0000;
    --md-sys-color-secondary: #f5c06b;
    --md-sys-color-on-secondary: #332600;
    --md-sys-color-secondary-container: #4f3d00;
    --md-sys-color-on-secondary-container: #ffe5a0;
    --md-sys-color-tertiary: #a8cfff;
    --md-sys-color-on-tertiary: #001f3a;
    --md-sys-color-tertiary-container: #003858;
    --md-sys-color-on-tertiary-container: #cde8ff;
    --md-sys-color-error: #ffb4ab;
    --md-sys-color-on-error: #690005;
    --md-sys-color-error-container: #93000a;
    --md-sys-color-on-error-container: #ffdad6;
    --md-sys-color-background: #0d0f18;
    --md-sys-color-on-background: #e8e9ee;
    --md-sys-color-surface: #12152a;
    --md-sys-color-on-surface: #e8e9ee;
    --md-sys-color-surface-variant: #1d2238;
    --md-sys-color-on-surface-variant: #bdc1cf;
    --md-sys-color-outline: #7f8495;
    --md-sys-color-outline-variant: #3d4155;
    --md-sys-color-shadow: #000000;
    --md-sys-color-scrim: #000000;
    --md-sys-color-inverse-surface: #e8e9ee;
    --md-sys-color-inverse-on-surface: #0d0f18;
    --md-sys-color-inverse-primary: #b80000;
    --md-sys-elevation-level1: 0 1px 3px 0 #00000066, 0 1px 2px -1px #00000066, 0 1px 5px 0 #0000001a;
    --md-sys-elevation-level2: 0 2px 6px 0 #00000066, 0 1px 2px -1px #00000066, 0 1px 10px 0 #0000001a;
    --md-sys-elevation-level3: 0 4px 12px 0 #00000066, 0 2px 4px -2px #00000066, 0 2px 16px 0 #0000001a;
    --md-sys-shape-corner-small: 4px;
    --md-sys-shape-corner-medium: 8px;
    --md-sys-shape-corner-large: 12px;
    --md-sys-shape-corner-extra-large: 16px;
  }

  * { box-sizing: border-box; }
  body {
    background: var(--md-sys-color-background);
    color: var(--md-sys-color-on-background);
    font: 400 15px/1.5 'Roboto', system-ui, sans-serif;
    max-width: 680px;
    margin: 0 auto;
    padding: 32px 20px 48px;
    min-height: 100vh;
  }

  h1 {
    font: 700 28px/1.2 'Roboto', system-ui, sans-serif;
    letter-spacing: -0.5px;
    margin: 0 0 8px;
    color: var(--md-sys-color-on-background);
  }
  h1 span { color: var(--md-sys-color-primary); }
  h3 {
    font: 500 16px/1.3 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.1px;
    margin: 0 0 16px;
    color: var(--md-sys-color-on-surface-variant);
    text-transform: uppercase;
  }

  p.lead {
    color: var(--md-sys-color-on-surface-variant);
    font-size: 15px;
    line-height: 1.6;
    margin: 0 0 24px;
    max-width: 560px;
  }

  .card {
    background: var(--md-sys-color-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-large);
    padding: 20px 24px;
    margin-bottom: 20px;
    box-shadow: var(--md-sys-elevation-level1);
    transition: box-shadow 0.2s ease, border-color 0.2s ease;
  }
  .card:hover {
    box-shadow: var(--md-sys-elevation-level2);
    border-color: var(--md-sys-color-outline);
  }

  .promo-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    background: linear-gradient(135deg, var(--md-sys-color-primary-container) 0%, var(--md-sys-color-secondary-container) 100%);
    border: 1px solid var(--md-sys-color-outline-variant);
  }
  .promo-card:hover {
    box-shadow: var(--md-sys-elevation-level2);
    border-color: var(--md-sys-color-primary);
  }
  .promo-content {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .promo-logo {
    flex-shrink: 0;
    width: 48px;
    height: 48px;
    border-radius: 12px;
    background: var(--md-sys-color-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,0.3);
  }
  .promo-logo svg {
    width: 32px;
    height: 32px;
  }
  .promo-text h3 {
    font: 700 18px/1.3 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.1px;
    color: var(--md-sys-color-on-primary-container);
    margin: 0 0 4px;
    text-transform: none;
  }
  .promo-text p {
    font: 400 14px/1.5 'Roboto', system-ui, sans-serif;
    color: var(--md-sys-color-on-primary-container);
    opacity: 0.9;
    margin: 0;
  }
  .promo-card .btn {
    flex-shrink: 0;
    height: 44px;
    padding: 0 20px;
    font-size: 14px;
  }

  .field { margin-bottom: 16px; }
  .field:last-child { margin-bottom: 0; }

  label {
    display: block;
    font: 500 13px/1.4 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.1px;
    color: var(--md-sys-color-on-surface-variant);
    margin-bottom: 6px;
  }

  input[type=text],
  input[type=number] {
    width: 100%;
    padding: 12px 14px;
    font: 400 15px/1.5 'Roboto', system-ui, sans-serif;
    background: var(--md-sys-color-surface-variant);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-medium);
    color: var(--md-sys-color-on-surface);
    transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  input[type=text]:hover,
  input[type=number]:hover {
    border-color: var(--md-sys-color-outline);
  }
  input[type=text]:focus,
  input[type=number]:focus {
    outline: none;
    border-color: var(--md-sys-color-primary);
    box-shadow: 0 0 0 2px var(--md-sys-color-primary)33;
    background: var(--md-sys-color-surface);
  }
  input::placeholder {
    color: var(--md-sys-color-outline);
  }

  .row { display: flex; gap: 16px; }
  .row > div { flex: 1; }

  .check {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 0;
    cursor: pointer;
    border-radius: var(--md-sys-shape-corner-medium);
    transition: background 0.15s ease;
  }
  .check:hover { background: var(--md-sys-color-surface-variant); }
  .check input[type=checkbox] {
    width: 20px;
    height: 20px;
    accent-color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }
  .check label {
    margin: 0;
    font: 400 15px/1.5 'Roboto', system-ui, sans-serif;
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
    user-select: none;
  }

  #result { margin-top: 20px; }
  .button-group {
    display: flex;
    gap: 12px;
    width: 100%;
    margin-bottom: 12px;
  }
  .button-group .btn {
    flex: 1;
    min-width: 0;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 48px;
    padding: 0 24px;
    font: 500 15px/1 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.3px;
    text-transform: uppercase;
    border: none;
    border-radius: var(--md-sys-shape-corner-medium);
    cursor: pointer;
    box-shadow: var(--md-sys-elevation-level1);
    transition: box-shadow 0.15s ease, background 0.15s ease, transform 0.1s ease, border-color 0.15s ease;
    text-decoration: none;
  }
  .btn:hover { box-shadow: var(--md-sys-elevation-level2); }
  .btn:active { transform: scale(0.99); box-shadow: var(--md-sys-elevation-level1); }
  .btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--md-sys-color-primary), 0 0 0 4px var(--md-sys-color-on-primary);
  }
  .btn-primary {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }
  .btn-primary:hover { background: #c50500; }
  /* Full-width action above the install links, matching the copy button. */
  .btn-generate {
    width: 100%;
    background: #a50000;
  }
  .btn-generate:hover { background: #8c0000; }
  .btn-secondary {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    border: 1px solid var(--md-sys-color-outline-variant);
  }
  .btn-secondary:hover {
    background: var(--md-sys-color-secondary);
    color: var(--md-sys-color-on-secondary);
    border-color: var(--md-sys-color-secondary);
  }
  .btn-outline {
    width: 100%;
    background: transparent;
    color: var(--md-sys-color-primary);
    border: 1px solid var(--md-sys-color-primary);
  }
  .btn-outline:hover {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }
  .btn-outline.copied {
    background: var(--md-sys-color-tertiary-container);
    border-color: var(--md-sys-color-tertiary);
    color: var(--md-sys-color-on-tertiary-container);
  }

  .divider {
    height: 1px;
    background: var(--md-sys-color-outline-variant);
    margin: 24px 0;
  }

  .disclaimer {
    margin-top: 16px;
  }
  .disclaimer h4 {
    font: 500 11px/1.3 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.1px;
    color: var(--md-sys-color-on-surface-variant);
    text-transform: uppercase;
    margin: 0 0 8px;
  }
  .disclaimer ul {
    margin: 0;
    padding-left: 18px;
    font: 400 10px/1.6 'Roboto', system-ui, sans-serif;
    color: var(--md-sys-color-on-surface-variant);
  }
  .disclaimer li {
    margin-bottom: 5px;
  }
  .disclaimer li:last-child { margin-bottom: 0; }
  .disclaimer strong {
    color: var(--md-sys-color-on-surface);
    font-weight: 500;
  }

  .stats-card {
    background: var(--md-sys-color-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-large);
    padding: 20px 24px;
    margin-top: 24px;
    box-shadow: var(--md-sys-elevation-level1);
  }
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 16px;
  }
  .stat-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 12px;
    background: var(--md-sys-color-surface-variant);
    border-radius: var(--md-sys-shape-corner-medium);
    border: 1px solid transparent;
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .stat-item:hover {
    border-color: var(--md-sys-color-outline);
    background: var(--md-sys-color-surface);
  }
  .stat-label {
    font: 500 12px/1.3 'Roboto', system-ui, sans-serif;
    letter-spacing: 0.4px;
    text-transform: uppercase;
    color: var(--md-sys-color-on-surface-variant);
  }
  .stat-value {
    font: 700 20px/1.2 'Roboto', system-ui, sans-serif;
    letter-spacing: -0.3px;
    color: var(--md-sys-color-on-surface);
  }
  .stat-value .unit-sm {
    display: block;
    font: 400 12px/1.3 'Roboto', system-ui, sans-serif;
    color: var(--md-sys-color-on-surface-variant);
    margin-top: 2px;
  }
  .stat-accent { color: var(--md-sys-color-primary); }
  .stat-ok { color: #4ade80; }
  a.stat-item {
    text-decoration: none;
    color: inherit;
    cursor: pointer;
  }
  a.stat-item:hover {
    border-color: var(--md-sys-color-primary);
  }
  a.stat-item:hover .stat-value {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  a.stat-item:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 2px;
  }
</style></head><body>
<h1>F1 <span>Live</span></h1>
<p class="lead">Stream Formula 1 in Stremio, Nuvio and AIOStreams</p>
<div class="divider" style="margin: 16px 0;"></div>

<div class="card promo-card">
  <div class="promo-content">
    <div class="promo-logo">
      <img src="https://torbox.app/assets/logo-bb7a9579.svg" alt="TorBox" width="48" height="48" style="width:48px;height:48px;border-radius:12px;background:#fff;">
    </div>
    <div class="promo-text">
      <h3>Supercharge Your Streaming Experience</h3>
      <p>Use my referral link to get <strong>3 months free</strong> on TorBox — instant high-quality streams, zero buffering, reliable debrid.</p>
    </div>
  </div>
  <a class="btn btn-secondary" href="${TORBOX_REFERRAL}" target="_blank" rel="noopener">Purchase TorBox</a>
</div>

<div class="divider" style="margin: 16px 0;"></div>

<div class="card">
  <h3>Automatic discovery</h3>
  <div class="check"><input type="checkbox" id="auto" ${autoChecked}><label>Scan public IPTV portals (Cloud Vault)</label></div>
  <div class="check"><input type="checkbox" id="reddit" ${redditChecked}><label>Also scan Reddit IPTV posts (slower)</label></div>
  <div class="check"><input type="checkbox" id="en" ${enChecked}><label>Prefer English feeds</label></div>
  <div class="check"><input type="checkbox" id="strict" ${strictChecked}><label>Strict English only (no fallback)</label></div>
  <div class="check"><input type="checkbox" id="epg" ${epgChecked}><label>Confirm feeds with their TV guide (EPG)</label></div>
  <div class="row">
    <div class="field"><label>Max streams</label><input type="number" id="max" value="${maxVal}" min="1" max="50"></div>
    <div class="field"><label>First-request wait (ms)</label><input type="number" id="wait" value="${waitVal}" min="0" max="20000"></div>
  </div>
</div>

<div class="divider" style="margin: 16px 0;"></div>

<button class="btn btn-primary btn-generate" onclick="build()">Generate Install Links</button>
<div id="result"></div>

<div class="divider"></div>

<div class="stats-card">
  <div class="stats-grid">
    <div class="stat-item">
      <span class="stat-label">Next refresh</span>
      <span class="stat-value" id="statNext">${nextRefreshMins} min<br><span class="unit-sm">(Interval: ${refreshIntervalMins} min)</span></span>
    </div>
    <a class="stat-item stat-link" href="${TORBOX_REFERRAL}" target="_blank" rel="noopener" title="Open the TorBox referral">
      <span class="stat-label">Streams found</span>
      <span class="stat-value stat-accent" id="statFound">${hits}</span>
    </a>
    <a class="stat-item stat-link" href="${TORBOX_REFERRAL}" target="_blank" rel="noopener" title="Open the TorBox referral">
      <span class="stat-label">Streams alive</span>
      <span class="stat-value stat-ok" id="statAlive">${aliveHits}</span>
    </a>
  </div>
</div>

<div class="divider"></div>

<div class="disclaimer">
  <h4>Disclaimers</h4>
  <ul>
    <li>This addon does <strong>not host</strong> any video content. It aggregates publicly available IPTV streams from third-party sources.</li>
    <li>We are <strong>not affiliated</strong> with Formula 1, Liberty Media, Apple TV, DAZN, Sky Sports, F1 TV, or any official broadcaster.</li>
    <li>Stream availability, quality, and language are <strong>not guaranteed</strong>. Feeds may go offline, change, or be geo-blocked at any time.</li>
    <li>Ensure you comply with local laws and terms of service of any accessed content.</li>
    <li>Schedule data sourced from a public API — session times may change without notice.</li>
  </ul>
</div>

<script>
function b64url(s){
  return btoa(unescape(encodeURIComponent(s))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
}
function copyManifestUrl() {
  const btn = document.getElementById('copyBtn');
  const text = btn.dataset.url || '';
  navigator.clipboard.writeText(text).then(() => {
    const original = btn.textContent;
    btn.textContent = 'Copied!';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = original;
      btn.classList.remove('copied');
    }, 2000);
  }).catch(() => {
    const original = btn.textContent;
    btn.textContent = 'Failed to copy';
    setTimeout(() => btn.textContent = original, 2000);
  });
}
function build(){
  const cfg = {
    autoDiscover: document.getElementById('auto').checked,
    redditCatalog: document.getElementById('reddit').checked,
    englishOnly: document.getElementById('en').checked,
    strictEnglish: document.getElementById('strict').checked,
    epg: document.getElementById('epg').checked,
    maxStreams: Number(document.getElementById('max').value) || 20,
    firstRunWaitMs: Number(document.getElementById('wait').value) || 0,
    xtreamUrl: '',
    xtreamUser: '',
    xtreamPass: '',
    m3uUrl: '',
    xmltvUrl: ''
  };
  if (!cfg.autoDiscover) {
    alert('Enable auto-discovery or add a custom source via the install URL.'); return;
  }
  const base = location.origin;
  const path = cfg.autoDiscover && !cfg.redditCatalog && !cfg.strictEnglish
    && cfg.englishOnly
    && cfg.epg && cfg.maxStreams === 20
    ? '/manifest.json'
    : '/' + b64url(JSON.stringify(cfg)) + '/manifest.json';
  const addonUrl = base + path;
  const stremio = 'stremio://' + addonUrl.replace(/^https?:\\/\\//,'');
  // Stremio Web opens the addon-install dialog for #/addons?addon=<manifest>.
  // Without the route it just loads the raw manifest JSON in a new tab.
  const stremioWeb = 'https://web.stremio.com/#/addons?addon=' + encodeURIComponent(addonUrl);
  document.getElementById('result').innerHTML =
    '<div class="button-group">' +
      '<a class="btn btn-primary" href="' + stremio + '">Install to Stremio Desktop</a>' +
      '<a class="btn btn-secondary" href="' + stremioWeb + '" target="_blank" rel="noopener">Install to Stremio Web</a>' +
    '</div>' +
    '<button class="btn btn-outline" id="copyBtn" data-url="' + addonUrl + '" onclick="copyManifestUrl()">Copy manifest URL</button>';
}

// The counters used to be frozen because Cloudflare cached the HTML for four
// hours. Fetch them again with a cache-busting URL so the card is always live.
async function refreshStats(){
  try {
    const res = await fetch('/status?_=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const s = await res.json();
    const found = document.getElementById('statFound');
    const alive = document.getElementById('statAlive');
    const next = document.getElementById('statNext');
    if (found) found.textContent = s.hits ?? 0;
    if (alive) alive.textContent = s.aliveHits ?? 0;
    const mins = (s.config && s.config.refreshMinutes) ? s.config.refreshMinutes : 5;
    const refreshMs = mins * 60000;
    const left = s.updatedAt ? Math.max(0, Math.round((s.updatedAt + refreshMs - Date.now()) / 60000)) : 0;
    if (next) next.innerHTML = left + ' min<br><span class="unit-sm">(Interval: ' + mins + ' min)</span>';
  } catch (e) {
    // Keep the server-rendered values if the request fails.
  }
}
refreshStats();
setInterval(refreshStats, 30000);
</script></body></html>`;
}

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'internal error' }, 500);
});

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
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
});
