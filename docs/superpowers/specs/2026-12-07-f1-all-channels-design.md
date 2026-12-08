# F1 Channels and Auto-Only Sources Design

## Intent

Replace **F1 Live & Upcoming** with a simpler **F1 Channels** category containing
one **F1 - All Channels** item. This becomes the session-independent home for
every auto-discovered link currently exposed through Plain GP and GP - All
Sources, supporting the later retirement of F1 Sessions.

Remove the remaining user-supplied M3U/Xtream backend. Its configuration UI was
already removed, but orphaned source loading, validation, configuration, and
tests remain. The addon now has exactly one stream origin: auto-discovered
public portals.

## Goals

- Remove the `f1-live` / **F1 Live & Upcoming** catalog from both movie and TV
  manifests and stop emitting its per-session catalog items.
- Add `f1-channels` / **F1 Channels** for both movie and TV, with one static
  meta named **F1 - All Channels**.
- Reuse the GP All Sources pipeline so the new item contains every non-dead
  auto-discovered link, including unverified backups, without a `maxStreams`
  cap and without depending on an ESPN session.
- Preserve the exact-union guarantee after user-source removal:
  `urls(F1 - All Channels) == urls(GP - All Sources)` for the same health
  snapshot, and `urls(Plain GP)` is a subset of that set.
- Remove all remaining user M3U/Xtream source, configuration, scheduler,
  validation, and test support.
- Preserve current rolling validation, health markers, numbering, Stream Stats,
  Playback Tip, and direct-playback behavior.

## Non-goals

- Do not remove or redesign **F1 Sessions**, Plain GP, or GP - All Sources in
  this change; their remaining auto-only behavior stays intact.
- Do not retain dormant user M3U/Xtream support or add a replacement user-source
  mechanism.
- Do not remove auto-discovered Xtream-protocol portal support in
  `src/portals.js`; only the separate user-owned source is removed.
- Do not add proxying, dependencies, or a new scheduler.
- Do not change the 30-minute detailed TTL, lightweight rechecks, health-state
  semantics, or account concurrency limits.

## Constraints

- Node.js 18+, ES modules, existing stdlib test runner; no new dependencies.
- Client stream requests remain cache-only and are never blocked by a harvest or
  full validation pass.
- All Sources keeps every non-dead auto feed and remains auto-only.
- Stream rows are URL-deduplicated by the existing candidate pipeline and keep
  sequential display numbering. Stream Stats and Playback Tip stay
  non-playable.
- No commit, push, or deploy until the user completes local testing and gives
  explicit approval.

## Approaches

### 1. Reuse All Sources — chosen

After user-source removal, GP All Sources is already the exact union of the two
GP views: Plain GP is a filtered, capped subset of the same auto candidates.
A static All Channels ID calls the existing pipeline with `allSources: true`.
This is the smallest implementation and prevents list drift or duplicate work.

### 2. Generate and merge both GP lists

Calling Plain GP and All Sources separately and merging by URL would be a more
literal union, but it duplicates processing, introduces session-specific EPG and
ordering behavior, and adds no links after user-source removal. Rejected.

### 3. Keep user sources dormant

Excluding user feeds only from the new catalog would leave unsupported source
loading, configuration, and validation code active elsewhere. Rejected because
the user explicitly requested complete backend removal.

## Catalog and metadata contract

The manifest continues to expose four catalogs: F1 Sessions and F1 Channels for
movie, and the same two for TV. The two `f1-live` declarations are replaced by:

```js
{ type: 'movie', id: 'f1-channels', name: 'F1 Channels' }
{ type: 'tv', id: 'f1-channels', name: 'F1 Channels' }
```

`f1-channels` ignores the ESPN schedule window and returns exactly one meta:

