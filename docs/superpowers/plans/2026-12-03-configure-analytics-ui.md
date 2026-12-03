# Configure and Analytics UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `/configure` as a dark install-first page, add shared version footers, and add a fully stateful admin-token harvest dialog to `/analytics`.

**Architecture:** Extract the configure renderer from `src/server.js`, share small HTML helpers with the existing dashboard, and serve one dependency-free browser module for harvest-refresh behavior. Preserve every route, config value, token boundary, and stream response.

**Tech Stack:** Node.js 18+, Hono, server-rendered HTML/CSS, browser ES modules, Node's built-in test assertions.

**Spec:** `docs/superpowers/specs/2026-12-03-configure-analytics-ui-design.md`

## Global Constraints

- Dark category-standard UI only; craft references are Linear, Vercel, and GitHub.
- No framework, new production dependency, Google Fonts request, external TorBox image, accounts, or extra navigation.
- Preserve option IDs `auto`, `reddit`, `en`, `strict`, `epg`, `max`, `wait`, config encoding, generated links, and all five disclaimers.
- Never persist the admin token or make it interchangeable with the analytics token.
- Work from 320 px upward with keyboard-visible focus and reduced-motion support.
- Every production behavior change starts with a failing test that is run and observed failing.
- Do not commit, push, or deploy unless the user explicitly authorizes it. Commit blocks below are checkpoints, not permission.

## Review Focus

- Empty/wrong/disabled admin tokens: no empty request, 401 keeps input, 404 explains configuration; pinned in Tasks 3 and 4.
- Offline, timeout, and 500 responses: distinct actionable states, never a spinner left running; pinned in Task 3 and checked in the browser in Task 5.
- Existing config prefill and auto-discovery disabled: current values survive and the user gets an inline path forward; pinned in Task 2.
- Clipboard denial and status-fetch failure: visible copy failure and retained server counters, never false success or zeroed data; pinned in Tasks 2 and 5.
- Keyboard and 320/390 px use: dialog focus/Escape and unchanged action order; pinned in Task 5.

---

### Task 1: Shared page helpers and configure extraction

**Files:**
- Create: `src/html.js`, `src/configure.js`
- Modify: `src/server.js`, `src/dashboard.js`, `test/run-tests.mjs`

**Interfaces:**
- Produces: `esc(value) => string`; `versionFooter(version) => string`.
- Produces: `configurePage({ prefill = null, status, harvest, version, referral }) => htmlString`.
- Consumes: existing `getStatus()`, `harvestConfig()`, `TORBOX_REFERRAL`, and `VERSION`.

- [ ] **Step 1: Write failing rendering tests**

```js
const { esc, versionFooter } = await import('../src/html.js');
const { configurePage } = await import('../src/configure.js');
assert.equal(esc('<&"'), '&lt;&amp;&quot;');
assert.match(versionFooter('0.6.0'), /F1 Live v0\.6\.0/);
assert.ok(versionFooter('<x>').includes('&lt;x&gt;'));
const html = configurePage({
  status: { hits: 4, aliveHits: 2, updatedAt: 0 },
  harvest: { refreshMs: 300000 }, version: '0.6.0', referral: 'https://example.test',
});
assert.match(html, /F1 Live v0\.6\.0/);
```

Add an analytics-page assertion that `analyticsPage({ data: { ok: true, generatedAt: new Date().toISOString(), series: [], active: {}, stream: {} }, token: 't', days: 30, version: '0.6.0' })` contains the same footer.

- [ ] **Step 2: Watch the tests fail**

Run: `npm.cmd test`
Expected: FAIL because `src/html.js` and `src/configure.js` do not exist.

- [ ] **Step 3: Implement extraction and shared footer**

Move the existing configure renderer unchanged into `src/configure.js` with the signature above. Add `versionFooter` to its page bottom. Import and call it from both configure routes. Pass `version: VERSION` into `analyticsPage`, replace its private `esc` with the shared helper, and append the shared footer.

- [ ] **Step 4: Verify the whole suite**

Run: `npm.cmd test`
Expected: all tests pass; existing manifest/config/stream tests remain green.

