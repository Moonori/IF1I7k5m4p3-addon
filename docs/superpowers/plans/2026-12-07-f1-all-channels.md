# F1 Channels and Auto-Only Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace F1 Live & Upcoming with an F1 Channels catalog containing F1 - All Channels, while removing every remaining user-supplied M3U/Xtream backend path.

**Architecture:** First make stream generation auto-only, then remove the orphaned user-health scheduler API. Add a static All Channels meta/ID whose stream route reuses `findSessionStreams(..., {allSources:true})`, making its playable URL set identical to GP All Sources by construction.

**Tech Stack:** Node.js 18+, ES modules, Hono, existing Node stdlib tests (`npm test` / `node test/run-tests.mjs`); no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-07-f1-all-channels-design.md`

## Global Constraints

- Manifest catalogs are exactly F1 Sessions and F1 Channels for each of movie and TV; `f1-live` is removed and legacy `f1-live` responses are empty.
- The new catalog ID is `f1-channels`; the only item is `F1 - All Channels` with ID `f1esall-channels`.
- All Channels uses every non-dead auto-discovered feed, including unverified backups, with no `maxStreams` cap and no ESPN-session dependency.
- For the same health snapshot, `urls(F1 - All Channels) == urls(GP - All Sources)` and `urls(Plain GP)` is a subset of that set.
- Remove `xtreamUrl`, `xtreamUser`, `xtreamPass`, `m3uUrl`, and `xmltvUrl` support everywhere; auto-discovered Xtream-protocol portals in `src/portals.js` remain supported.
- Existing encoded URLs with auto-discovery enabled ignore removed keys and never fetch their URLs; `autoDiscover:false` configurations are invalid.
- Preserve rolling validation, health markers, numbering, Stream Stats, Playback Tip, direct playback, and the two-account scheduler.
- No new dependencies, proxying, or unrelated redesign of F1 Sessions.
- Do not commit, push, or deploy. Restart only the local test server for user testing.

## Review Focus

- Empty/unavailable ESPN schedule: All Channels catalog/meta/stream still works; tested in Task 3 static-route tests.
- Unverified backups and feeds beyond Plain GP's cap: every URL appears in All Channels; tested in Task 3 URL-set equality assertions.
- Legacy `f1-live` request: returns no metas rather than falling through to GP items; tested in Task 3.
- Legacy config containing user URLs/credentials: no user-source request occurs; tested in Task 1 with instrumented local endpoints.
- Movie and TV variants: same static ID, correct live-TV shape, no scheduled-videos dependency; tested in Task 3.

---

### Task 1: Auto-only candidates and configuration

**Files:**
- Delete: `src/sources/m3u.js`
- Delete: `src/sources/xtream.js`
- Modify: `src/session-streams.js`
- Modify: `src/config.js`
- Modify: `src/configure.js`
- Modify: `src/playback-health.js`
- Modify: `src/format.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Preserves: `findSessionStreams(cfg, session, {fast=true, allSources=false})`, now using auto-discovered candidates only.
- Preserves: `playbackProbeUrl(feed)` and `buildStream(feed, options)`; `.ts` → `.m3u8` rewriting applies only to `source === 'auto'` (case-insensitive).
- Changes: `parseConfig(raw)` ignores removed user-source keys and returns `null` whenever `autoDiscover` is false.
- Removes: M3U/XMLTV parsing and user-owned Xtream source modules.

- [ ] **Step 1: Write failing auto-only tests**

Add `auto-only config: legacy user-source keys are inert`:
- Build an encoded config manually with `autoDiscover:true` plus local `m3uUrl`, `xmltvUrl`, `xtreamUrl`, `xtreamUser`, and `xtreamPass` values.
- Assert the parsed config has none of those five properties.
- Assert manually encoded configs with `autoDiscover:false` are null even when all legacy source keys are populated.
- Assert supported auto settings still round-trip through `encodeConfig` / `parseConfig`.

Add `auto-only streams: legacy user URLs are never requested`:
- Point every legacy user URL at an instrumented local HTTP server and invoke the configured stream path with auto discovery enabled.
- Assert zero requests to the M3U, XMLTV, and user-Xtream endpoints and assert every playable URL comes from the auto-discovered fixture.

Replace M3U/XMLTV parser and BYO end-to-end fixtures with auto-only contract coverage rather than dropping their shared manifest/catalog/stream assertions.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: the new auto-only assertions fail because legacy keys remain active and user candidates can be loaded.

- [ ] **Step 3: Remove user candidate loading and configuration**

In `src/session-streams.js`, remove user-source imports, candidate loaders, `applyUserHealth`, user-specific account/EPG branches, and the three-source `Promise.all`. Keep the existing auto candidate, filtering, health, EPG, ranking, and formatting behavior.

Delete `src/sources/m3u.js` and `src/sources/xtream.js`. Remove the five legacy keys from `src/config.js` and `src/configure.js`; require `autoDiscover:true` after parsing. Ignore unknown keys in old encoded URLs as the existing allow-list already permits.

In `src/playback-health.js` and `src/format.js`, remove user-Xtream-specific source handling while retaining case-insensitive auto HLS playback/probe rewriting. Do not alter `src/portals.js`.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: all tests pass, including auto-only config/network assertions and existing auto discovery, health, and presentation tests. User-health unit tests may remain until Task 2, but no production stream path calls them.