- ID: `f1esall-channels` (retains the manifest's `f1es` prefix)
- Name: `F1 - All Channels`
- Description: all non-dead auto-discovered F1 channels, including backups and
  unverified feeds
- Existing F1 artwork and Sport/Motorsport genres
- Movie and TV variants share the ID; TV is marked as a live channel without
  scheduled-videos metadata

The catalog item remains present even when no ESPN event is in the configured
window or no streams are currently available. Requests for legacy `f1-live`
catalog URLs return an empty `metas` array rather than falling through to GP
items. Existing session/GP meta and stream IDs continue resolving for client
compatibility.

A small focused module owns the static ID and meta builder so server routes and
tests share one contract.

## Stream behavior

The All Channels stream route recognizes `f1esall-channels` before GP/session
lookup. It uses a synthetic currently-live window only for presentation, then
calls:

```js
findSessionStreams(cfg, syntheticLiveSession, { fast: true, allSources: true })
```

No ESPN session lookup, session-specific EPG requirement, Verified Only filter,
or `maxStreams` cap applies. Feed descriptions therefore show the normal live
label rather than an unrelated GP's `Ended`/schedule label. If no auto feed is
available, the response contains only Stream Stats and Playback Tip.

Because the same candidate function, health filter, language policy, URL
 deduplication, builder, and numbering are used, the playable URL set is the
same as GP All Sources for the same cache snapshot. Plain GP auto links are a
subset by construction; no second merge path is needed.

## User-source removal

Remove the following behavior and its tests/documentation:

- `src/sources/m3u.js` and `src/sources/xtream.js`, including M3U/XMLTV parsing,
  user playlist loading, and user-owned Xtream loading
- M3U/Xtream candidate construction and EPG branches in
  `src/session-streams.js`; only auto candidates remain
- User-health caching and `applyUserHealth` / `validateUserCandidates` in
  `src/rolling-validation.js`
- M3U-specific identity and user-source casing branches in
  `src/probe-scheduler.js`, `src/playback-health.js`, and `src/format.js`;
  auto `.ts` to `.m3u8` playback/probe rewriting remains
- `xtreamUrl`, `xtreamUser`, `xtreamPass`, `m3uUrl`, and `xmltvUrl` from the
  configuration defaults/encoding, configure payload, redaction comments, and
  user-facing documentation
- BYO M3U/Xtream fixtures and tests, replaced by auto-only contract and
  legacy-config regression coverage

`autoDiscover` remains required for a usable configuration. Existing encoded
URLs containing removed keys are parsed by ignoring those keys; configurations
with auto-discovery enabled keep working. Legacy user-source-only
configurations with `autoDiscover:false` become invalid and no removed URL is
fetched. This is an intentional breaking change for the unsupported feature.

Historical design documents remain historical; current README and behavior
documentation are updated to the auto-only model and new routes.

## Testing

Use TDD and preserve the existing suite's auto-discovery, scheduler, health, and
presentation coverage. Add or update tests for:

- Manifest has exactly F1 Sessions + F1 Channels for movie and TV, with no
  `f1-live` declaration.
- Movie/TV `f1-channels` catalogs each return only `F1 - All Channels`, with the
  static ID and correct live-TV metadata; no ESPN session is required.
- Legacy `f1-live` catalog responses are empty.
- All Channels meta works directly and its stream route needs no session.
- Playable URLs in All Channels equal GP All Sources and include every Plain GP
  URL for the same fixture; unverified backups and configured-cap overflow stay
  included, confirmed-dead feeds stay excluded.
- Empty harvest yields only Stream Stats + Playback Tip.
- Numbering, health markers, HLS playback URLs, and non-playable row contracts
  remain unchanged.
- Removed M3U/Xtream modules are no longer imported; legacy config keys cannot
  trigger source network requests, and auto-only configs round-trip normally.
- Existing rolling validation and shared-scheduler tests pass without the user
  health cache.

Run the full suite and local configured endpoints. Verify both movie and TV
catalogs, direct meta/stream responses, exact URL-set equality with GP All
Sources, Plain GP subset inclusion, and empty-state behavior.

## Release

Implement in the existing isolated `rolling-verified-streams` worktree using
subagent-driven development and independent review. Restart only the local test
server for user testing. Do not commit, push, or deploy without explicit
post-test approval.
