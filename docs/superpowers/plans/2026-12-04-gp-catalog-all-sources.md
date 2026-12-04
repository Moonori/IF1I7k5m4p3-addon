# Grand Prix Catalog and All Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace per-session F1 Sessions catalog items with two Grand Prix items — a curated list and an All Sources list — while leaving F1 Live & Upcoming unchanged.

**Architecture:** A new pure `src/grand-prix.js` groups existing ESPN session objects by event and builds GP metadata. The server's catalog, meta, and stream handlers resolve GP IDs alongside old session IDs. `src/session-streams.js` gains an `allSources` mode that keeps every non-dead auto-discovered feed, including backups and unverified feeds, with no `maxStreams` cap.

**Tech Stack:** Node 18+, ESM, Hono, the project's custom `node:test`-style harness, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-gp-catalog-all-sources-design.md`

## Global Constraints

- Do not push or deploy until the user approves after local testing. Local commits are allowed as review checkpoints.
- Every catalog and meta ID starts with `f1es`.
- **F1 Live & Upcoming** (`f1-live`) stays session-based and unchanged.
- All Sources uses auto-discovered feeds only; M3U/Xtream feeds stay in the plain item.
- All Sources keeps `alive === true` and unverified (`null`/`undefined`) feeds, and removes `alive === false` unconditionally.
- All Sources keeps same-channel backups and ignores `maxStreams`.
- Fast client requests must never probe auto-discovered feeds.
- The status row stays first and reports an accurate `Showing N`.
- Old session IDs and `:epg:` video IDs keep working.
- Catalog TV metas keep today's no-videos shape; only the full meta response carries a scheduled video.
- Reuse the existing session meta builder. Move `sessionMeta` to `src/meta.js` and import it from `server.js` and `grand-prix.js`; do not duplicate its logic.
- No new production dependencies.
- Run the full suite with `cmd /c "npm.cmd test"` after every task.

## Review Focus

- **Cached old session links:** a client holding `f1es401839147` must still get streams after the catalog changes.
- **TV video IDs:** `<gpId>:epg:<iso>` must resolve to the correct GP and variant, not a synthetic empty session.
- **Search by session word:** `search=qualifying` should still find the Grand Prix pair because the catalog now shows GP names only.
- **Dead-only harvest:** All Sources must return only the status row, never fall back to dead feeds the way the plain list may.
- **M3U-only install:** the plain GP item keeps user feeds; the All Sources item is status-only.
- **Mixed weekend windows:** a GP whose earlier sessions fall outside the catalog window still groups and resolves by event ID.

---

### Task 1: Grand Prix grouping, IDs, and metadata

**Files:**
- Create: `src/grand-prix.js`
- Create: `src/meta.js` (move `sessionMeta` out of `server.js` unchanged)
- Modify: `src/server.js` (import `sessionMeta` from `./meta.js`)
- Test: `test/run-tests.mjs` (add unit tests near the ESPN parse test)

**Interfaces:**
- Consumes: session objects from `src/espn.js` with `eventId`, `shortName`, `raceName`, `circuit`, `country`, `label`, `type`, `start`, `end`.
- Produces:
  - `groupSessionsByGrandPrix(sessions, now = Date.now()) -> Group[]`
  - `grandPrixId(group, allSources = false) -> string`
  - `parseGrandPrixId(id) -> { eventId: string, allSources: boolean } | null`
  - `grandPrixMeta(group, type = 'movie', allSources = false, logo = '', now = Date.now(), full = false) -> object`
  - `Group` shape: `{ eventId, shortName, raceName, circuit, country, sessions, primary }`
- `src/meta.js` exports `sessionMeta(s, type = 'tv', full = false, logo = '')` with the same output as today. `grandPrixMeta` calls it and overrides the GP identity instead of reimplementing the meta fields.

- [ ] **Step 1: Write the failing grouping test**

Add to `test/run-tests.mjs`:

