# Conservative Scheduler Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Refresh detailed passes before expiry, continuously drain due validation, apply one account-wide busy cooldown, classify lightweight transport failures safely, and expose aggregate validation metrics.

**Architecture:** Keep eligibility policy in `playback-health.js`, account scheduling and cooldown in `probe-scheduler.js`, and aggregate counters in a small dependency-free telemetry module. Rolling validation repeatedly runs the existing bounded batches until no currently runnable work remains, then arms one cancellable wake-up. Harvest and rechecks use the same timed probe wrapper and busy policy.

**Tech Stack:** Node.js 18+, ES modules, Node standard-library tests, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-09-conservative-scheduler-improvements-design.md`

## Global Constraints

- `VERIFIED_TTL_MS` remains exactly 30 minutes; detailed revalidation becomes due at 25 minutes.
- One feed at a time per canonical account and at most two active accounts globally.
- Busy cooldown is five minutes and shared by harvest, rolling, and lightweight rechecks.
- Client requests remain cache-only; `F1_PROBE=0` blocks every background media-probe path.
- No catalog, manifest, stream-selection, marker, configuration, or deployment changes.
- No new dependencies and no identifying account/viewer metrics.
- Execute inline without subagents. Do not commit, push, or deploy without explicit user approval.

## Review Focus

- A 26-minute-old detailed pass must remain Verified Only while also being due for refresh; pinned in Task 1.
- A busy first account must not prevent an unrelated account from using a global slot; pinned in Task 2.
- A busy result in the middle of a rolling or recheck batch must preserve the unprobed remainder for later; pinned in Tasks 3 and 4.
- Continuous draining must not turn the 60-second unknown retry into a tight loop; pinned in Task 4.
- Rolling wake-up timers must not keep child test processes alive or fire stale work after `stopRollingValidation()`; pinned in Task 4.
- A lightweight socket failure must not remove a feed as confirmed dead; pinned in Task 3.
- `/status.validation` must expose durations and queue depth without account keys, usernames, passwords, or URLs; pinned in Task 5.

---

### Task 1: Early detailed refresh and next-due policy

**Files:**
- Modify: `src/playback-health.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `REVERIFY_AFTER_MS = 25 * 60 * 1000`.
- Produces: `nextValidationAt(hit, now = Date.now()) -> number`.
- Preserves: `VERIFIED_TTL_MS = 30 * 60 * 1000`, `isRecentlyVerified(feed, now)`, and all detailed probe behavior.

- [x] **Step 1: Write the failing eligibility tests**

Add `playback health: detailed refresh is due at 25 minutes but verified for 30`:
- A healthy pass is not due at 24 minutes and is due at 25 minutes.
- `isRecentlyVerified` is still true at 25 and 29 minutes, false at 31 minutes.
- `nextValidationAt` equals `probedAt + 25 minutes` for a healthy pass, latest detailed/lightweight timestamp + 15 minutes for dead, + 5 minutes for busy, + 60 seconds for unknown, and `now` for a never-probed feed.

- [x] **Step 2: Run the test to verify it fails**

Run: `npm.cmd test`
Expected: the new test fails because `nextValidationAt` is absent and a 25-minute-old healthy pass is not yet due.

- [x] **Step 3: Implement the eligibility policy**

Add `REVERIFY_AFTER_MS`. Change only the healthy-pass branch of `isDueForValidation`; retain dead/busy/unknown cooldowns. Implement `nextValidationAt` with the same timestamp precedence as `isDueForValidation` and export it from `rolling-validation.js` alongside `isDueForValidation`.

- [x] **Step 4: Run the eligibility and existing health tests**

Run: `npm.cmd test`
Expected: the new test and all pre-existing playback-health/backoff tests pass. The already-diagnosed auto-only ESPN time-window failure is handled separately in Task 6.

---

### Task 2: Account-wide busy cooldown and aggregate probe telemetry

**Files:**
- Create: `src/probe-telemetry.js`
- Modify: `src/probe-scheduler.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Produces: `recordProbeMetric(kind, state, durationMs)` and `getProbeTelemetry()` from `probe-telemetry.js`.
- Produces: `setRollingTelemetry({ running, nextWakeAt })`; rolling state is included in `getProbeTelemetry()`.
- Produces: `runAccountProbe(account, kind, fn) -> Promise<result>` from `probe-scheduler.js`.
- Produces: `accountBusyUntil(account, now = Date.now()) -> number`, `isAccountBusy(account, now)`, and `schedulerStats(now)`.

`kind` is `detailed` or `lightweight`. Metric summaries contain `count`, `totalMs`, `lastMs`, `maxMs`, `averageMs`, and `states: { alive, dead, busy, unknown }`. Scheduler stats contain `activeAccounts`, `waitingAccounts`, `queuedTasks`, and `busyAccounts`.

- [x] **Step 1: Write failing cooldown and telemetry tests**

Add `probe scheduler: busy cooldown retains queued work and records aggregate metrics`:
- Record a busy detailed result for account A, then queue work for A and unrelated account B.
- Assert B executes while A remains pending, A has a future `accountBusyUntil`, and scheduler stats show the queued A task.
- Simulate A's cooldown being in the past with the optional completion-time argument to `runAccountProbe`/`recordProbeResult`; assert retained A work then executes.
- Assert detailed count, busy count, total/last/max/average duration deltas and queue counts, with no account key in the status-shaped telemetry JSON.

Add a two-task active-account case proving that a busy first task stops that account's second task until cooldown while not rejecting either promise.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd test`
Expected: the new scheduler exports are absent.

