# Probe-Observed Media Metadata Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Capture actual media resolution/language during detailed probes and sort streams by detailed health, lightweight health, resolution, then English preference.

**Architecture:** A dependency-free metadata module parses HLS attributes and bounded MPEG-TS/H.264 evidence. Probe results merge that evidence into harvest state, while a pure ranking module centralizes ordering and existing format helpers display it.

**Tech Stack:** Node.js 18+, ES modules, Node standard-library tests, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-10-probe-media-metadata-design.md`

## Global Constraints

- H.264 SPS and TS PMT evidence first, HLS metadata second, channel labels last.
- No H.265 SPS parser, FFmpeg, speech recognition, new dependencies, or extra playback request.
- Failed/lightweight results never erase older media evidence.
- Do not alter catalog IDs, source selection, 25/30-minute timing, or two-account probing limits.
- Execute inline without subagents. Do not commit, push, or deploy without explicit approval.

## Review Focus

- Quoted HLS attributes and region-tagged languages must not be misparsed; pinned in Task 1.
- Emulation-prevention bytes and 1088-coded-height cropping must produce 1920×1080, not 1920×1088; pinned in Task 1.
- Truncated/malformed media must return no evidence without throwing; pinned in Task 1.
- A later dead or unknown result must preserve older resolution/language evidence; pinned in Task 2.
- Resolution must outrank language preference, so a higher-resolution non-English feed precedes a lower-resolution English feed; pinned in Task 3.

---

### Task 1: HLS and MPEG-TS metadata parsers

**Files:**
- Create: `src/media-metadata.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `parseHlsMetadata(text) -> {width, height, languages, defaultLanguage, resolutionSource, languageSource}`.
- Produces: `parseTsMetadata(buffer) -> the same shape, with sources `ts-h264`/`ts-pmt` or null`.
- Produces: `normalizeLanguageCode(value) -> three-letter code or null`, `languageDisplayName(code) -> string or null`.

- [x] **Step 1: Write failing parser tests**

Add `media metadata: HLS selects the largest resolution and default audio language` using two variants (1280×720 and 3840×2160) and audio groups `en-US` DEFAULT=YES and `ara`. Assert 3840×2160, languages `['eng', 'ara']`, default `eng`, and `pt-BR` normalization to `por`.

Add `media metadata: TS PMT and H264 SPS expose actual resolution and audio` with a synthetic PAT, PMT, and video PES fixture:
- PMT identifies H.264 video PID `0x101` and AAC PID `0x102` with descriptor `0A 04 65 6E 67 00` (`eng`).
- SPS uses a baseline profile and includes emulation-prevention bytes.
- Width is 1920, coded height is 1088, and bottom cropping is 4, so expected height is 1080.

Add malformed/truncated cases asserting empty/null fields and no exception.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd test`
Expected: `src/media-metadata.js` does not exist.

- [x] **Step 3: Implement the bounded parsers**

Implement quoted HLS attribute parsing, maximum-resolution selection, audio default/language normalization, and the language-name mapping.

Implement aligned TS PAT/PMT parsing, bounded single-section validation, video PES collection, H.264 NAL extraction, EBSP-to-RBSP conversion, and an Exp-Golomb reader with signed deltas and scaling-list skipping. Return no evidence for unsupported H.265 or malformed input.

- [x] **Step 4: Run parser and regression tests**

Run: `npm.cmd test`
Expected: all parser and existing tests pass.

---

### Task 2: Probe capture and harvest persistence

**Files:**
- Modify: `src/playback-health.js`
- Modify: `src/harvester.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: Task 1 parsers.
- Produces: optional `result.media` on detailed results.
- Preserves: every existing state, status, detail, TTL, and retry result.

- [x] **Step 1: Write failing capture and merge tests**

Add `playback health: detailed HLS probes capture TS resolution and language` with a master playlist, media playlist, and Task 1 TS segment. Assert alive plus 1920×1080 and `eng`.

Add `harvest merge: media evidence survives unprobed hits and later failed results`:
- Seed a hit with previous observed 1920×1080/`eng` evidence.
- Assert a subsequent dead/unknown `applyDetailedResult` does not erase it.
- Assert `probePortal`'s unprobed branch retains all media fields and previous `lang`.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd test`
Expected: detailed results have no `media` and unprobed hits lose media fields.

- [x] **Step 3: Integrate metadata into probes and state**

Parse master/media HLS metadata before choosing a variant, then parse the final segment. TS evidence wins over HLS evidence per field. Increase the HLS segment read to 64 KiB. Also parse direct detailed TS responses.

Extend `applyDetailedResult` to merge only present media fields and set `mediaInfoAt`; set `lang` to `en` when an English track exists and `other` when all tracks are non-English. Extend harvest's previous-health/unprobed maps to preserve those fields.

- [x] **Step 4: Run probe and harvest regression tests**

Run: `npm.cmd test`
Expected: new tests and every existing detailed-probe, busy, retry, and merge test pass.

---

### Task 3: Ranking and presentation

**Files:**
- Create: `src/stream-ranking.js`
- Modify: `src/session-streams.js`
- Modify: `src/format.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `createStreamRank(cfg) -> comparator` using observed health, pixels, and language.
- Produces: `resolutionLabel(feed) -> '1920×1080' or existing quality fallback`.
- Consumes: `isRecentlyVerified`, `isRecentlyRechecked`, and observed hit fields.

- [x] **Step 1: Write failing ranking and formatting tests**

Add `stream ranking: detailed then lightweight then resolution then English`:
- Recent detailed outranks recent lightweight.
- Lightweight outranks unverified.
- At equal health, 1920×1080 outranks 1280×720.
- At equal health/resolution and `englishOnly:true`, an observed English track outranks non-English; with `englishOnly:false`, language does not override the remaining tie-breakers.
- A higher-resolution non-English feed still outranks a lower-resolution English feed.

Add formatting assertions that exact `1920×1080` and English are displayed, while a feed without observed evidence retains its existing labels.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd test`
Expected: the new comparator/label is absent and ordering is unchanged.

- [x] **Step 3: Implement ranking and display**

Implement health rank 2/1/0, observed-pixel ranking with quality-tag fallback, observed-English preference only for `strictEnglish`/`englishOnly`, then EPG score, priority, and name. Use it in both `chosen.sort` and `picked.sort`.

Update `buildStream` to show exact observed `WIDTH×HEIGHT` and observed audio language, falling back to existing quality/language helpers.

- [x] **Step 4: Run ranking and complete regression tests**

Run: `npm.cmd test`
Expected: all new and existing stream-selection, diversity, marker, and catalog tests pass.

---

### Task 4: Documentation and final runtime verification

**Files:**
- Modify: `README.md`
- Test: `test/run-tests.mjs` only if a final regression requires it

- [x] **Step 1: Document evidence and ordering**

Update README's stream-list description to explain probe-observed H.264 resolution and audio language, HLS/name-tag fallbacks, and detailed > lightweight > resolution > English ordering.

- [x] **Step 2: Run complete verification**

Run: `npm.cmd test`, `node --check` on every changed JS file, and `git diff --check`.
Expected: all tests pass and all checks exit 0.

- [x] **Step 3: Verify local runtime behavior without deploying**

Use a controlled local HLS fixture with two same-channel feeds that differ in observed resolution/language. Confirm returned descriptions show exact observed values and ordering, then restart the normal local server. Do not commit, push, or deploy.