```js
await test('grand prix: sessions group by event with a live/next/last primary', async () => {
  const gp = await import('../src/grand-prix.js');
  const now = Date.parse('2026-12-04T12:00:00Z');
  const mk = (eventId, id, label, type, start, end) => ({
    eventId, id, label, type,
    shortName: 'Abu Dhabi GP', raceName: 'Abu Dhabi Grand Prix',
    circuit: 'Yas Marina Circuit', country: 'United Arab Emirates',
    start: new Date(start), end: new Date(end),
  });
  const sessions = [
    mk('600057451', 'f1es401839143', 'Practice 1', 'FP1', '2026-12-04T09:30Z', '2026-12-04T10:30Z'),
    mk('600057451', 'f1es401839144', 'Practice 2', 'FP2', '2026-12-04T13:00Z', '2026-12-04T14:00Z'),
    mk('600057451', 'f1es401839147', 'Race', 'Race', '2026-12-06T13:00Z', '2026-12-06T15:30Z'),
    mk('600057450', 'f1es401839141', 'Qualifying', 'Qual', '2026-12-05T18:00Z', '2026-12-05T19:00Z'),
  ];
  const groups = gp.groupSessionsByGrandPrix(sessions, now);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].eventId, '600057451');
  assert.equal(groups[0].primary.label, 'Practice 2', 'next session must represent the GP');
  assert.equal(groups[1].primary.label, 'Qualifying');
  const abu = (at) => gp.groupSessionsByGrandPrix(sessions, at)
    .find((g) => g.eventId === '600057451');
  assert.equal(abu(Date.parse('2026-12-06T14:00:00Z')).primary.label, 'Race',
    'a live session must win over upcoming sessions');
  assert.equal(abu(Date.parse('2026-12-09T00:00:00Z')).primary.label, 'Race',
    'the most recent session must represent a finished GP');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL  grand prix: sessions group by event...` with `Cannot find module .../src/grand-prix.js`.

- [ ] **Step 3: Implement grouping in `src/grand-prix.js`**

Export `groupSessionsByGrandPrix`. Group by `eventId` (fall back to `${shortName}|${round}` when missing). Pick `primary` as the live session with the latest start, else the earliest upcoming session, else the session with the latest end. Sort groups by `primary.start`.

- [ ] **Step 4: Run the grouping test to verify it passes**

Run: `cmd /c "npm.cmd test"`
Expected: the grouping test is `ok`; no new failures.

- [ ] **Step 5: Write the failing ID and meta test**

```js
await test('grand prix: IDs and metas distinguish plain from all sources', async () => {
  const gp = await import('../src/grand-prix.js');
  const now = Date.parse('2026-12-04T12:00:00Z');
  const session = {
    eventId: '600057451', id: 'f1es401839147', label: 'Race', type: 'Race',
    shortName: 'Abu Dhabi GP', raceName: 'Abu Dhabi Grand Prix',
    circuit: 'Yas Marina Circuit', country: 'United Arab Emirates',
    start: new Date('2026-12-06T13:00Z'), end: new Date('2026-12-06T15:30Z'),
  };
  const group = gp.groupSessionsByGrandPrix([session], now)[0];
  assert.equal(gp.grandPrixId(group), 'f1es600057451');
  assert.equal(gp.grandPrixId(group, true), 'f1es600057451-all');
  assert.deepEqual(gp.parseGrandPrixId('f1es600057451-all'), { eventId: '600057451', allSources: true });
  assert.deepEqual(gp.parseGrandPrixId('f1es600057451'), { eventId: '600057451', allSources: false });
  assert.equal(gp.parseGrandPrixId('not-a-gp'), null);

  const plain = gp.grandPrixMeta(group, 'movie', false, 'logo.png', now);
  const all = gp.grandPrixMeta(group, 'movie', true, 'logo.png', now);
  assert.equal(plain.id, 'f1es600057451');
  assert.equal(plain.name, 'Abu Dhabi GP');
  assert.equal(all.id, 'f1es600057451-all');
  assert.equal(all.name, 'Abu Dhabi GP - All Sources');
  assert.equal(plain.videos, undefined);
  const tv = gp.grandPrixMeta(group, 'tv', false, 'logo.png', now);
  assert.equal(tv.videos, undefined, 'catalog TV metas keep today\'s no-videos shape');
  const tvFull = gp.grandPrixMeta(group, 'tv', false, 'logo.png', now, true);
  assert.ok(tvFull.videos[0].id.startsWith('f1es600057451:epg:'));
  assert.equal(tvFull.behaviorHints.hasScheduledVideos, true);
});
```