- [x] **Step 3: Implement telemetry and cooldown**

Implement the dependency-free counters in `probe-telemetry.js`. In the scheduler, canonicalize string/feed identities once, maintain per-account `busyUntil`, select runnable waiting accounts rather than blocking on the queue head, and stop an active account loop while it is busy. Requeue unfinished work in `finally`, and use one unreferenced timer for the earliest blocked-account wake-up.

Implement `runAccountProbe` to time `await fn()`, record the result state and duration, apply busy cooldown, and return the result. On exception, record unknown and rethrow. Include an optional completion-time parameter for deterministic tests without changing production defaults.

- [x] **Step 4: Run scheduler and full regression tests**

Run: `npm.cmd test`
Expected: both new tests pass; existing two-slot, saturation, rejection-recovery, and canonical-account tests remain green.

---

### Task 3: Timed harvest/recheck probes and lightweight unknown failures

**Files:**
- Modify: `src/harvester.js`
- Modify: `src/non-detailed-recheck.js`
- Modify: `src/matching.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: `runAccountProbe(account, 'detailed' | 'lightweight', fn)` and `isAccountBusy(account)` from Task 2.
- Preserves: `probePortal(portal, hits, previousAlive)`, `runNonDetailedRecheck(session)`, `probeFeed(feed)`, and original-URL lightweight probing.

- [x] **Step 1: Write failing transport and busy-remainder tests**

Extend `liveness: probeStream separates busy, dead and alive` with a server route that destroys the socket; assert the result is `unknown`, while HTTP 404 remains `dead`.

Add `non-detailed recheck: transport failure is unknown and busy preserves the remainder` with two verified feeds on one account:
- First URL destroys the socket: assert `alive === null`, `detail === 'unknown'`, and no confirmed-dead result.
- First URL returns 401 on the next pass: assert the second URL is not requested during that pass and remains eligible for a later pass after cooldown.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd test`
Expected: transport failure is currently dead, and the recheck loop currently continues after busy.

- [x] **Step 3: Integrate timed probes and stop-on-busy**

Change only the `probeStream` catch-all transport result to `unknown`. Wrap harvest `probeFeed` calls in `runAccountProbe(..., 'detailed', ...)` and recheck `probeStream` calls in `runAccountProbe(..., 'lightweight', ...)`. Check `isAccountBusy(key)` before each recheck candidate and break without discarding unprobed feed health. Harvest retains its existing busy early-stop and health merge behavior.

- [x] **Step 4: Run harvest and recheck regression tests**

Run: `npm.cmd test`
Expected: new tests pass; detailed evidence, pass-identity guards, T-2 behavior, and all retry-timestamp tests remain green.

---

### Task 4: Continuous rolling drain and cancellable wake-up

**Files:**
- Modify: `src/rolling-validation.js`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: `nextValidationAt` from Task 1 and `runAccountProbe`, `isAccountBusy`, `accountBusyUntil` from Task 2.
- Produces: `stopRollingValidation()` to clear a pending wake-up without changing current hit health.
- Preserves: `startRollingValidation()` returning one shared in-flight promise and per-account batch size `max(2, ceil(hits.length / 5))`.

- [x] **Step 1: Update old batch expectations and write failing drain tests**

Update the two tests that intentionally expected only one batch per invocation:
- `rolling validation: batches, busy states, and serial per-account probes` now expects all seven healthy feeds and the busy feed to be checked during the first drain; later invocations make no duplicate probes.
- `rolling validation: full pass uses total account hits for batch sizing` becomes `rolling validation: continuous drain completes all bounded batches` and expects all 15 feeds after the first invocation, with no additional requests from later invocations.

Add `rolling validation: busy stops the current account batch and resumes remaining work after cooldown`:
- First same-account URL returns 401, second would return valid HLS.
- After the first drain, assert only the first was requested and the second remains unprobed.
- Simulate an expired account cooldown, invoke rolling again, and assert the retained second feed is then validated.

