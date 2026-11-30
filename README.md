# F1 Live

A Stremio addon that discovers live Formula 1 streams automatically. It scans a
public catalog of IPTV portals, keeps the F1 channels, verifies they are alive,
and exposes each Grand Prix session as a playable catalog item.

Works with Stremio (Desktop, Web and the Live TV section), Nuvio, and
AIOStreams.

## Quick start

```bash
npm install
npm start           # http://localhost:7000/configure
```

Open `/configure`, pick your options, and install the generated manifest URL.
The bare `/manifest.json` URL works too with the default configuration.

## Routes

| Route | Purpose |
|-------|---------|
| `/` | Redirects to `/configure` |
| `/configure` | Setup page with install links |
| `/<config>/configure` | Setup page pre-filled from an encoded config |
| `/manifest.json` | Addon manifest (default config) |
| `/<config>/manifest.json` | Addon manifest (encoded config) |
| `/<config>/catalog/{movie,tv}/f1.json` | Session catalog |
| `/<config>/meta/{movie,tv}/<id>.json` | Session details |
| `/<config>/stream/{movie,tv}/<id>.json` | Stream list for a session |
| `/status` | Harvester status JSON (`?refresh=1` also forces a scan) |
| `/admin/refresh?token=<F1_ADMIN_TOKEN>` | Admin: force a harvest now (requires `F1_ADMIN_TOKEN`) |
| `/debug` | Manifest/session/request diagnostics |

Sessions are exposed as both `movie` and `tv` items with the same IDs, so the
addon works in clients that only understand one of the two content types.

## How it works

1. A catalog of public Xtream portals is fetched (Cloud Vault CSV, optional
   Reddit sources, or `F1_CATALOG_FILE` / `F1_CATALOG_URL` overrides).
2. Portals are verified and their live channel lists are scanned for F1 feeds.
3. Feeds are probed for liveness; EPG data is used to confirm the right session.
4. Results are cached on disk and refreshed in the background. Client stream
   requests are answered cache-only, so a scan never blocks playback.

The stream list starts with a non-playable info row showing
`Found N · Alive N · Refreshed N min ago`, followed by the best F1 feeds.
Each real stream sends only `name` (the cleaned channel) and `description`
(language · quality · LIVE/schedule · guide), never `title` — Stremio aliases
`title` to `description`, and sending both makes it drop the whole list.

Streams point directly at the portal: the addon never relays video bytes, so
playback does not consume the addon host's bandwidth. The trade-off is that the
client must be able to reach the portal itself and handle its user-agent,
Referer and HTTP/HTTPS requirements.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example) for
the full list and defaults. The important ones for deployment:

- `F1_SECRET` — encryption secret for the harvest cache. Generated into
  `data/secret` (0600) if unset. Rotating it resets the cached feeds.
- `PORT` / `HOST` — HTTP listener.
- `F1_AUTO_START=0` — disable the startup scan.
- `F1_REFRESH_MS` — background harvest interval (default `300000` = 5 min).
- `F1_ADMIN_TOKEN` — unlocks `GET /admin/refresh?token=<value>`, which forces a
  harvest immediately. The endpoint is disabled when unset.

## Security notes

- The harvest cache is encrypted at rest with a key derived from `F1_SECRET`;
  portal credentials never appear in `harvest.json` as plaintext.
- `F1_SECRET_FILE` must resolve inside the working directory.

## Tests

```bash
npm test
```
