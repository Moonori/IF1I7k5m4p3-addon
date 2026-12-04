# Stream Duplicate Numbering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Label duplicate channel feeds in stream lists as `Name #2`, `Name #3`, ... in final display order while leaving the first feed and the status row unnumbered.

**Architecture:** Add one pure `numberDuplicateStreams` post-processor to `src/format.js` that groups streams with the existing `channelKey` and returns new stream objects with numbered names. Call it once in `src/session-streams.js` after the final feed list is mapped to stream objects, so both plain and All Sources lists share the behavior and selection, order, URLs, and descriptions stay untouched.

**Tech Stack:** Node.js 18+, ES modules, existing Node stdlib test runner (`node test/run-tests.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-04-stream-duplicate-numbering-design.md`

## Global Constraints

- Suffix format is exactly ` #2`, ` #3`, ... with one space before `#`; the first occurrence has no suffix and `#1` is never emitted.
- Group duplicates with `channelKey(stream.name)`, not raw string equality.
- Numbering follows the final sorted/displayed order; do not change selection, ordering, URLs, descriptions, or stream count.
- The `📊 Stream Stats` status row and any other non-playable row stay unnumbered.
- Stream objects keep only `name`, `description`, and `url`; never add `title` or `behaviorHints`.
- No new dependencies; Node.js >= 18.
- Run `npm test`. Do not push or deploy without explicit approval.

## Review Focus

- Language and quality variants of one logical channel share one numbering sequence.
- Genuinely different channels with a shared prefix (`F1 TV - Race Feed` vs `F1 TV - Data Feed`) keep separate sequences.
- Numbers match the final display order after sorting, not discovery order.
- The first occurrence keeps its clean name, and the status row stays unnumbered.
- URLs, descriptions, and stream count are unchanged, and the helper does not mutate its input.

---

### Task 1: Number duplicate feeds in both stream lists

**Files:**
- Modify: `src/format.js` — add the exported helper after `buildStream`.
- Modify: `src/session-streams.js` — import the helper and apply it to the final mapped streams.
- Modify: `test/run-tests.mjs` — add a unit test, update the All Sources expectation, and pin the plain-list behavior in the diversity test.
- Modify: `README.md` — document the numbering in the "How it works" section.

**Interfaces:**
- Consumes: `channelKey(raw: string): string` from `src/format.js`.
- Produces: `numberDuplicateStreams(streams: Array<{name: string, description?: string, url?: string}>): Array<{name: string, description?: string, url?: string}>` — returns a new array of new objects; groups by `channelKey(stream.name)`; appends ` #<occurrence>` to `name` for occurrence 2 and later; leaves occurrence 1 unchanged; does not mutate the input.
- `findRealSessionStreams` applies it after `picked.map((f) => buildStream(...))`, before `findSessionStreams` prepends the status row.

- [ ] **Step 1: Write the failing unit test**

Insert this test immediately after the `buildStream: upcoming start time and ended fallback` test in `test/run-tests.mjs`:

```js
await test('numberDuplicateStreams: backups get #2, #3 in display order', () => {
  const streams = [
    { name: 'Sky Sports F1', description: 'English · 1080p', url: 'http://example/1.ts' },
    { name: 'Sky Sports F1 (Arabic)', description: 'Arabic · 720p', url: 'http://example/2.ts' },
    { name: 'Sky Sports F1', description: 'English · HD', url: 'http://example/3.ts' },
    { name: 'F1 TV - Race Feed', description: 'English · 1080p', url: 'http://example/4.ts' },
    { name: 'F1 TV - Data Feed', description: 'English · 1080p', url: 'http://example/5.ts' },
    { name: 'F1 TV - Race Feed', description: 'English · 720p', url: 'http://example/6.ts' },
  ];
  const numbered = format.numberDuplicateStreams(streams);
  assert.deepEqual(numbered.map((s) => s.name), [
    'Sky Sports F1',
    'Sky Sports F1 (Arabic) #2',
    'Sky Sports F1 #3',
    'F1 TV - Race Feed',
    'F1 TV - Data Feed',
    'F1 TV - Race Feed #2',
  ]);
  assert.equal(numbered[1].description, 'Arabic · 720p');
  assert.equal(numbered[1].url, 'http://example/2.ts');
  assert.equal(streams[0].name, 'Sky Sports F1', 'input streams must not be mutated');
  assert.equal(streams[2].name, 'Sky Sports F1', 'input streams must not be mutated');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node test/run-tests.mjs`

Expected: the new test fails with `TypeError: format.numberDuplicateStreams is not a function`; every other test still passes.

- [ ] **Step 3: Implement `numberDuplicateStreams` in `src/format.js`**

Add this exported function after `buildStream` and before `buildStatusStream`:

```js
export function numberDuplicateStreams(streams) {
  const counts = new Map();
  return streams.map((stream) => {
    const key = channelKey(stream.name);
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    return occurrence === 1
      ? { ...stream }
      : { ...stream, name: `${stream.name} #${occurrence}` };
  });
}
```

- [ ] **Step 4: Run the unit test to verify it passes**

Run: `node test/run-tests.mjs`

Expected: `numberDuplicateStreams: backups get #2, #3 in display order` passes; no `FAIL` lines.