- [ ] **Step 5: Checkpoint, only if authorized**

```bash
git add src/html.js src/configure.js src/server.js src/dashboard.js test/run-tests.mjs
git commit -m "refactor: extract configure renderer and share version footer"
```

### Task 2: Install-first configure redesign

**Files:**
- Modify: `src/configure.js`, `test/run-tests.mjs`
- Reference: `.impeccable/mocks/decision/canon-simplified.html`, `.impeccable/surfaces/src-configure-js.md`

**Interfaces:**
- Consumes: Task 1's `configurePage(...)` signature and option IDs.
- Produces: `#result` live region, `#generate` action, `#advanced` disclosure, associated labels, and inline validation/copy states.

- [ ] **Step 1: Write failing structure and preservation tests**

Render default and prefilled pages; assert:

```js
assert.match(html, /01 · GENERATE/);
assert.match(html, /02 · CHOOSE/);
assert.match(html, /03 · INSTALL/);
assert.match(html, /<details[^>]*id="advanced"(?! open)/);
assert.match(prefilled, /<details[^>]*id="advanced" open/);
for (const id of ['auto', 'reddit', 'en', 'strict', 'epg', 'max', 'wait']) {
  assert.match(html, new RegExp(`for="${id}"`));
  assert.match(html, new RegExp(`id="${id}"`));
}
assert.ok(!html.includes('fonts.googleapis.com'));
assert.ok(!html.includes('torbox.app/assets'));
assert.ok(!html.includes('alert('));
assert.match(html, /Disclaimers &amp; legal/);
```

Assert all five existing disclaimer claims, `aria-live="polite"`, one secondary service line, and no `class="stats-grid"` main panel.

- [ ] **Step 2: Watch the new tests fail**

Run: `npm.cmd test`
Expected: the old configure template fails the new structure, disclosure, label, and asset assertions.

- [ ] **Step 3: Implement the approved composition**

Match the chosen sketch: minimal header, concise title, three steps in one quiet work panel, primary Generate action, advanced disclosure, small service line, secondary text referral, legal disclosure, and version footer. Use system fonts and the self-hosted logo. Preserve the existing config builder and live-counter IDs; replace alert validation with an inline error and give generated/copy results accessible live states. Add responsive and reduced-motion CSS.

- [ ] **Step 4: Verify the whole suite**

Run: `npm.cmd test`
Expected: all tests pass.

- [ ] **Step 5: Exercise configure behavior before moving on**

At 1440, 390, and 320 px: open/close advanced, verify prefill opens it, disable auto-discovery and submit, generate default and custom links, copy successfully, and simulate clipboard denial. Confirm status-fetch failure leaves server values intact and keyboard focus is visible.

- [ ] **Step 6: Checkpoint, only if authorized**

```bash
git add src/configure.js test/run-tests.mjs
git commit -m "feat: redesign configure page around install flow"
```

### Task 3: Testable harvest-refresh request API

**Files:**
- Create: `src/client/harvest-refresh.js`
- Modify: `test/run-tests.mjs`

**Interfaces:**
- Produces: `runHarvestRefresh({ token, fetchImpl = fetch, timeoutMs = 10000 }) => Promise<{ kind, running? }>` with kinds `empty`, `success`, `unauthorized`, `disabled`, `server`, `network`, `timeout`.

- [ ] **Step 1: Write failing API tests**

Use a fake `fetchImpl` for each case. Assert an empty token returns `empty` with zero calls; success URL-encodes the token and returns `{ kind: 'success', running: true }`; 401/404/500 map to `unauthorized`/`disabled`/`server`; a rejected request maps to `network`; an abort triggered by the timeout maps to `timeout`.

- [ ] **Step 2: Watch the API tests fail**

Run: `npm.cmd test`
Expected: FAIL because `src/client/harvest-refresh.js` does not exist.

- [ ] **Step 3: Implement only the request API**

Trim and encode the token, request only `/admin/refresh?token=<encoded>`, use an `AbortController` timeout, and map results without reading or writing storage. Keep the module import-safe in Node.

- [ ] **Step 4: Verify the whole suite**

