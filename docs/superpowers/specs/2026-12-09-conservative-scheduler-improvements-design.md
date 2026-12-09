# Conservative Scheduler Improvements Design

## Intent

Improve verified-feed coverage and operational visibility without increasing probe concurrency or changing catalog behavior. The current scheduler normally makes a healthy feed due only after its 30-minute pass has expired, waits for another harvest before draining more work, and applies busy backoff inconsistently across probe paths.

## Goals

- Make healthy feeds eligible for detailed revalidation 25 minutes after `probedAt`, while retaining the 30-minute Verified Only TTL.
- Continuously drain currently due rolling batches, then sleep until the next feed or account becomes eligible.
- Apply one five-minute account-wide busy cooldown to harvest, rolling, and lightweight rechecks, retaining queued work.
- Classify lightweight network/transport failures as `unknown`, not confirmed dead.
- Expose aggregate probe timing, result counts, rolling state, and scheduler queue depth through `/status`.

## Non-goals

- No change to the 30-minute Verified Only eligibility rule.
- No additional concurrent feed on one account and no increase beyond two active accounts globally.
- No change to catalogs, manifests, stream selection, markers, direct playback, or configuration encoding.
- No viewer identity, credential, or per-account identifying metrics.
- No new dependencies, proxying, commit, push, or deployment.

## Constraints

- Node.js 18+, ES modules, existing Node standard-library tests.
- Client stream requests remain cache-only and never wait for probes.
- `F1_PROBE=0` continues to disable every background media-probe path.
- Rolling timers must be unreferenced and cancellable so they cannot keep test processes alive or leak work between tests.
- Execute natively in one session without subagents.

## Approaches

1. **Conservative scheduling (chosen).** Add an early-refresh threshold, drain due work, centralize busy cooldown and telemetry, and preserve every existing concurrency and catalog rule. This improves coverage with bounded behavioral change.
2. **Aggressive full probing.** Probe everything due after every harvest and run lightweight checks on every feed. Rejected because it can monopolize single-connection accounts and create long probe bursts.
3. **Adaptive scheduling.** Derive batch sizes from measured probe durations. Deferred until the new metrics provide real data; the initial batch formula remains unchanged.

## Design

### Detailed eligibility

`VERIFIED_TTL_MS` remains `30 * 60 * 1000`. Add `REVERIFY_AFTER_MS = 25 * 60 * 1000`.

- `isRecentlyVerified(feed)` continues to use only the 30-minute TTL.
- `isDueForValidation(feed)` makes a healthy detailed pass due at 25 minutes, before its Verified Only eligibility expires.
- `nextValidationAt(feed)` returns the next detailed eligibility timestamp: 25 minutes for a healthy pass, 15 minutes for dead, 5 minutes for busy, 60 seconds for unknown, and immediate for never-probed feeds.
- Lightweight `recheckedAt` still never extends detailed eligibility or the 30-minute TTL.

### Shared account cooldown and probe telemetry

The probe scheduler owns a per-canonical-account `busyUntil` value.

- A busy result sets `busyUntil = completion time + 5 minutes`.
- Busy accounts do not start queued account work until the cooldown expires.
- Other accounts continue to use available global slots; a blocked account does not block the queue head.
- Work appended during a cooldown remains queued.
- A busy result during an active batch stops that batch; unfinished work remains queued and is reconsidered after cooldown.
- Expiry uses a single unreferenced wake timer; no media request is made merely to poll a blocked account.

`runAccountProbe(account, kind, fn)` times each real media request, records its state, and applies busy cooldown. `kind` is `detailed` or `lightweight`. Exceptions record an `unknown` result and are rethrown so existing error handling remains intact.

Aggregate metrics contain count, total/last/maximum/average duration, and result-state counts for each probe kind. Scheduler metrics contain active accounts, waiting accounts, queued tasks, and busy accounts. No account keys or credentials are exposed.

### Rolling drain

One shared in-flight rolling promise remains.

Each invocation:

1. Groups hits by canonical account and ignores accounts currently in busy cooldown.
2. Runs the existing per-account batch, using `max(2, ceil(accountHits / 5))`.
3. Re-evaluates current hits after all runnable accounts finish.
4. Repeats while runnable due work exists or another rolling request was queued.
5. Otherwise schedules one unreferenced wake-up for the earliest detailed eligibility or account cooldown timestamp.

A `stopRollingValidation()` function clears a pending wake-up. Starting new work cancels an older wake-up first. Results continue to be applied by URL to the current hit object and persisted after each account batch.

### Lightweight failure semantics

`probeStream()` returns `unknown` for thrown network errors, timeouts, and aborted connections. Explicit HTTP errors, empty responses, and invalid media evidence retain their existing dead classification. A lightweight unknown result demotes a feed to unknown health but does not claim confirmed death.

### Status and documentation

`/status` gains a `validation` object containing detailed/lightweight probe metrics, rolling state and next wake timestamp, current due counts, and scheduler queue metrics. Existing status fields remain unchanged.

README timing documentation is updated to distinguish 25-minute detailed refresh eligibility from the unchanged 30-minute Verified Only TTL, continuous draining, account-wide busy cooldown, and lightweight unknown handling.

## Verification

- Unit tests prove the 25/30-minute distinction and every next-due interval.
- Scheduler tests prove busy accounts pause without blocking other accounts, queued work drains after cooldown, and telemetry counts real probes.
- Rolling tests prove all currently due batches drain in one invocation, no fresh/dead/busy/unknown cooldown is bypassed, and a busy account resumes remaining work later.
- Recheck tests prove transport failure becomes unknown and busy stops remaining same-account candidates.
- Status tests prove aggregate metrics are present and contain no account key or credential.
- `F1_PROBE=0`, two-account concurrency, per-account serialization, and all catalog contracts remain covered.
- The complete suite, syntax checks, `git diff --check`, and a local runtime smoke check are required before completion.
