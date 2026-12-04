# Grand Prix Catalog and All Sources Design

## Intent

Replace the per-session items in the **F1 Sessions** catalog with two Grand Prix-level items per weekend:

- `Abu Dhabi GP` — today's curated stream selection, capped by `maxStreams`.
- `Abu Dhabi GP - All Sources` — every auto-discovered F1 feed that is not known dead, including backups and unverified feeds, with no `maxStreams` cap.

The plain item keeps the current selection behavior. The All Sources item is a superset of the plain item's auto-discovered feeds. **F1 Live & Upcoming** is unchanged.

## Goals

- Emit exactly two catalog items per Grand Prix in `movie/f1` and `tv/f1`.
- Name them `<shortName>` and `<shortName> - All Sources`, for example `Abu Dhabi GP` and `Abu Dhabi GP - All Sources`.
- Keep the plain item's channel-diverse selection, per-account allowance, and `maxStreams` cap.
- In All Sources, include backups (same logical channel, multiple feeds), ignore `maxStreams`, and keep verified-alive plus unverified feeds.
- Remove `alive === false` feeds from All Sources unconditionally.
- Keep the status row first in both lists, with an accurate `Showing N` count.
- Keep old session IDs working for cached clients.
- Keep search working for Grand Prix names, circuits, countries, and session words.

## Non-goals and anti-goals

- Do not change the **F1 Live & Upcoming** catalog or its session-based items.
- Do not add a third manifest catalog.
- Do not include user M3U/Xtream feeds in All Sources. The plain item keeps them.
- Do not change harvest probing, liveness semantics, stream URLs, or the no-relay rule.
- Do not remove session-specific endpoints or break old session IDs.
- Do not change language filtering: All Sources follows the same `englishOnly` / `strictEnglish` behavior as the plain item.
- Do not commit, push, or deploy without explicit approval.

## Constraints

- All IDs must start with `f1es`.
- Fast client requests must never probe auto-discovered feeds.
- The status row remains the first, non-playable stream.
- The change stays dependency-free and server-rendered.
- Existing tests and session behavior must keep passing.

## Approaches considered

1. **Group at the boundary (chosen).** Keep ESPN session objects. Add a small Grand Prix grouping module used by the catalog, meta, and stream handlers. New GP IDs encode the event ID and variant; old session IDs keep resolving.
2. **Model Grands Prix in the ESPN layer.** Cleaner long-term, but rewrites schedule parsing and both catalogs. Rejected as too much risk for this change.
3. **Synthesize fake GP sessions.** Reuses session code, but makes the session model lie and complicates TV video handling. Rejected.

For stream selection, add an `allSources` mode to the existing pipeline instead of a second copy. A post-processing step cannot recover backups already dropped by the plain selector.

## Design

### Grand Prix grouping (`src/grand-prix.js`, new)

Pure helpers over the existing session array:

```js
groupSessionsByGrandPrix(sessions, now) // -> [{ eventId, shortName, raceName, circuit, country, sessions, primary }]
grandPrixId(group, allSources = false)  // "f1es<eventId>" | "f1es<eventId>-all"
parseGrandPrixId(id)                    // -> { eventId, allSources } | null
grandPrixMeta(group, type, allSources, logo, now)
```

- Group by `eventId`; fall back to `shortName + round` when missing.
- `primary` is the live session if one is on, otherwise the earliest upcoming session, otherwise the most recent session. It supplies the card time, live hint, and EPG target.
- Groups sort by `primary.start`.
- Each group yields two metas, plain first, then All Sources.

### Catalog

- `f1`: group the in-window sessions, then emit two `grandPrixMeta` items per group.
- `f1-live`: unchanged; still emits `sessionMeta` per session with the existing time filter.
- Search matches the group's `shortName`, `raceName`, `circuit`, `country`, and session labels. Both variants match the same search.

### Meta

- Try the existing session lookup first, so old IDs still work.
- If no session matches, parse a GP ID and resolve the group from the same wide window used by `findSession` (past 7 days, next 21 days).
- Catalog TV items keep today's no-videos shape. The full TV meta response carries one video whose ID is `<gpId>:epg:<primary.start ISO>`; the stream handler strips `:epg:...` before resolving.
- The All Sources meta description says it includes backups and unverified feeds.
- Reuse the existing session meta builder: move `sessionMeta` to `src/meta.js` and import it from both `server.js` and `grand-prix.js` rather than duplicating its fields.

### Streams

- `streamHandler` strips a trailing `:epg:...`, tries `findSession`, then falls back to a GP lookup.
- A GP request passes `{ allSources: variant === 'all' }` into `findSessionStreams`.
- In All Sources mode:
  - Build auto-discovered candidates only.
  - Apply the existing F1 keyword, language, and English filters.
  - Apply the existing cached EPG scoring and ranking.
  - Keep `alive === true` and unverified (`null`/`undefined`) feeds.
  - Remove `alive === false` unconditionally.
  - Skip channel dedupe, per-account allowance, and the `maxStreams` cap.
  - Keep URL dedupe and the existing sort order.
- Plain mode is unchanged.

## Test plan

- Unit: sessions from one event group together; representative session chooses live, then next, then latest; two metas have exact names and IDs.
- Unit: All Sources keeps verified and unverified feeds, removes dead feeds, keeps same-channel backups, ignores `maxStreams`, and excludes M3U/Xtream.
- Integration: `movie/f1` and `tv/f1` return two items per GP; `f1-live` still returns session items.
- Integration: both GP metas resolve; both stream endpoints work; the plain list respects `maxStreams`; All Sources is longer when unverified backups exist and never contains a dead feed.
- Regression: old session IDs and their stream endpoints still work.
- Search: `search=abu dhabi` returns both GP variants.

## Files

- `src/grand-prix.js` (new)
- `src/meta.js` (new; existing session meta builder moved here)
- `src/server.js`
- `src/session-streams.js`
- `test/run-tests.mjs`
- `README.md` (catalog description)

## Open decisions settled

- Superset All Sources: keep unverified but non-dead feeds.
- All Sources is auto-discovery only.
- Plain item keeps user M3U/Xtream sources and current selection.
- GP timing comes from the representative session.
- No version bump, commit, or deploy until the change is tested and approved.