### Task 2: Remove user-health scheduler remnants

**Files:**
- Modify: `src/rolling-validation.js`
- Modify: `src/probe-scheduler.js`
- Modify: `src/redact.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Removes: `applyUserHealth(candidates, cfg)` and `validateUserCandidates(candidates)`.
- Preserves: `startRollingValidation()` and the re-exported `isDueForValidation()`.
- Preserves: `canonicalAccountKey(feed)` and `scheduleProbe(key, fn)` for auto portal accounts; one account at a time and at most two accounts globally.

- [ ] **Step 1: Write failing removal and auto-scheduler tests**

Add `auto-only rolling validation: user-health exports are gone`:
- Import `src/rolling-validation.js` and assert `applyUserHealth` and `validateUserCandidates` are absent while `startRollingValidation` remains a function.

Update former user-health saturation/pending/cross-path tests to exercise `scheduleProbe` directly or auto rolling/recheck candidates. Retain assertions for a saturated third account eventually running, per-account serialization, pending work draining, rejection recovery, and global maximum two accounts.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: the removal test fails because the two user-health exports still exist.

- [ ] **Step 3: Delete user-health and M3U identity code**

Remove the user-health map, pruning, user-group probing, and both exported user-health functions from `src/rolling-validation.js`. Keep `groupByAccount`, rolling eligibility, URL-based result application, and queued rolling passes unchanged.

Remove M3U/user-Xtream identity branches and stale comments from `src/probe-scheduler.js`; retain normalized auto portal identity and safe fallback for cached auto hits. Update `src/redact.js` comments without weakening config/query redaction.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: all tests pass with no user-health imports or skipped auto scheduler regressions.

### Task 3: F1 Channels catalog, static meta, streams, and docs

**Files:**
- Create: `src/all-channels.js`
- Modify: `src/server.js`
- Modify: `README.md`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `ALL_CHANNELS_ID = 'f1esall-channels'`.
- Produces: `allChannelsMeta(type = 'movie', logo = '')` returning the single static Stremio meta.
- Consumes: auto-only `findSessionStreams(cfg, session, {fast:true, allSources:true})` from Tasks 1–2.

- [ ] **Step 1: Write failing catalog/meta/stream contract tests**

Add manifest tests asserting four catalogs total, `f1-channels` for movie and TV, and no `f1-live` declaration.

For both movie and TV, assert `catalog/<type>/f1-channels.json` contains exactly one meta named `F1 - All Channels` with ID `f1esall-channels`. TV has live-channel behavior without scheduled-videos metadata; both share artwork and ID. Assert direct meta responses match and legacy `f1-live` catalogs return `metas:[]`.

Add `all channels: exact auto URL union without a session`:
- Use a fixture containing recent-verified, stale, unknown, dead, and more auto feeds than Plain GP's cap.
- Assert All Channels playable URLs equal GP All Sources URLs and include every Plain GP URL.
- Assert stale/unknown backups and cap-overflow feeds remain, dead feeds are absent, rows are numbered sequentially, and health markers/HLS URLs are preserved.
- Run with ESPN session lookup unavailable/empty and prove catalog, meta, and stream responses still succeed.
- Assert the empty-harvest response is exactly Stream Stats + Playback Tip.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: `f1-channels` is absent and the static ID returns no current catalog/meta/stream contract.

- [ ] **Step 3: Implement the static All Channels module and routes**

In `src/all-channels.js`, export the exact ID and `allChannelsMeta(type, logo)`. Use the existing F1 artwork conventions and Sport/Motorsport genres; describe all non-dead auto-discovered channels, including backups and unverified feeds. TV uses live-channel behavior without scheduled-videos metadata.

In `src/server.js`:
- Replace both `f1-live` manifest declarations with `f1-channels` / `F1 Channels`.
- Handle `f1-channels` before `sessionsInWindow`, returning one static meta. Return an empty meta list for legacy `f1-live` and do not let it fall through to GP grouping.
- Handle the static meta ID before session/GP lookup.
- For its stream ID, force `allSources:true` and use a synthetic currently-live session for labels, bypassing ESPN lookup. Call the existing auto-only pipeline with `fast:true`.
- Keep existing session/GP meta and stream IDs, stats, analytics, error handling, and non-playable rows unchanged.

Update `README.md` routes and current behavior for F1 Channels, the exact auto URL union, removal of F1 Live & Upcoming, and the auto-only source model. Leave historical specs unchanged.

- [ ] **Step 4: Run the full suite and local endpoint verification**

Run: `npm test`
Expected: all tests pass with no skipped tests.

Restart the local server on port 7000 and verify movie and TV `f1-channels` catalog/meta/stream responses, legacy `f1-live` empty catalogs, exact playable URL-set equality with GP All Sources, Plain GP subset inclusion, and empty-state behavior. Use a 72-hour configured F1 Sessions window only for comparison with the completed GP; All Channels itself must not require that window.

Run `git diff --check` and confirm generated/sensitive files remain ignored. Leave the branch uncommitted and undeployed for user testing.
