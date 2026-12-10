# F1 Live

A Stremio addon that acts as a search engine for live F1 links. It scrapes
public source catalogs, finds candidate links, checks whether they respond, and
exposes each Grand Prix as two catalog items: a curated list and an All Sources
list. A separate F1 Channels catalog provides one session-independent item
containing the same complete auto-discovered link union.

Works with Stremio (Desktop, Web and the Live TV section), Nuvio, and
AIOStreams.

## Quick start

```bash
npm install
npm start           # http://localhost:7000/configure
```

Open `/configure`, pick your options, and install the generated manifest URL.
Stremio installs must use that configured URL, even with default settings. The
bare `/manifest.json` intentionally marks configuration as required so the
public status checker stops at needs-config; configured manifests omit that
flag. Existing bare-link installs should reinstall with a generated link.

## Routes

| Route | Purpose |
|-------|---------|
| `/` | Redirects to `/configure` |
| `/configure` | Setup page with install links |
| `/<config>/configure` | Setup page pre-filled from an encoded config |
| `/manifest.json` | Bare manifest; requires configuration for status monitoring |
| `/<config>/manifest.json` | Installable manifest without the configuration requirement |
| `/<config>/catalog/tv/f1.json` | F1 Sessions Grand Prix catalog |
| `/<config>/catalog/tv/f1-channels.json` | F1 Channels catalog with one static `F1 - All Channels` item |
| `/<config>/catalog/tv/f1-live.json` | Legacy removed F1 Live & Upcoming catalog; always returns `metas: []` |
| `/<config>/meta/tv/<id>.json` | Grand Prix details, or static All Channels details for `f1esall-channels` |
| `/<config>/stream/tv/<id>.json` | Stream list for a Grand Prix or All Channels |
| `/status` | Harvester status JSON, including aggregate `validation` timings and queue metrics (`?refresh=1` also forces a scan) |
| `/admin/refresh?token=<F1_ADMIN_TOKEN>` | Admin: force a harvest now (requires `F1_ADMIN_TOKEN`) |
| `/analytics?token=<F1_ANALYTICS_TOKEN>` | Read-only usage dashboard (30-day window, `?days=7\|30\|90`) |
| `/analytics.json?token=<F1_ANALYTICS_TOKEN>` | Same data as JSON; `Authorization: Bearer` also accepted |
| `/debug` | Manifest/session/request diagnostics (config and tokens redacted) |

Each Grand Prix appears twice in F1 Sessions: `Name GP` is Verified Only — a
curated, channel-diverse selection of feeds that passed a detailed playback
check within the last 30 minutes, capped by `maxStreams`. If no feed qualifies,
it returns only non-playable rows: Stream Stats and Playback Tip. `Name GP - All Sources`
lists every non-dead auto-discovered feed that passes the same language filter,
including backups and unverified feeds, with no `maxStreams` cap.

F1 Channels contains exactly one static item, `F1 - All Channels`
(`f1esall-channels`). It uses the same auto-only, uncapped All Sources pipeline,
so for the same health snapshot its playable URL list exactly equals the Grand
Prix All Sources list and includes every Plain GP URL. It does not require an
ESPN session or the configured F1 Sessions window. An empty harvest returns only
Stream Stats and Playback Tip.

The manifest exposes exactly two TV catalogs: F1 Sessions and F1 Channels. Movie
is not an advertised type. Direct movie URLs remain available for compatibility
with previously generated links but are not included in the manifest. The old F1
Live & Upcoming declarations are removed and their legacy catalog URLs return
empty lists. Automatic link discovery is the only source model; user-supplied
source backends are not used.

## How it works

1. Source metadata is fetched from public catalogs (Cloud Vault CSV, optional
   Reddit sources, or `F1_CATALOG_FILE` / `F1_CATALOG_URL` overrides).
2. Candidate links are collected and filtered for F1 channels.
3. Links are checked for liveness; EPG data is used to confirm the right session.
4. Results are cached on disk and refreshed in the background. Client stream
   requests are answered cache-only, so a scan never blocks playback.
