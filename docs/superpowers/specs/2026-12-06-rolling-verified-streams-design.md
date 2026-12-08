# Rolling Validation and Verified Only Streams Design

## Intent

Many All Sources rows are unverified and some never play. Add rolling health
validation so the plain Grand Prix entry can contain only recently verified
feeds, while All Sources keeps its complete backup list with health indicators.
This improves confidence without promising that any public portal will remain
available.

## Goals

- The plain `Name GP` entry shows only feeds that passed a recent detailed
  playback check.
- All Sources remains the superset, including backups and unknown feeds, and
  shows each feed's health/check state.
- Validate TS and HLS correctly: a 200 playlist alone is not enough.
- Keep health results short-lived and recheck them in the background.
- Never block a Stremio stream request on a full validation pass.

## Non-goals

- Do not guarantee future playback or label a feed "working for the day".
- Do not remove All Sources or change its auto-only, non-dead superset behavior.
- Do not relay video bytes or add a proxy.
- Do not probe every feed in parallel or take a single-slot account offline.

## Constraints

- Per-account probes are sequential; at most two accounts are probed in
  parallel. Use short timeouts and cooldowns.
- `401`/`429` means `busy`, not dead.
- HLS validation requires a playlist and a real segment. TS validation requires
  MPEG-TS bytes.
- Health metadata includes `alive`, `probedAt`, `recheckedAt`, and `detail`; it
  is not a permanent whitelist. Result application remains keyed by URL.
- Client requests continue to be answered from cache immediately.
- `F1_PROBE=0` disables every background media-probe path. Plain Verified Only
  cannot gain new playable entries while detailed probing is disabled.

## Approaches

1. **Rolling validation + Verified Only (chosen).** Small background batches
   continuously check unknown and stale feeds. The plain GP entry filters to
   recently verified feeds; All Sources shows health indicators.
2. **Pre-session-only deep validation.** A full pass at T-6h and another at
   T-30m. Less continuous work, but large bursts and results go stale before
   playback.
3. **Badges only.** Keep every feed in both lists and show health without
   filtering. Rejected because the user explicitly wants the plain GP entry to
   be Verified Only.

## Design

### Health states

Each harvested feed gets `alive`, `probedAt`, `recheckedAt`, and `detail`:

- `alive === true`: the latest detailed check passed.
- `alive === false`: the endpoint or media is confirmed unavailable.
- `alive === null` with `detail === 'busy'`, `'http-401'`, or `'http-429'`:
  401/429 or another temporary account conflict.
- `alive === null`: not checked yet, timed out, or otherwise inconclusive.

`alive` expires after **30 minutes** using only the detailed `probedAt`. `dead`
is retried after **15 minutes**, `busy` after **5 minutes**, and `unknown` after
about **60 seconds**. Retry backoff uses the latest relevant detailed or
lightweight timestamp without extending the detailed TTL.

### Rolling validator

The existing harvest continues to run every **5 minutes**. It refreshes the
candidate feeds; it does not validate every feed each time. After each harvest,
the validator processes the next bounded batch, resuming where it left off and
prioritizing unknown and oldest-checked feeds. Only one feed per account at a
time, at most two accounts in parallel. Persist results after each batch.

The batch is sized so a full rolling pass normally completes within the
30-minute validity window. This is one continuous rolling pass, not a full
revalidation every 5 minutes. Harvest detailed probes, rolling probes, user
M3U/Xtream probes, and non-detailed rechecks share one completion-driven
scheduler: one feed at a time per canonical account and at most two accounts
globally. Canonical Xtream/auto identity is normalized portal base URL plus
username; M3U accounts remain distinct by playlist URL.

Already detailed-verified auto feeds also receive a lightweight `probeStream`
recheck on the original URL every 15 minutes and once at T-2 minutes before a
session. Automatic imminent-session discovery is independent of routine due
work, and overlapping triggers retain their intent. Lightweight passes update
`recheckedAt` but never extend `probedAt` or grant plain Verified Only eligibility.

### Verified Only plain list

The plain `Name GP` entry includes only feeds with `alive === true` and a
detailed `probedAt` within the last **30 minutes**, including user M3U/Xtream feeds.
If none qualify, it returns only non-playable rows (Stream Stats and Playback
Tip), with a "No verified streams" message. All Sources remains the fallback for backups and unverified feeds.

### All Sources indicators

All Sources keeps its existing non-dead superset. Descriptions add
`(✅ N mins ago)` for a recent detailed pass, otherwise `(✔️ N mins ago)` for a
successful lightweight pass within its 15-minute interval, plus `(busy)` or `(unverified)`.
The detailed marker uses `probedAt`; the lightweight marker uses `recheckedAt`
and never substitutes for detailed verification in the plain list. No other
health-based filtering applies beyond removal of confirmed-dead feeds.

### Validation details

- Detailed TS checks require MPEG-TS sync bytes. HLS checks require a playlist
  and a real MPEG-TS segment; a playlist without a playable segment is not alive.
  Playlists are capped at 1 MiB and redirect-relative URLs resolve against final
  response URLs.
- Auto/Xtream `.ts` playback URLs are rewritten to `.m3u8` for Stremio and for
  detailed probing regardless of source casing. User M3U URLs are never rewritten.
- Only confirmed HTTP endpoint/segment-unavailable results become dead. Timeout,
  malformed playlists, bad TS, and bad segments remain unknown with their real detail.
- Non-detailed rechecks alone reuse `probeStream`, always on the original URL.

## Testing

- Health state transitions, expiry, and backoff.
- HLS playlist + segment success, playlist-only 200, segment 401, and TS bytes.
- Plain list includes only recent alive feeds and returns status-only when none
  qualify.
- All Sources keeps backups and shows health markers.
- Per-account probes never run concurrently, including across auto and equivalent
  user-Xtream paths; saturated global submissions and rejections still drain.
- Lightweight recheck timing, T-2 discovery/queueing, marker precedence, and
  detailed/non-detailed retry timestamps.
- `F1_PROBE=0` produces no media requests through any background probe path.
- The rolling pass resumes after each 5-minute harvest without blocking client
  requests and normally completes within the 30-minute validity window.
- Full suite passes; local endpoints verified.

## Release

Implement with TDD. Commit locally after verification. Push and deploy only
with explicit approval.