- [ ] **Step 6: Run the test to verify it fails**

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL  grand prix: IDs and metas...` with `gp.grandPrixId is not a function`.

- [ ] **Step 7: Implement IDs and metadata**

Move `sessionMeta` into `src/meta.js` unchanged, except its default `logo` becomes `''` because every caller already passes a logo. Import it from `server.js`. Add `grandPrixId`, `parseGrandPrixId`, and `grandPrixMeta`. `parseGrandPrixId` matches `/^f1es(\d+)(-all)?$/`. Meta rules:

- Build the base with `sessionMeta(group.primary, type, full, logo)`.
- Override `id` with `grandPrixId(group, allSources)`.
- Plain name: `group.shortName`; all-sources name: `${group.shortName} - All Sources`.
- Override the description with the GP name, race name, circuit, country, and primary start/end.
- When `full` and `type === 'tv'`, override the single video's id with `${meta.id}:epg:${primary.start.toISOString()}`, its title with the meta name, and its overview with the GP context.
- All-sources description ends with `All auto-discovered sources, including backups and unverified feeds.`

- [ ] **Step 8: Run the full suite**

Run: `cmd /c "npm.cmd test"`
Expected: all tests pass, including both new GP tests.

---

### Task 2: GP catalog, meta, and plain stream routing

**Files:**
- Modify: `src/server.js:390-414` (`catalogHandler`), `:416-421` (`metaHandler`), `:423-461` (`streamHandler`), `:463-468` (`findSession` neighborhood)
- Test: `test/run-tests.mjs` (update the M3U end-to-end test and add search/back-compat assertions)

**Interfaces:**
- Consumes: Task 1's `groupSessionsByGrandPrix`, `grandPrixId`, `parseGrandPrixId`, `grandPrixMeta`.
- Produces:
  - `catalog/movie/f1` and `catalog/tv/f1` return two GP metas per group.
  - `meta` resolves GP IDs.
  - `stream` resolves GP IDs and `:epg:` video IDs.
  - Old session IDs keep working.

- [ ] **Step 1: Write the failing catalog test**

In the M3U end-to-end test, replace the `raceMeta` lookup with `gp`, and replace every later `raceMeta.id` with `gp.id`. Keep the existing meta and stream assertions in place:

```js
const cat = await (await fetch(`${base}/catalog/movie/f1.json`)).json();
const gp = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
const gpAll = cat.metas.find((m) => m.name === 'Abu Dhabi GP - All Sources');
assert.ok(gp, `expected Abu Dhabi GP, got: ${cat.metas.map((m) => m.name).join(' | ')}`);
assert.ok(gpAll, 'expected Abu Dhabi GP - All Sources');
assert.equal(cat.metas.filter((m) => m.name.startsWith('Abu Dhabi GP')).length, 2,
  'one plain and one all-sources item per GP');
assert.ok(!cat.metas.some((m) => m.name.includes('— Practice') || m.name.includes('— Qualifying') || m.name.includes('— Race')),
  'F1 Sessions must no longer emit per-session items');
assert.equal(gp.id, 'f1es600057451');
assert.equal(gpAll.id, 'f1es600057451-all');
```

Also assert the live catalog is untouched:

```js
const liveCat = await (await fetch(`${base}/catalog/movie/f1-live.json`)).json();
assert.ok(liveCat.metas.every((m) => !m.name.endsWith('All Sources')));
assert.ok(liveCat.metas.every((m) => m.name.includes(' — ')));
```

Keep the existing `tvCat` assertion and add:

```js
assert.equal(tvRace.videos, undefined, 'catalog TV metas keep today\'s no-videos shape');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL  end-to-end: manifest → catalog → meta → stream (M3U)` with `expected Abu Dhabi GP`.

- [ ] **Step 3: Implement GP catalog grouping**

In `catalogHandler`, branch on `pathParam(c, 'cat')`. For `f1`, group `list` with `groupSessionsByGrandPrix(list, now)` and emit `[grandPrixMeta(g, type, false, logo, now), grandPrixMeta(g, type, true, logo, now)]` per group. Keep the `f1-live` path exactly as it is. Search filtering is added in Step 6.

- [ ] **Step 4: Run the catalog test to verify it passes**

Run: `cmd /c "npm.cmd test"`
Expected: the new catalog assertions pass. The same end-to-end test still fails at the meta assertion because GP meta/stream routing is not implemented yet.

- [ ] **Step 5: Write the failing search test**

Insert these assertions immediately after the catalog assertions, before the meta request:

```js
const srch = await (await fetch(`${base}/catalog/movie/f1.json?search=abu%20dhabi`)).json();
assert.deepEqual(srch.metas.map((m) => m.name).sort(),
  ['Abu Dhabi GP', 'Abu Dhabi GP - All Sources']);