5. Every 5 minutes, a rolling validator drains bounded batches of unknown and
   stale feeds while runnable work remains, then sleeps until the next feed or
   account is eligible. TS feeds must return MPEG-TS bytes; HLS feeds must return
   a playlist and a real MPEG-TS segment. Detailed probes validate the exact
   playback URL. A healthy pass becomes due for refresh after 25 minutes but
   remains valid for plain Verified Only for 30 minutes; dead feeds retry after
   15 minutes, busy feeds after 5 minutes, and inconclusive feeds after about 60
   seconds. Retry backoff uses the latest detailed or lightweight check.
6. Feeds with an earlier detailed pass also get a lightweight non-detailed
   recheck every 15 minutes and once at T-2 minutes before a session starts.
   These use `probeStream` on the original URL and never extend `probedAt` or
   make a feed eligible for plain Verified Only. Explicit media/HTTP failure can
   remove a feed; a timeout or other transport failure is inconclusive instead,
   and a busy response marks the account busy. Harvest, rolling validation, and
   these rechecks share one scheduler: one feed at a time per canonical account,
   at most two accounts globally, and one account-wide 5-minute cooldown after
   any busy response. Queued work resumes after that cooldown.

`/status.validation` reports aggregate detailed/lightweight probe counts and
durations, result-state totals, rolling and next-due state, due-feed counts, and
scheduler queue depth. It contains no account keys, portal URLs, or credentials.

The stream list starts with non-playable Stream Stats and Playback Tip rows,
followed by the curated plain list or the uncapped All Sources/All Channels list,
depending on the item you open. Each real stream sends `name` (the cleaned
channel), `description` (language · quality · LIVE/schedule · guide), and
`behaviorHints.notWebReady` so Stremio uses its streaming-player path. It never
sends `title` — Stremio aliases `title` to `description`, and sending both makes
it drop the whole list. Auto-discovered TS feeds use the source host's direct
HLS (`.m3u8`) URL for playback.

Detailed probes also inspect the downloaded media: H.264 SPS supplies actual
width and height, while MPEG-TS audio descriptors or HLS audio tags supply track
language. Descriptions show exact `WIDTH×HEIGHT` and observed audio language
when available, with HLS metadata and channel-name tags as fallbacks. Streams
are ordered by recent detailed verification, recent lightweight verification,
resolution, then English preference before EPG/channel tie-breakers. Audio
language describes the track metadata, not speech recognition.

Every playable feed is prefixed `1.`, `2.`, through `N.` in display order, so
rows stay distinguishable even when they share a channel name. Descriptions
also carry `Source: <short-domain>` and health markers: `(✅ N mins ago)` for
a recent detailed pass, otherwise `(✔️ N mins ago)` for a recent successful
lightweight recheck, plus `(busy)` or `(unverified)`. The lightweight marker is
valid for 15 minutes and never substitutes for detailed verification in plain
Verified Only. F1 Sessions TV metas are live channels with scheduled programme
data; F1 Channels TV metas are live channels without scheduled-videos metadata.

Streams point directly at third-party hosts: the addon never relays video bytes,
so playback does not consume the addon host's bandwidth. The trade-off is that
the client must be able to reach the stream host itself and handle its
user-agent, Referer and HTTP/HTTPS requirements.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example) for
the full list and defaults. `F1_HTTP_LOG=1` enables per-request/stream trace
logs; leave it unset for the normal small scheduler/error log volume.
The important ones for deployment:

- `F1_SECRET` — encryption secret for the harvest cache. Generated into
  `data/secret` (0600) if unset. Rotating it resets the cached feeds.
- `PORT` / `HOST` — HTTP listener.
- `F1_AUTO_START=0` — disable the startup scan.
- `F1_REFRESH_MS` — background harvest interval (default `300000` = 5 min).
- `F1_PROBE=0` — disables harvest, rolling, and lightweight media probes.
  Existing detailed passes can age out normally, but plain Verified Only cannot
  gain new playable entries while probing is disabled.
- `F1_ADMIN_TOKEN` — unlocks `GET /admin/refresh?token=<value>`, which forces a
  harvest immediately. The endpoint is disabled when unset.