- [ ] **Step 5: Update the existing stream-list tests to require numbering**

In the `all sources: keeps unverified backups, drops dead, ignores maxStreams` test, replace the old exact-name assertion with:

```js
    const skyNames = real
      .map((s) => s.name)
      .filter((name) => name === 'Sky Sports F1' || name.startsWith('Sky Sports F1 #'));
    assert.deepEqual(skyNames, ['Sky Sports F1', 'Sky Sports F1 #2'],
      'backups must remain and be numbered in display order');
    assert.equal(all[0].name, '📊 Stream Stats', 'status row stays unnumbered');
```

In the `auto discovery: single-slot portals are probed once and keep channel variety` test, after the `plainReal` channel assertions add:

```js
    assert.ok(plainReal.every((s) => !/ #\d+$/.test(s.name)),
      `plain one-per-channel list must stay unnumbered: ${plainReal.map((s) => s.name).join(' | ')}`);
    const allNames = allReal.map((s) => s.name);
    assert.ok(allNames.some((name) => / #\d+$/.test(name)),
      `All Sources backups must be numbered: ${allNames.join(' | ')}`);
    assert.ok(allNames.every((name) => !/ #1$/.test(name)),
      'first occurrence must stay unnumbered');
```

- [ ] **Step 6: Run the tests to verify the integration assertions fail**

Run: `node test/run-tests.mjs`

Expected: the All Sources test fails because the second `Sky Sports F1` row is still unnumbered; the diversity test fails because no All Sources row has a `#` suffix. The unit test from Step 1 still passes.

- [ ] **Step 7: Wire the helper into `src/session-streams.js`**

Change the import line to include the helper:

```js
import {
  buildStream, channelKey, buildStatusStream, numberDuplicateStreams,
} from './format.js';
```

At the end of `findRealSessionStreams`, replace the direct return with:

```js
  // Streams point straight at the portal: the addon never relays video bytes.
  const streams = picked.map((f) => buildStream(f, {
    url: f.url,
    live,
    session,
  }));
  return numberDuplicateStreams(streams);
```

- [ ] **Step 8: Run the full suite to verify it passes**

Run: `npm test`

Expected: `60 passed, 0 failed`, exit code 0.

- [ ] **Step 9: Verify the local endpoints**

Restart the local server on port 7000 with the current code, then check the first Grand Prix pair:

```powershell
$pidFile = Join-Path $env:TEMP 'f1-local-addon.pid'
$oldPid = Get-Content $pidFile -ErrorAction SilentlyContinue
if ($oldPid) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
$env:PORT = '7000'
$p = Start-Process -FilePath 'node' -ArgumentList 'src/server.js' -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $env:TEMP 'f1-local-addon.out.log') `
  -RedirectStandardError (Join-Path $env:TEMP 'f1-local-addon.err.log')
Set-Content -Path $pidFile -Value $p.Id
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  try { if ((Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:7000/status' -TimeoutSec 3).StatusCode -eq 200) { break } } catch {}
}
$base = 'http://127.0.0.1:7000'
$cat = (Invoke-WebRequest -UseBasicParsing "$base/catalog/movie/f1.json").Content | ConvertFrom-Json
$gp = $cat.metas | Where-Object { $_.name -notlike '*All Sources' } | Select-Object -First 1
$allGp = $cat.metas | Where-Object { $_.name -like '*All Sources' } | Select-Object -First 1
$plain = (Invoke-WebRequest -UseBasicParsing "$base/stream/movie/$($gp.id).json").Content | ConvertFrom-Json
$all = (Invoke-WebRequest -UseBasicParsing "$base/stream/movie/$($allGp.id).json").Content | ConvertFrom-Json
$plainNames = @($plain.streams | Where-Object { $_.url } | ForEach-Object { $_.name })
$allNames = @($all.streams | Where-Object { $_.url } | ForEach-Object { $_.name })
Write-Output "plain=$($plainNames.Count) numbered=$(@($plainNames | Where-Object { $_ -match ' #\d+$' }).Count)"
Write-Output "all=$($allNames.Count) numbered=$(@($allNames | Where-Object { $_ -match ' #\d+$' }).Count)"
Write-Output "has #1=$(@($allNames | Where-Object { $_ -match ' #1$' }).Count)"
Write-Output "status=$($all.streams[0].name)"
```

Expected: `plain ... numbered=0` because the plain list picks one feed per channel; `all ... numbered=` is greater than 0; `has #1=0`; `status=📊 Stream Stats`. If the local harvest currently has no duplicate feeds, refresh it once and rerun the check.

- [ ] **Step 10: Document the numbering**

In `README.md`, after the sentence ending "never `title` — Stremio aliases `title` to `description`, and sending both makes it drop the whole list.", add:

```markdown
When a channel has multiple feeds in the same list, the first keeps its clean
name and the backups are numbered `#2`, `#3`, ... in display order.
```

- [ ] **Step 11: Commit**

```bash
git add src/format.js src/session-streams.js test/run-tests.mjs README.md docs/superpowers/specs/2026-12-04-stream-duplicate-numbering-design.md docs/superpowers/plans/2026-12-04-stream-duplicate-numbering.md
git commit -m "Number duplicate channel feeds in stream lists"
```
