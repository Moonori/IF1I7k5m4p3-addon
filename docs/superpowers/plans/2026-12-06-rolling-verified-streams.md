# Rolling Validation and Verified Only Streams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Continuously validate feeds in rolling batches so the plain GP entry shows only recently verified streams while All Sources retains its superset with health indicators.

**Architecture:** Add a playback-health probe for TS and HLS, then run a rolling validator after each 5-minute harvest. Persist auto-feed health in the existing harvest state and keep a small in-memory health cache for user M3U/Xtream feeds. Filter the plain list to recent detailed passes and add health markers to All Sources.

**Tech Stack:** Node.js 18+, ES modules, existing Node stdlib test runner (`node test/run-tests.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-rolling-verified-streams-design.md`

## Global Constraints

- Harvest stays every 5 minutes; validation resumes in bounded rolling batches and never blocks client requests.
- Every media-probe path shares one canonical account scheduler: one feed per
  account at a time and at most two accounts globally.
- `alive` expires after 30 minutes using `probedAt`; `dead` retries after 15
  minutes, `busy` after 5 minutes, and `unknown` after about 60 seconds. Retry
  backoff uses the latest detailed/non-detailed timestamp.
- `401`/`429` means `busy`, not dead. HLS requires playlist + real MPEG-TS
  segment; TS requires MPEG-TS sync bytes. Detailed probes use the exact playback URL.
- Plain `Name GP` shows only recent detailed passes; if none qualify, it returns
  only Stream Stats and Playback Tip, with a "No verified streams" status message.
- All Sources keeps its existing non-dead superset and shows `(✅ N mins ago)`,
  `(✔️ N mins ago)` for a lightweight pass, `(busy)`, or `(unverified)`.
- `F1_PROBE=0` disables every background media-probe path.
- No proxying, no day-long health guarantees, no new dependencies.

## Review Focus

- HLS playlist 200 with segment 401 must not count as alive.
- A feed verified more than 30 minutes ago must not appear in the plain Verified Only list.
- Two feeds on the same single-slot account must never be probed concurrently.
- A plain list with no recent verified feeds must contain only Stream Stats and Playback Tip, while All Sources still offers backups.
- Existing harvest `alive` values must not make an unprobed HLS feed look verified.

---

### Task 1: Playback-health probe and rolling auto-feed validation

**Files:**
- Create: `src/playback-health.js`
- Create: `src/rolling-validation.js`
- Modify: `src/harvester.js` — call the rolling validator after saving a successful scan.
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `probePlayback(url: string): Promise<{state: 'alive'|'dead'|'busy'|'unknown', status: number|null, detail: string}>`.
- Produces: `isRecentlyVerified(feed: {alive?: boolean|null, probedAt?: number|null}, now?: number): boolean` — true only for `alive === true` and `probedAt` within 30 minutes.
- Produces: `startRollingValidation(): Promise<void>` — processes the next rolling batch and updates/persists auto hits as `alive`, `probedAt`, and `detail`.

- [ ] **Step 1: Write failing playback-health tests**

Add tests for:
- HLS playlist + segment success returns `{state:'alive', detail:'hls-segment-ok'}`.
- Playlist 200 + segment 401 returns `{state:'busy', detail:'http-401'}`.
- TS success returns `{state:'alive', detail:'ts-ok'}`.
- `isRecentlyVerified` is false for `alive:true` with `probedAt` 31 minutes old, false for `alive:null`, and true for a 5-minute-old pass.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: `probePlayback is not a function` / `isRecentlyVerified is not a function`.

- [ ] **Step 3: Implement `src/playback-health.js`**

`probePlayback` selects HLS for `.m3u8` URLs and TS otherwise. HLS fetches the playlist, resolves a segment, and verifies MPEG-TS bytes. Map 401/429 to `busy`, other HTTP errors to `dead`, and timeouts/inconclusive responses to `unknown`. Include `detail` values `ts-ok`, `hls-segment-ok`, `http-401`, `http-404`, `timeout`, `bad-playlist`.

- [ ] **Step 4: Run playback-health tests to verify they pass**

Run: `node test/run-tests.mjs`
Expected: playback-health tests pass and the rest of the suite stays green.

- [ ] **Step 5: Write failing rolling-validator tests**

Cover:
- Unknown/oldest feeds are validated first.
- Per-account batch size is `max(2, ceil(accountHits/5))`, so a full pass finishes within five harvest cycles.
- Results set `alive`, `probedAt`, and `detail`; 401 becomes `busy` with a 5-minute retry, and a dead result is not treated as verified.
- Two feeds on the same account are never probed concurrently.
- A second `startRollingValidation()` while one is running does not start duplicate work.

- [ ] **Step 6: Run rolling-validator tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: `startRollingValidation is not a function` or the expected state transitions are missing.

- [ ] **Step 7: Implement `src/rolling-validation.js` and the harvester hook**

Use `probePlayback` and `isRecentlyVerified`. Group by `portal.url|portal.username`; process each account sequentially, at most two accounts in parallel. Save state after each account. Call `startRollingValidation()` fire-and-forget after a successful harvest, with an error log and a running guard.

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: all tests pass, including the rolling-validator cases.

### Task 2: User M3U/Xtream health cache

**Files:**
- Modify: `src/rolling-validation.js` — add user-source health functions.
- Modify: `src/session-streams.js` — apply user health before the plain Verified Only filter.
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: `probePlayback` and `isRecentlyVerified` from Task 1.
- Produces: `applyUserHealth(candidates: object[]): object[]` — merges cached `alive`, `probedAt`, and `detail` into user-source candidates and schedules stale candidates for background validation without awaiting it.
- Produces: `validateUserCandidates(candidates: object[]): Promise<void>` — validates M3U/Xtream candidates sequentially per source account and caches results by URL.

- [ ] **Step 1: Write failing user-health tests**

Cover:
- A user candidate with no cached health is not recently verified.
- `applyUserHealth` schedules stale candidates without waiting for the network.
- A later candidate inherits a recent `alive` pass from the cache.
- User M3U/Xtream candidates are not confused with auto harvest hits.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: `applyUserHealth is not a function` or the expected cache behavior is missing.

- [ ] **Step 3: Implement the user-health cache**

Keep a `Map` keyed by URL with `{alive, probedAt, detail}`. `applyUserHealth` merges cached values and calls `validateUserCandidates` fire-and-forget for stale candidates. Reuse `probePlayback`; do not await it from a client request.

- [ ] **Step 4: Apply user health in `findRealSessionStreams`**

After loading M3U/Xtream candidates and before filtering, call `applyUserHealth` only when `allSources === false`. Auto candidates continue to use harvest health.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: all tests pass.

### Task 3: Verified Only filtering, health markers, and documentation

**Files:**
- Modify: `src/session-streams.js` — plain filter and empty-state note.
- Modify: `src/format.js` — health marker in `buildStream`.
- Modify: `README.md` — document rolling validation and Verified Only.
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: `isRecentlyVerified` from Task 1 and user health from Task 2.
- Produces: plain mode filters to `isRecentlyVerified(c)`; All Sources behavior is unchanged except descriptions.

- [ ] **Step 1: Write failing presentation tests**

Cover:
- Plain mode includes only recent `alive:true` feeds and excludes a pass older than 30 minutes.
- Plain mode with no recent passes returns only Stream Stats and Playback Tip;
  the status description contains `No verified streams`.
- All Sources keeps an unverified backup and marks it `(unverified)`, while a
  recent detailed pass gets `(✅ N mins ago)` and a recent lightweight pass gets
  `(✔️ N mins ago)` without affecting plain eligibility.
- Both non-playable rows remain unnumbered and without playable URLs.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node test/run-tests.mjs`
Expected: plain mode still includes stale feeds and the health markers are missing.

- [ ] **Step 3: Implement the plain filter and empty-state note**

After user health is applied, plain mode filters to `isRecentlyVerified(c)`. Keep the existing diverse picker and ordering for the remaining feeds. When no real streams remain, append ` · No verified streams` to the status description.

- [ ] **Step 4: Implement health markers in `buildStream`**

For a recent detailed pass, append `(✅ N mins ago)` using `probedAt`. Otherwise,
a successful lightweight pass within 15 minutes appends `(✔️ N mins ago)` using
`recheckedAt`. Use `(busy)` and `(unverified)` for the remaining states, with
singular `1 min ago`. Preserve `name`, `description`, `url`, and `behaviorHints.notWebReady`.

- [ ] **Step 5: Update README**

Document the rolling 5-minute validation cycle, the 30-minute Verified Only window, the empty-state behavior, and the fact that All Sources still includes unverified backups.

- [ ] **Step 6: Run the full suite and local endpoint verification**

Run: `npm test`
Expected: all tests pass.

Run an isolated local runtime smoke check without restarting any existing user server:
- Plain GP shows only recent verified feeds or `No verified streams`.
- All Sources shows health markers and retains backups.
- Catalog, old IDs, HLS URLs, and sequential numbering are unchanged.

### Completion

Do not commit, push, or deploy. Leave the `rolling-verified-streams` branch running locally for user testing.