const qual = await (await fetch(`${base}/catalog/movie/f1.json?search=qualifying`)).json();
const qualNames = qual.metas.map((m) => m.name);
assert.ok(qualNames.includes('Abu Dhabi GP'), 'session-word search must find the plain GP');
assert.ok(qualNames.includes('Abu Dhabi GP - All Sources'), 'session-word search must find the all-sources GP');
```

Remove the old `search=abu dhabi` assertion at the end of the test so the new assertions are the only search coverage.

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL` on the search assertion because the GP search haystack does not include session labels yet.

- [ ] **Step 6: Implement the search haystack**

Filter groups with a lowercase haystack of `shortName`, `raceName`, `circuit`, `country`, and every session label. Both GP variants share the same haystack. Run the suite again: catalog and search assertions pass; the test now fails at the meta assertion.

- [ ] **Step 7: Write the failing meta and stream routing test**

Continue in the M3U end-to-end test:

```js
const meta = await (await fetch(`${base}/meta/movie/${gp.id}.json`)).json();
assert.equal(meta.meta.id, gp.id);
assert.equal(meta.meta.name, 'Abu Dhabi GP');
const tvMeta = await (await fetch(`${base}/meta/tv/${gp.id}.json`)).json();
assert.ok(tvMeta.meta.videos[0].id.startsWith(`${gp.id}:epg:`));
const allMeta = await (await fetch(`${base}/meta/movie/${gpAll.id}.json`)).json();
assert.equal(allMeta.meta.name, 'Abu Dhabi GP - All Sources');

const str = await (await fetch(`${base}/stream/movie/${gp.id}.json`)).json();
assert.ok(str.streams.length >= 2, 'plain GP item keeps the M3U feed');
const viaVideo = await (await fetch(`${base}/stream/tv/${tvMeta.meta.videos[0].id}.json`)).json();
assert.equal(viaVideo.streams.length, str.streams.length, 'TV video id must resolve the same GP');
```

Add back-compat coverage using `/debug`:

```js
const debug = await (await fetch(`${base}/debug`)).json();
const raceSession = debug.sessions.find((s) => s.name.includes('Abu Dhabi') && s.name.includes('Race'));
assert.ok(raceSession, 'debug should still list sessions');
const old = await (await fetch(`${base}/stream/movie/${raceSession.id}.json`)).json();
assert.ok(old.streams.length >= 2, 'old session IDs must still serve streams');
```

