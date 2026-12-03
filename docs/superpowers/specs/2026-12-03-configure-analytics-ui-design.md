# Configure and Analytics UI Design

## Intent

Replace the configure page's cluttered visual presentation with a conventional, dark, install-first interface. Make the next action obvious, keep advanced discovery available without giving it equal weight, and reduce stream counters to supporting information. Add a shared version indicator to both HTML pages and a deliberately separate harvest-refresh action on the analytics page.

The quality bar is Linear, Vercel, and GitHub: familiar controls, disciplined spacing, legible type, visible focus, and complete interaction states. The page should feel like a well-made installation tool, not a racing dashboard.

## Goals

- Lead `/configure` with three explicit steps: **1 Generate install links → 2 Choose Stremio Desktop or Web → 3 Confirm the addon in the client**.
- Keep the recommended defaults and the primary **Generate install links** action in one quiet work panel.
- Put all current discovery controls in an advanced disclosure. Open it when an existing config is being edited; otherwise start collapsed.
- Reduce live counters to one supporting status line. Demote TorBox to a secondary text referral; remove its external image and the Google Fonts request.
- Preserve all five existing disclaimers on `/configure` in a collapsed **Disclaimers & legal** section near the bottom.
- Show `F1 Live v0.6.0` (from the server's `VERSION` constant) at the bottom of `/configure` and `/analytics`.
- Add **Force Refresh** to `/analytics`. It asks for the separate harvest admin token and calls the existing `GET /admin/refresh?token=…` endpoint.
- Provide complete refresh states: empty token, loading, started, wrong token, endpoint disabled, server error, network failure, and timeout.

## Non-goals and anti-goals

- No accounts, profile controls, help menus, new navigation, light theme, framework, or client-side routing.
- No manifest, catalog, stream, config-encoding, harvest, analytics-storage, or token-gate behavior changes.
- No new admin endpoint and no making the analytics token interchangeable with the admin token.
- No persistent admin-token storage: no cookies, local storage, session storage, URL navigation, or third-party requests.
- No KPI-card dashboard, decorative route map, racing costume, or invented status data.
- Disclaimers must not move to another page or be removed.

## Constraints

- Preserve generated manifest URLs, Stremio Desktop/Web links, default-config behavior, prefill behavior, and live-counter refresh.
- Preserve all existing option IDs used by the configure client script: `auto`, `reddit`, `en`, `strict`, `epg`, `max`, and `wait`.
- Keep the addon dependency-light, server-rendered, keyboard accessible, and usable from 320 px upward.
- Use system fonts and self-hosted assets only. No new production dependency.
- The status row and playable stream objects are outside this change; their existing format must remain untouched.
- Do not commit, push, or deploy without explicit user approval.

## Approaches considered

### Visual direction

The first hand explored inspection tags, a paddock credential, a transit diagram, and a boarding-pass/gate-board model. The user rejected clutter, light surfaces, and out-of-scope chrome. A safer hand offered Night Session Program, Starting Grid, Pit Lane Wayfinding, and the simplified category standard. The user selected the **category standard**, with **Linear, Vercel, and GitHub** as craft references. The other directions are therefore rejected rather than blended into the result.

### Implementation

1. **Keep the large inline configure template in `src/server.js`.** Fewest file moves, but difficult to review and test; rejected because this change already makes that section unwieldy.
2. **Extract the configure renderer and small shared/browser helpers.** Chosen: focused modules match the existing `src/dashboard.js` pattern and allow direct unit tests without adding dependencies.
3. **Introduce a client framework or generic component library.** Rejected: unnecessary payload and build complexity for two server-rendered pages.

## Structure and interfaces

### `src/configure.js` (new)

Owns the complete configure-page renderer:

```js
configurePage({
  prefill = null,
  status,
  harvest,
  version,
  referral,
}) => htmlString
```

`status` is the existing `getStatus()` result, `harvest` is `harvestConfig()`, and `referral` is `TORBOX_REFERRAL`. It preserves the current default merging and numeric status calculations. `src/server.js` becomes a caller only.

The first viewport follows `.impeccable/mocks/decision/canon-simplified.html`: minimal brand header, concise title, three-step install panel, primary action, advanced disclosure, one quiet service line, secondary referral, disclaimers, and version footer. The real build adds responsive layout and all interaction states omitted by the sketch.

### `src/html.js` (new)

Shared HTML helpers:

```js
esc(value) => string
versionFooter(version) => string
```

`versionFooter` HTML-escapes the version and renders a `translate="no"` indicator. `src/dashboard.js` uses the same helpers; its local `esc` is removed.

### `src/client/harvest-refresh.js` (new)

A browser ES module served at `GET /ui/harvest-refresh.js`, with no third-party imports. Its testable API is:

```js
runHarvestRefresh({
  token,
  fetchImpl = fetch,
  timeoutMs = 10000,
}) => Promise<{
  kind: 'empty' | 'success' | 'unauthorized' | 'disabled' | 'server' | 'network' | 'timeout',
  running?: boolean,
}>
```

It trims the token, URL-encodes it, calls only `/admin/refresh`, does not persist it, and maps 200/401/404/other statuses and failures to the result kinds above. The browser binder is guarded so Node can import the module without a DOM.

### `src/dashboard.js`

Add a native `<dialog>` with a labelled password input, explicit explanation that the harvest token differs from the analytics token, Cancel and Start Harvest buttons, and an inline `aria-live` result region. Accept `version` in `analyticsPage(...)` and render the shared footer.

Dialog behavior:

- Open from **Force Refresh**; return focus to that button when closed.
- Empty submit shows an inline error and focuses the input.
- During the request, disable only the submit action and show **Starting…**.
- 200 shows **Harvest started** and a `/status` link; clear the token input.
- 401 keeps the input and shows that `F1_ADMIN_TOKEN` was rejected.
- 404 explains that the deployment needs `F1_ADMIN_TOKEN` configured and restarted.
- Other statuses and network/timeout failures offer Retry without clearing the input.
- Cancel and Escape never issue a request.

### `src/server.js`

Import the extracted renderer, serve the browser module with JavaScript content type and the existing no-store headers, and pass `VERSION` to both page renderers. Leave `/admin/refresh` unchanged.

## Configure states

- Default: recommended values, advanced collapsed.
- Existing config: current values prefilled, advanced open.
- Generated: Desktop/Web/copy actions appear in the result region without a page reload.
- Auto-discovery disabled: inline actionable error, not an alert.
- Clipboard success/failure: visible inline state.
- Status fetch failure: retain server-rendered counters; never replace them with zero.
- Reduced motion, keyboard-only use, and 320/390 px layouts retain the same action order.

## Analytics states

- Existing populated, no-stream, no-visitor, and storage-unavailable states remain unchanged.
- Refresh dialog covers idle, empty, loading, success, 401, 404, other server errors, offline/network failure, and timeout.
- The analytics token remains read-only. The dialog explicitly requests the different admin token for this one action.

## Test and verification strategy

Tests are written before implementation and watched fail first:

1. `versionFooter` renders the current version and escapes unsafe input.
2. Configure rendering includes the three steps, all five disclaimers, associated labels, version footer, and secondary status/referral treatment; it excludes Google Fonts and the external TorBox image.
3. Default versus prefill disclosure state and existing option IDs/defaults are preserved.
4. `runHarvestRefresh` proves URL encoding and every result kind using a fake `fetchImpl`, including an abort/timeout and an empty token making no request.
5. Analytics HTML includes the refresh dialog, labelled admin-token field, live result region, browser module, and shared version footer.
6. Existing end-to-end tests continue to prove manifest/config/stream behavior and admin/analytics token separation.

After implementation, run the complete suite and syntax checks, review both changed UI files against the Web Interface Guidelines, run the Impeccable detector once, and exercise the real pages at desktop and mobile widths. Browser checks include advanced open/closed, generated links, clipboard state, keyboard dialog operation, wrong admin token, disabled admin endpoint, success, and network failure. Capture the required Impeccable review images and obtain the finish verdict before calling the work complete.

## Builder choices

- Use native `<details>` and `<dialog>` rather than custom overlay mechanics.
- Keep the existing configure client behavior where it is already correct; rebuild its markup and styling rather than changing the config format.
- Use one shared browser module for refresh behavior instead of embedding untestable response mapping in HTML.
- The design document and plan remain local until the user explicitly approves any commit.