Run: `npm.cmd test`
Expected: all tests pass, including every response kind and the no-request empty case.

- [ ] **Step 5: Checkpoint, only if authorized**

```bash
git add src/client/harvest-refresh.js test/run-tests.mjs
git commit -m "feat: add testable harvest refresh client API"
```

### Task 4: Analytics force-refresh dialog

**Files:**
- Modify: `src/dashboard.js`, `src/client/harvest-refresh.js`, `src/server.js`, `test/run-tests.mjs`

**Interfaces:**
- Consumes: Task 3's `runHarvestRefresh(...)` and Task 1's `versionFooter(...)`.
- Produces: `#refresh-open`, `#refresh-dialog`, `#refresh-form`, `#refresh-token`, `#refresh-submit`, `#refresh-cancel`, `#refresh-result`; `GET /ui/harvest-refresh.js`.
- Changes: `analyticsPage({ data, token, days, version })`.

- [ ] **Step 1: Write failing dialog and module-route tests**

Fetch `/analytics?token=…` in the existing analytics e2e fixture. Assert a Force Refresh button, native dialog, labelled password input, explanation that this is the harvest admin token, `aria-live="polite"` result region, and `<script type="module" src="/ui/harvest-refresh.js">`. Fetch the module and assert JavaScript content type and no-store caching.

- [ ] **Step 2: Watch the dialog tests fail**

Run: `npm.cmd test`
Expected: current analytics HTML and routes lack the dialog and module endpoint.

- [ ] **Step 3: Implement dialog markup, styling, and binding**

Use a native dialog with Cancel/Escape behavior and trigger-focus restoration. On submit, validate empty input, disable only Start Harvest while pending, show `Starting…`, and render the mapped result inline. Keep input after 401/404/500/network/timeout; clear it after success. Success links to `/status`. Never navigate to a token-bearing URL or write storage. Serve the module with `readFileSync(new URL('./client/harvest-refresh.js', import.meta.url), 'utf8')`.

- [ ] **Step 4: Verify the whole suite and syntax**

Run: `npm.cmd test`
Run: `node --check src/client/harvest-refresh.js`
Expected: all tests pass and the browser module parses.

- [ ] **Step 5: Checkpoint, only if authorized**

```bash
git add src/dashboard.js src/client/harvest-refresh.js src/server.js test/run-tests.mjs
git commit -m "feat: add admin-token harvest dialog to analytics"
```

### Task 5: Full UI verification and documentation

**Files:**
- Review: `src/configure.js`, `src/dashboard.js`, `src/client/harvest-refresh.js`, `src/server.js`
- Create: `.impeccable/review/**`, `DESIGN.md`, `.impeccable/design.json`

- [ ] **Step 1: Run fresh machine verification**

Run: `npm.cmd test`
Run: `node --check` on every changed JavaScript file
Run: `git diff --check`
Expected: zero failures and no syntax/whitespace errors.

- [ ] **Step 2: Review against Web Interface Guidelines**

Fetch the current guidelines and review all changed UI files. Fix findings in one batch and rerun the suite.

- [ ] **Step 3: Capture desktop and mobile evidence**

Use Impeccable `first-viewport` for `/configure` (thesis `.install`, action `#generate`) and `/analytics` (thesis `.grid`, action `#refresh-open`) at desktop and mobile. Exercise dialog wrong-token, disabled, success, and network-failure states, plus keyboard Escape/focus return and reduced motion.

- [ ] **Step 4: Run the design detector once**

Run: `impeccable detect --json --changed`
Fix mechanical findings and rerun the affected tests.

- [ ] **Step 5: Obtain finish verdict and document the built system**

Give a fresh Impeccable finish reviewer the original request, confirmed answers, direction contract, chosen sketch, screenshots, detector findings, and craft-floor path. Apply only reviewer-directed material fixes and recapture as required. On a ship verdict, have the documenter produce token-bearing `DESIGN.md` and `.impeccable/design.json`.

- [ ] **Step 6: Final evidence check and optional authorized checkpoint**

Run the complete suite once more and inspect `git status --short`. Report the verdict at its actual scope. Commit only if the user explicitly authorizes it.
