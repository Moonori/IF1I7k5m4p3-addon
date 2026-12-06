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
- Health metadata includes `state`, `checkedAt`, and `detail`; it is not a
  permanent whitelist.
- Client requests continue to be answered from cache immediately.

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

Each harvested feed gets `state`, `checkedAt`, and `detail`:

- `alive`: the detailed check passed recently.
- `dead`: the endpoint or media is confirmed unavailable.
- `busy`: 401/429 or another temporary account conflict.
- `unknown`: not checked yet, timed out, or otherwise inconclusive.

`alive` expires after **3 hours**. `dead` is retried after **15 minutes**.
`busy` is retried after **5 minutes**. `unknown` has no validity claim.

### Rolling validator

The existing harvest continues to run every **5 minutes**. It refreshes the
candidate feeds; it does not validate every feed each time. After each harvest,
the validator processes the next bounded batch, resuming where it left off and
prioritizing unknown and oldest-checked feeds. Only one feed per account at a
time, at most two accounts in parallel. Persist results after each batch.

The batch is sized so a full rolling pass normally completes within the
3-hour validity window. This is one continuous rolling pass, not a full
revalidation every 5 minutes and not a separate pre-session schedule.

### Verified Only plain list

The plain `Name GP` entry includes only feeds with `state === 'alive'` and a
`checkedAt` within the last **3 hours**, including user M3U/Xtream feeds.
If none qualify, it returns only non-playable rows (Stream Stats and Playback
Tip), with a "No verified streams" message. All Sources remains the fallback for backups and unverified feeds.

### All Sources indicators

All Sources keeps its existing non-dead superset. Descriptions add a compact
health marker: `✓ HH:MM` for a recent detailed pass, `busy`, or `unverified`.
No health-based filtering beyond the existing removal of confirmed-dead feeds.

### Validation details

- Reuse `probeStream` for TS endpoints.
- Add an HLS check that fetches the playlist, resolves a segment, and verifies
  MPEG-TS bytes. A playlist without a playable segment is not alive.
- Auto/Xtream playback URLs remain HLS for Stremio. Probes may use the `.ts`
  endpoint for TS feeds and the HLS endpoint for HLS validation.

## Testing

- Health state transitions, expiry, and backoff.
- HLS playlist + segment success, playlist-only 200, segment 401, and TS bytes.
- Plain list includes only recent alive feeds and returns status-only when none
  qualify.
- All Sources keeps backups and shows health markers.
- Per-account probes never run concurrently.
- The rolling pass resumes after each 5-minute harvest without blocking client
  requests and normally completes within the 30-minute validity window.
- Full suite passes; local endpoints verified.

## Release

Implement with TDD. Commit locally after verification. Push and deploy only
with explicit approval.