- `F1_ANALYTICS_TOKEN` — unlocks the separate read-only `/analytics` dashboard
  and `/analytics.json` API. Disabled when unset; it cannot force a harvest.
- `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` — Turso (libSQL) analytics storage.
  With neither set, a local `data/analytics.db` file is used for development.

## Analytics

The dashboard counts aggregate usage without identifying anyone. Each visitor
is reduced to an HMAC scoped to a single UTC day (the day is part of the key),
so hashes from different days cannot be joined. Raw addresses and user agents
are never stored, `/analytics` excludes its own traffic, and day-scoped hashes
are deleted after 40 days.

The headline is **stream visitor days**: the sum of each day's unique people who
received at least one playable feed from a `/stream` request. A request that
returns only the status row is counted in **stream requests** and **empty stream
lists**, but not as a stream visitor. The ledger also shows **all addon
visitors** (any successful addon request) for context.

A window total is the sum of daily uniques, not a deduplicated person count.
That is the only defensible aggregate with daily-only identity: one person
visiting on two days counts twice, and several people behind one shared address
count as one per day. The dashboard also shows the previous window, the daily
average, peak day, stream requests, and the empty-list rate.

The visitor address is read from `cf-connecting-ip`, then the first
`x-forwarded-for` entry, then `x-real-ip`. That is correct behind BeamUp or
Cloudflare, which set those headers; a directly exposed instance can be made to
report inflated counts by forging them, so keep the addon behind the proxy.

AIOStreams may call the addon from its own server, so many AIOStreams users can
collapse into one address per day. A household or shared IP also counts once.
Treat the numbers as a lower bound on people, not an audience measurement.

```bash
# local development: no Turso account needed
PORT=7000 F1_ANALYTICS_TOKEN=test F1_AUTO_START=0 npm start
# then open http://localhost:7000/analytics?token=test
```

### Free Turso setup

The free Turso plan is enough for this addon (100 databases, 5 GB storage,
500M row reads and 10M row writes per month):

1. Sign in at <https://app.turso.tech> and create a database (for example
   `f1-live-analytics`). No credit card is required.
2. Copy the database URL (`libsql://…turso.io`) and create a database token.
3. Set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and a long random
   `F1_ANALYTICS_TOKEN` on the host.
4. Restart the app. The schema is created on the first recorded visit.

On BeamUp, `<slug>/<project>` is the app name from the `beamup` git remote
(`git remote -v`), for example `f290f50675d2/f1live`. Set one variable per
command — the BeamUp SSH wrapper only forwards a single `KEY=value` per call:

```bash
ssh dokku@a.baby-beamup.club config:set f290f50675d2/f1live TURSO_DATABASE_URL='libsql://…turso.io'
ssh dokku@a.baby-beamup.club config:set f290f50675d2/f1live TURSO_AUTH_TOKEN='…'
ssh dokku@a.baby-beamup.club config:set f290f50675d2/f1live F1_ANALYTICS_TOKEN='…'
```

`config:set` does not force a restart, so redeploy (`git push beamup main:main
-f`) or restart the app in the BeamUp panel afterwards. Then open
`https://f290f50675d2-f1live.baby-beamup.club/analytics?token=<token>`.
Without the Turso pair the app falls back to `data/analytics.db`, which is
deleted on the next BeamUp rebuild.

## Security notes

- The harvest cache is encrypted at rest with a key derived from `F1_SECRET`;
  source credentials never appear in `harvest.json` as plaintext.
- `F1_SECRET_FILE` must resolve inside the working directory.
- `/debug` and the request log redact the `/<config>/` segment (it can contain
  source credentials) and any `token=` query value.

## Tests

```bash
npm test
```

## Content and DMCA

This project is a search engine and link-discovery tool. It does not provide,
host, or distribute any content, and it does not relay video. All media remains
on third-party stream hosts. Any DMCA or content-removal notices should be sent
to the relevant stream host, not to this project.

You are responsible for the sources you add and for following your provider's
terms and the law where you live.