- [ ] **Step 8: Run the test to verify it fails**

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL` on `meta.meta.id` or `old.streams.length`, because GP IDs currently 404 and `:epg:` IDs fall back to a synthetic session.

- [ ] **Step 9: Implement meta and stream routing**

Add `findGrandPrix(eventId)` next to `findSession`: fetch `sessionsInWindow(now - 7d, now + 21d)`, group, and find by event ID.

In `metaHandler`, try `findSession(id)` first, then `parseGrandPrixId(id)` + `findGrandPrix`, then return `grandPrixMeta(group, type, parsed.allSources, logoUrl(...), Date.now(), true)` so the full response carries the scheduled video.

In `streamHandler`, strip a trailing `:epg:...` from the ID. Try `findSession` first. If missing, parse a GP ID, find the group, and use `group.primary`. Keep the existing synthetic-session fallback. Pass `{ fast: true, allSources: parsed.allSources }` into `findSessionStreams`; Task 3 implements the mode.

- [ ] **Step 10: Run the full suite**

Run: `cmd /c "npm.cmd test"`
Expected: all tests pass.

---

### Task 3: All Sources stream mode

**Files:**
- Modify: `src/session-streams.js:44-201`
- Test: `test/run-tests.mjs` (new unit tests and diversity/M3U end-to-end assertions)

**Interfaces:**
- Consumes: `findSessionStreams(cfg, session, { fast, allSources })`.
- Produces: `allSources: true` returns every non-dead auto-discovered F1 candidate, including backups and unverified feeds, with no `maxStreams` cap and no M3U/Xtream feeds.

- [ ] **Step 1: Write the failing all-sources unit test**

Add a test that seeds a v2 harvest file and spawns a child (the harvester reads `F1_HARVEST_FILE` at module load):

```js
await test('all sources: keeps unverified backups, drops dead, ignores maxStreams', async () => {
  const harvestFile = path.join(TMP, 'harvest-all-sources.json');
  const hit = (id, name, alive, portal, streamId) => ({
    id, name, source: 'auto', alive, probedAt: alive === null ? null : Date.now(),
    url: `http://127.0.0.1:${portal}/${streamId}.ts`, lang: 'en', quality: 'HD',
    priority: 100, portal: { url: `http://127.0.0.1:${portal}`, username: 'u', maxConnections: '1' },
    streamId,
  });
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 2, updatedAt: Date.now(), stats: {}, portals: [],
    hits: [
      hit('a1', 'Sky Sports F1', true, 1, 1),
      hit('a2', 'Sky Sports F1', null, 1, 2),
      hit('b1', 'F1 TV - Race Feed', null, 2, 3),
      hit('b2', 'F1 TV - Data Feed', false, 2, 4),
      hit('c1', 'F1 TV - Race Feed', true, 3, 5),
    ],
  }), 'utf8');
  const script = `
    import { findSessionStreams } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'session-streams.js')).href)};
    const session = { shortName:'Abu Dhabi GP', raceName:'Abu Dhabi Grand Prix', circuit:'Yas Marina Circuit', label:'Race', type:'Race', start:new Date(Date.now()-3600e3), end:new Date(Date.now()+3600e3) };
    const cfg = { autoDiscover:true, englishOnly:false, probe:false, epg:false, maxStreams:1, firstRunWaitMs:0 };
    const all = await findSessionStreams(cfg, session, { fast:true, allSources:true });
    const plain = await findSessionStreams(cfg, session, { fast:true });
    process.stdout.write(JSON.stringify({ all, plain }));
  `;
  // Spawn exactly like the existing "non-fast requests leave harvested auto
  // feeds alone" test: F1_HARVEST_FILE=harvestFile, collect stdout/stderr,
  // assert exit 0, then JSON.parse(stdout).
  assert.equal(plain.streams.filter((s) => s.url).length, 1, 'plain still honors maxStreams');
  const real = all.streams.filter((s) => s.url);
  assert.equal(real.length, 4, 'all non-dead auto feeds must remain');
  assert.equal(real.filter((s) => s.name === 'Sky Sports F1').length, 2, 'backups must remain');
  assert.ok(!real.some((s) => s.url.endsWith('/4.ts')), 'dead feed must be removed');
  assert.match(all.streams[0].description, /Showing 4\b/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cmd /c "npm.cmd test"`
Expected: `FAIL  all sources: ...` because the current pipeline returns 1 stream and drops the backups.

- [ ] **Step 3: Implement the allSources branch**

In `findRealSessionStreams`:

- Read `allSources = false` from options.
- Build only auto candidates when `allSources` is true; pass `[]` for M3U and Xtream.
- After the English filter, filter `alive !== false` unconditionally when `allSources` is true. Otherwise keep the current `anyAlive` fallback.
- Sort with the existing `rank`.
- When `allSources` is true, set `picked = chosen` and skip channel grouping, per-account allowance, and `maxStreams`.
- Keep URL dedupe and `buildStream` unchanged.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cmd /c "npm.cmd test"`
Expected: the new all-sources test is `ok`.

- [ ] **Step 5: Write the dead-only regression test**

Seed a second harvest file with one auto hit whose `alive` is `false` and `probedAt` is now. Spawn the same child pattern, calling only:

```js
const all = await findSessionStreams(cfg, session, { fast:true, allSources:true });
process.stdout.write(JSON.stringify(all));
```

Assert:

```js
assert.equal(all.streams.length, 1, 'dead-only All Sources must be status-only');
assert.match(all.streams[0].description, /Showing 0\b/);
assert.ok(!all.streams.some((s) => s.url));
```

- [ ] **Step 6: Run the test to confirm the allSources dead filter**

Run: `cmd /c "npm.cmd test"`
Expected: `PASS` because the allSources branch already removes `alive === false` unconditionally. If it fails, the filter is incomplete; fix it before continuing.

- [ ] **Step 7: Add the M3U exclusion assertion**

In the M3U end-to-end test:

```js
const allStr = await (await fetch(`${base}/stream/movie/${gpAll.id}.json`)).json();
assert.equal(allStr.streams.length, 1, 'All Sources must ignore M3U feeds');
assert.match(allStr.streams[0].description, /Showing 0\b/);
```

- [ ] **Step 8: Add the auto superset assertion**

In the diversity end-to-end test:

```js
const cat = await (await fetch(`${base}/catalog/movie/f1.json`)).json();
const gp = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
const gpAll = cat.metas.find((m) => m.name === 'Abu Dhabi GP - All Sources');
assert.ok(gp && gpAll, `expected both GP items: ${cat.metas.map((m) => m.name).join(' | ')}`);
const plain = await (await fetch(`${base}/stream/movie/${gp.id}.json`)).json();
const all = await (await fetch(`${base}/stream/movie/${gpAll.id}.json`)).json();
const plainReal = plain.streams.filter((s) => s.url);
const allReal = all.streams.filter((s) => s.url);
assert.equal(plainReal.length, 3);
assert.equal(allReal.length, harvest.hits, 'All Sources keeps every non-dead harvested feed');
assert.ok(allReal.length > plainReal.length, 'All Sources includes backups');
assert.match(all.streams[0].description, new RegExp(`Showing ${allReal.length}\\b`));
```

- [ ] **Step 9: Run the full suite**

Run: `cmd /c "npm.cmd test"`
Expected: all tests pass.

---

### Task 4: Documentation and local verification

**Files:**
- Modify: `README.md` (catalog description and endpoint table)
- Verify: local server on port 7000

**Interfaces:**
- Consumes: completed Task 1–3 behavior.
- Produces: accurate docs and a locally testable build.

- [ ] **Step 1: Update README**

Change the catalog description from one item per session to two items per Grand Prix. Update the endpoint table label from “Session catalog” to “Grand Prix catalog”. Mention that All Sources includes backups and unverified feeds and ignores `maxStreams`.

- [ ] **Step 2: Run the full suite**

Run: `cmd /c "npm.cmd test"`
Expected: `55+ passed, 0 failed` (the exact count grows with the new tests).

- [ ] **Step 3: Run syntax checks**

Run: `node --check src/grand-prix.js`, `node --check src/meta.js`, `node --check src/server.js`, `node --check src/session-streams.js`.
Expected: exit 0 for each.

- [ ] **Step 4: Restart the local server and force a harvest**

Stop the PID in `%TEMP%\f1-local-addon.pid`, start `node src/server.js`, wait for `/status`, then call `/status?refresh=1` and wait for `running: false`.

- [ ] **Step 5: Inspect the local catalog and both stream lists**

Fetch `/catalog/movie/f1.json` and assert two entries per GP. Fetch the plain and All Sources stream endpoints for the current GP. Confirm:

- plain list respects `maxStreams` and keeps channel variety;
- All Sources has at least as many non-dead feeds, including backups;
- neither list contains a dead feed in All Sources;
- the status row reports the correct `Showing N`.

- [ ] **Step 6: Stop before release**

Commit the README change as a local checkpoint (local task commits are allowed), but do not push or deploy. Ask the user to test the local URLs and report back.

---

## Self-Review Notes

- Spec coverage: grouping, two catalog items, unchanged live catalog, plain selection, All Sources superset, dead removal, user-source exclusion, old IDs, TV video IDs, search, and docs all have tasks.
- Type consistency: `allSources` is the option name everywhere; `primary` is the representative session; IDs use `f1es<eventId>` and `f1es<eventId>-all`.
- The all-sources mode deliberately keeps the existing English and F1 keyword filters; the spec does not ask to bypass them.
- No commit steps are included because the user must approve after local testing.