Add a wake-up test with an unknown result: after the first drain no immediate duplicate request occurs, `stopRollingValidation()` clears the pending wake, and waiting beyond 60 seconds produces no stale probe.

- [x] **Step 2: Run the rolling tests to verify they fail**

Run: `npm.cmd test`
Expected: current rolling stops after one batch and continues past busy; `stopRollingValidation` is absent.

- [x] **Step 3: Implement the drain loop and next wake**

Wrap each rolling feed request in `runAccountProbe` and stop the current account batch when its account becomes busy. After each set of account batches, recompute current hits and repeat only while an unblocked account has due work. A queued rolling request triggers one additional re-evaluation, not a duplicate in-flight pass.

When no work is runnable, compute the earliest `max(nextValidationAt(hit), accountBusyUntil(account))`, set rolling telemetry, and arm one unreferenced timer. Starting work cancels the old timer. `stopRollingValidation()` clears it and clears `nextWakeAt`.

- [x] **Step 4: Run rolling and scheduler regression tests**

Run: `npm.cmd test`
Expected: continuous drain, cooldown resume, shared-promise, harvest-replacement, two-account, and no-stale-wakeup tests pass.

---

### Task 5: Status metrics and user-facing timing documentation

**Files:**
- Modify: `src/harvester.js`
- Modify: `README.md`
- Test: `test/run-tests.mjs`

**Interfaces:**
- Consumes: `getProbeTelemetry()` and `schedulerStats()` from Task 2 and `nextValidationAt` from Task 1.
- Produces: additive `/status.validation` data; every pre-existing `/status` field remains unchanged.

- [x] **Step 1: Write the failing status test**

Add `status: validation exposes aggregate timings and queue depth without credentials` using a harvest fixture whose portal and URL contain sentinel credentials. Perform one detailed probe, fetch `/status`, and assert:
- `validation.detailed.count` increases and `averageMs` is a non-negative finite number.
- `validation.scheduler` contains all four queue fields.
- `validation.rolling` contains `running` and `nextWakeAt`.
- `validation.dueHits` is a non-negative integer.
- The serialized `validation` object contains neither sentinel credential nor the account key.

- [x] **Step 2: Run the test to verify it fails**

Run: `npm.cmd test`
Expected: `validation` is absent.

- [x] **Step 3: Implement additive status data and README updates**

Build `validation` from aggregate telemetry, scheduler stats, rolling state, current due count, and the earliest next-due timestamp. Do not include account keys, portal URLs, usernames, passwords, or stream URLs.

Update README's rolling-validation steps and configuration/status description: 25-minute refresh eligibility, unchanged 30-minute Verified Only TTL, continuous due-work draining, account-wide five-minute busy cooldown, lightweight transport unknowns, and `/status.validation` metrics.

- [x] **Step 4: Run status and complete regression tests**

Run: `npm.cmd test`
Expected: the new status test and all existing catalog/stream/status contracts pass except the separately owned Task 6 fixture issue.

---

### Task 6: Deterministic auto-only contract fixture and final verification

**Files:**
- Modify: `test/run-tests.mjs`

**Interfaces:**
- Extends: `spawnServer(env, espnBody = null)`; existing one-argument callers retain their current behavior.
- Uses: an in-child `globalThis.fetch` wrapper only for `https://site.api.espn.com/`; all non-ESPN requests continue through the original fetch.

- [x] **Step 1: Pin the diagnosed time-dependent failure**

Run the current auto-only contract test and inspect the available sessions. Confirm that its 72-hour window contains `Race` but not `Qualifying`; the failure is test data aging, not a production search defect.

- [x] **Step 2: Make the auto-only fixture deterministic**

Add the optional ESPN body argument to `spawnServer`. When supplied, spawn an ES-module wrapper that mocks only ESPN before importing `src/server.js`.

In `end-to-end: auto-only manifest → catalog → meta → stream`, supply event `600057451` with Practice 1, Practice 2, Qualifying, and Race competitions at current-relative times inside the 72-hour window. Preserve IDs `f1es600057451`, `f1es600057451-all`, and the existing session-label search assertions.

- [x] **Step 3: Run the complete suite**

Run: `npm.cmd test`
Expected: all tests pass with no skipped tests and no time-dependent qualifying-search failure.

- [x] **Step 4: Run syntax and whitespace checks**

Run: `node --check` on every changed JavaScript file and `git diff --check`.
Expected: every command exits 0.

- [x] **Step 5: Verify local runtime behavior without deploying**

Restart only the local test server on port 7000 with `F1_AUTO_START=0` and a controlled harvest fixture. Verify `/status.validation`, detailed refresh behavior, busy cooldown, and unchanged TV manifest/catalog responses. Stop the fixture server when finished. Do not commit, push, or deploy.
