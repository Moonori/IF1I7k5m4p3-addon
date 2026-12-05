import { esc, versionFooter } from './html.js';

const numberFmt = new Intl.NumberFormat('en-US');
const num = (value) => numberFmt.format(Number(value) || 0);

export function configurePage({ prefill = null, status, harvest: cfg, version, referral }) {
  const refreshMs = cfg.refreshMs || 5 * 60 * 1000;
  const nextRefreshMins = status.updatedAt
    ? Math.max(0, Math.round((status.updatedAt + refreshMs - Date.now()) / 60000))
    : 0;
  const hits = status.hits ?? 0;
  const aliveHits = status.aliveHits ?? 0;
  const refreshIntervalMins = Math.round(refreshMs / 60000);
  const nextLabel = status.updatedAt ? `Next refresh in ${nextRefreshMins} min` : 'Next refresh pending';

  const p = prefill ?? {};
  const autoChecked = p.autoDiscover !== false ? 'checked' : '';
  const redditChecked = p.redditCatalog ? 'checked' : '';
  const enChecked = p.englishOnly !== false ? 'checked' : '';
  const strictChecked = p.strictEnglish ? 'checked' : '';
  const epgChecked = p.epg !== false ? 'checked' : '';
  const maxVal = p.maxStreams ?? 20;
  const waitVal = p.firstRunWaitMs ?? 7000;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0a0c12">
<title>F1 Live — Configure</title>
<link rel="icon" type="image/png" href="/logo.png">
<style>
:root {
  --bg: #0a0c12;
  --panel: #11151d;
  --panel-2: #171c26;
  --line: #29303d;
  --line-strong: #3b4554;
  --text: #f2f4fa;
  --muted: #a3adbe;
  --faint: #8b96a9;
  --accent: #e10600;
  --accent-text: #ff5a54;
  --accent-hover: #c40500;
  --ok: #52c78c;
  --error: #ff9d96;
  --radius: 12px;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
* { box-sizing: border-box; }
html { background: var(--bg); color-scheme: dark; }
body {
  margin: 0; background: var(--bg); color: var(--text);
  font: 400 15px/1.55 var(--sans); -webkit-font-smoothing: antialiased;
  touch-action: manipulation; -webkit-tap-highlight-color: transparent;
}
* { scrollbar-color: var(--line-strong) var(--bg); scrollbar-width: thin; }
::selection { background: var(--accent); color: #fff; }
a { color: var(--text); text-decoration-color: var(--faint); text-underline-offset: 3px; }
a:hover { text-decoration-color: var(--accent); }
button, input { font: inherit; }
button, summary, label { touch-action: manipulation; }
:focus-visible { outline: 2px solid var(--text); outline-offset: 3px; }
h1, h2, h3 { scroll-margin-top: 20px; text-wrap: balance; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
.skip {
  position: absolute; left: 16px; top: -64px; z-index: 10;
  background: var(--text); color: var(--bg); padding: 10px 14px; border-radius: 8px;
  font-weight: 600; text-decoration: none;
}
.skip:focus { top: 16px; }
.shell { max-width: 980px; margin: 0 auto; padding: 0 32px 36px; }
.topbar {
  min-height: 78px; display: flex; align-items: center; justify-content: space-between;
  gap: 18px; border-bottom: 1px solid var(--line);
}
.brand { display: inline-flex; align-items: center; gap: 13px; min-width: 0; }
.brand img { display: block; width: 88px; height: 50px; object-fit: contain; }
.brand span { color: var(--faint); font-size: 11px; letter-spacing: 1.2px; }
.online { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
.online::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--ok); }
.intro { padding: 40px 0 26px; }
h1 { margin: 0; font-size: 34px; line-height: 1.15; letter-spacing: -0.025em; font-weight: 680; }
.intro p { margin: 10px 0 0; color: var(--muted); text-wrap: pretty; }
.install {
  background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 27px 29px 28px;
}
.install h2 { margin: 0 0 21px; font-size: 18px; line-height: 1.35; font-weight: 650; }
.steps { list-style: none; margin: 0 0 23px; padding: 0 0 22px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-bottom: 1px solid var(--line); }
.steps li { min-width: 0; padding: 0 20px; border-left: 1px solid var(--line); }
.steps li:first-child { padding-left: 0; border-left: 0; }
.steps li:last-child { padding-right: 0; }
.step-no { display: block; margin-bottom: 7px; color: var(--accent-text); font-size: 11px; font-weight: 750; letter-spacing: 1px; }
.steps h3 { margin: 0 0 4px; font-size: 14px; line-height: 1.4; font-weight: 650; }
.steps p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.55; text-wrap: pretty; }
.install-bottom { display: flex; align-items: center; justify-content: space-between; gap: 25px; }
.defaults { color: var(--muted); font-size: 12px; line-height: 1.7; }
.defaults strong { color: var(--text); font-weight: 600; }
.btn {
  min-height: 48px; display: inline-flex; align-items: center; justify-content: center;
  padding: 0 21px; border: 1px solid transparent; border-radius: 7px;
  font-weight: 650; font-size: 14px; line-height: 1.25; text-align: center;
  text-decoration: none; cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}
.btn-primary { flex: none; background: var(--accent); color: #fff; }
.btn-primary:hover { background: var(--accent-hover); }
.btn-secondary { background: var(--panel-2); color: var(--text); border-color: var(--line-strong); }
.btn-secondary:hover { background: #202737; }
.btn-outline { width: 100%; background: transparent; color: var(--text); border-color: var(--line-strong); }
.btn-outline:hover { background: var(--panel-2); }
.btn-outline.copied { border-color: var(--ok); color: var(--ok); }
.btn:disabled { opacity: 0.55; cursor: wait; }
#result { margin-top: 16px; }
#result:empty { margin-top: 0; }
.button-group { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px; }
.result-success { margin: 0 0 12px; color: var(--ok); font-size: 13px; }
.result-message {
  margin: 0; padding: 13px 15px; border: 1px solid #6e3533; border-radius: 8px;
  background: #251415; color: #ffc5c0; font-size: 13px;
}
.copy-error { margin: 10px 0 0; color: var(--error); font-size: 12px; }
.manual-copy { display: block; margin-top: 12px; color: var(--muted); font-size: 12px; }
.manual-copy input {
  display: block; width: 100%; margin-top: 6px; padding: 11px 12px;
  background: #090c11; color: var(--text); border: 1px solid var(--line-strong);
  border-radius: 6px; font: 12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace;
}
.advanced { margin-top: 18px; border: 1px solid var(--line); border-radius: 10px; background: #0d1118; }
.advanced summary, .legal summary { cursor: pointer; }
.advanced summary {
  min-height: 58px; display: flex; align-items: center; justify-content: space-between;
  gap: 16px; padding: 0 20px; font-weight: 600;
}
.advanced summary span { color: var(--faint); font-size: 11px; font-weight: 400; text-align: right; }
.advanced-body { display: grid; grid-template-columns: 1.1fr 0.9fr 1.2fr; gap: 22px; padding: 18px 20px 20px; border-top: 1px solid var(--line); }
.advanced h3 { margin: 0 0 8px; color: var(--faint); font-size: 11px; letter-spacing: 0.8px; text-transform: uppercase; }
.option { display: flex; align-items: center; gap: 10px; min-height: 40px; color: #d6dce5; font-size: 13px; cursor: pointer; }
.option input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--accent); }
.option span { min-width: 0; text-wrap: pretty; }
.field { margin-top: 12px; color: var(--muted); font-size: 12px; }
.field input {
  display: block; width: 100%; height: 38px; margin-top: 6px; padding: 0 10px;
  background: #090d13; color: var(--text); border: 1px solid var(--line-strong);
  border-radius: 5px; font-variant-numeric: tabular-nums;
}
.field input:hover { border-color: var(--faint); }
.field input:focus { border-color: var(--text); }
.service-line {
  display: flex; align-items: center; justify-content: space-between; gap: 18px;
  margin: 24px 0 18px; color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums;
}
.service-line strong { color: var(--ok); font-weight: 600; }
.referral {
  display: grid; grid-template-columns: 52px minmax(0, 1fr) auto;
  align-items: center; gap: 18px;
  margin: 0 0 20px; padding: 22px 24px;
  border: 1px solid var(--line); border-radius: var(--radius);
  background: var(--panel-2);
}
.referral-mark {
  display: grid; place-items: center; width: 52px; height: 52px;
  border: 1px solid var(--line-strong); border-radius: 10px; background: #0d1118;
}
.referral-mark svg { display: block; width: auto; height: 34px; }
.referral h2 { margin: 0; font-size: 18px; line-height: 1.35; font-weight: 650; text-wrap: balance; }
.referral p { margin: 5px 0 0; color: var(--muted); font-size: 13px; line-height: 1.5; text-wrap: pretty; }
.referral-cta { width: auto; background: #0d1118; }
.referral-cta:hover { background: #202737; }
.legal { border-top: 1px solid var(--line); padding: 0; color: var(--muted); font-size: 12px; }
.legal summary {
  display: flex; align-items: center; gap: 10px;
  min-height: 56px; list-style: none; cursor: pointer;
}
.legal summary::-webkit-details-marker { display: none; }
.legal summary::before {
  content: ""; flex: none; width: 0; height: 0;
  border-left: 5px solid var(--faint);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform 150ms ease;
}
.legal[open] summary::before { transform: rotate(90deg); }
.legal ul { margin: 0 0 18px; padding-left: 20px; }
.legal li { margin: 7px 0; text-wrap: pretty; }
.legal strong { color: var(--text); font-weight: 600; }
.page-footer {
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  border-top: 1px solid var(--line); padding: 16px 0 0; color: var(--faint); font-size: 11px;
}
.version-indicator { color: var(--muted); font-variant-numeric: tabular-nums; }
@media (max-width: 760px) {
  .shell { padding: 0 22px 30px; }
  .intro { padding-top: 30px; }
  .steps { grid-template-columns: 1fr; gap: 18px; }
  .steps li, .steps li:first-child, .steps li:last-child { padding: 0 0 18px; border: 0; border-bottom: 1px solid var(--line); }
  .steps li:last-child { padding-bottom: 0; border-bottom: 0; }
  .install-bottom { align-items: stretch; flex-direction: column; gap: 18px; }
  .advanced-body { grid-template-columns: 1fr; }
  .service-line { align-items: flex-start; flex-direction: column; gap: 5px; }
}
@media (max-width: 620px) {
  .referral { grid-template-columns: 44px minmax(0, 1fr); gap: 14px 16px; padding: 20px; }
  .referral-mark { width: 44px; height: 44px; }
  .referral-mark svg { width: auto; height: 28px; }
  .referral-cta { grid-column: 1 / -1; width: 100%; }
}
@media (max-width: 420px) {
  .shell { padding: 0 16px 26px; }
  .brand span { display: none; }
  h1 { font-size: 30px; }
  .install { padding: 21px 19px; }
  .advanced summary { align-items: flex-start; flex-direction: column; justify-content: center; gap: 3px; padding: 12px 16px; }
  .advanced summary span { text-align: left; }
  .advanced-body { padding: 16px; }
  .button-group { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; transition: none !important; }
}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to installation</a>
<div class="shell">
  <header class="topbar">
    <div class="brand"><img src="/logo.png" alt="F1 Live" width="88" height="50" fetchpriority="high"><span>ADDON CONFIGURATION</span></div>
    <span class="online">Addon online</span>
  </header>
  <main id="main">
    <section class="intro" aria-labelledby="page-title">
      <h1 id="page-title">Install F1 Live</h1>
      <p>Three steps. No account or provider setup required.</p>
    </section>

    <section class="install" aria-labelledby="install-title">
      <h2 id="install-title">Recommended setup</h2>
      <ol class="steps">
        <li><span class="step-no">01 · GENERATE</span><h3>Create your install links</h3><p>Use the defaults or adjust advanced discovery below.</p></li>
        <li><span class="step-no">02 · CHOOSE</span><h3>Desktop or Web</h3><p>Open the link for your Stremio client, or copy the manifest.</p></li>
        <li><span class="step-no">03 · INSTALL</span><h3>Confirm in your client</h3><p>Your Formula 1 sessions appear in the addon catalog.</p></li>
      </ol>
      <div class="install-bottom">
        <div class="defaults"><strong>Included defaults</strong><br>Public IPTV portals · English preferred · EPG verification · 20 streams</div>
        <button class="btn btn-primary" id="generate" type="button">Generate install links</button>
      </div>
    </section>
    <div id="result" aria-live="polite" aria-atomic="true"></div>

    <details class="advanced" id="advanced"${prefill ? ' open' : ''}>
      <summary>Advanced discovery <span>Optional source, language, and timing controls</span></summary>
      <div class="advanced-body">
        <section aria-labelledby="sources-title">
          <h3 id="sources-title">Sources</h3>
          <label class="option" for="auto"><input type="checkbox" id="auto" name="autoDiscover" autocomplete="off" ${autoChecked}><span>Scan public IPTV portals (Cloud Vault)</span></label>
          <label class="option" for="reddit"><input type="checkbox" id="reddit" name="redditCatalog" autocomplete="off" ${redditChecked}><span>Also scan Reddit IPTV posts (slower)</span></label>
        </section>
        <section aria-labelledby="language-title">
          <h3 id="language-title">Language</h3>
          <label class="option" for="en"><input type="checkbox" id="en" name="englishOnly" autocomplete="off" ${enChecked}><span>Prefer English feeds</span></label>
          <label class="option" for="strict"><input type="checkbox" id="strict" name="strictEnglish" autocomplete="off" ${strictChecked}><span>Strict English only (no fallback)</span></label>
        </section>
        <section aria-labelledby="limits-title">
          <h3 id="limits-title">Validation &amp; limits</h3>
          <label class="option" for="epg"><input type="checkbox" id="epg" name="epg" autocomplete="off" ${epgChecked}><span>Confirm feeds with their TV guide (EPG)</span></label>
          <label class="field" for="max">Max streams<input type="number" id="max" name="maxStreams" value="${maxVal}" min="1" max="50" inputmode="numeric" autocomplete="off"></label>
          <label class="field" for="wait">First-request wait (ms)<input type="number" id="wait" name="firstRunWaitMs" value="${waitVal}" min="0" max="20000" inputmode="numeric" autocomplete="off"></label>
        </section>
      </div>
    </details>

    <div class="service-line" aria-label="Discovery service status">
      <span>Service status · <strong><span id="statFound">${num(hits)}</span> found · <span id="statAlive">${num(aliveHits)}</span> alive</strong></span>
      <span id="statNext">${nextLabel} · every ${refreshIntervalMins} min</span>
    </div>

    <aside class="referral" aria-labelledby="referral-title">
      <span class="referral-mark" aria-hidden="true">
        <svg viewBox="367 308 766 884" focusable="false">
          <polygon fill="#00444D" points="749.99,749.99 749.99,1191.96 367.25,970.97 367.25,529.01"/>
          <polygon fill="#34BA90" points="1132.75,529.01 1132.75,970.97 749.99,1191.96 749.99,749.99 872.87,679.05 956.71,630.66"/>
          <polygon fill="#52A153" points="1132.75,529.01 749.99,749.99 367.25,529.01 749.99,308.04"/>
          <polygon fill="#FFFFFF" points="1043.04,739.36 958.66,1057.08 952.4,851.84 839.71,915.39 872.87,679.05 956.71,630.66 931.81,799.21"/>
        </svg>
      </span>
      <div class="referral-body">
        <h2 id="referral-title">Get 3&nbsp;months free on TorBox</h2>
        <p id="referral-note">Use my referral link to support me and get 3&nbsp;months extra free on TorBox with the 1&nbsp;year plan.</p>
      </div>
      <a class="btn btn-secondary referral-cta" href="${esc(referral)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" aria-describedby="referral-note">Purchase TorBox<span class="sr-only"> (opens in a new tab)</span></a>
    </aside>

    <details class="legal">
      <summary>Disclaimers &amp; legal</summary>
      <ul>
        <li>This addon does <strong>not host</strong> any video content. It aggregates publicly available IPTV streams from third-party sources.</li>
        <li>We are <strong>not affiliated</strong> with Formula 1, Liberty Media, Apple TV, DAZN, Sky Sports, F1 TV, or any official broadcaster.</li>
        <li>Stream availability, quality, and language are <strong>not guaranteed</strong>. Feeds may go offline, change, or be geo-blocked at any time.</li>
        <li>Ensure you comply with local laws and terms of service of any accessed content.</li>
        <li>Schedule data sourced from a public API — session times may change without notice.</li>
      </ul>
    </details>
  </main>
  <footer class="page-footer">${versionFooter(version)}<span>Stream Formula&nbsp;1 in Stremio, Nuvio and AIOStreams</span></footer>
</div>
<script>
function b64url(s) {
  return btoa(unescape(encodeURIComponent(s))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}

const result = document.getElementById('result');
const generateButton = document.getElementById('generate');
let settingsDirty = false;

function showConfigError(message, focusId) {
  result.replaceChildren();
  const error = document.createElement('p');
  error.className = 'result-message';
  error.setAttribute('role', 'alert');
  error.textContent = message;
  result.append(error);
  document.getElementById('advanced').open = true;
  if (focusId) document.getElementById(focusId).focus();
}

function copyManifestUrl(button) {
  const original = 'Copy manifest URL';
  navigator.clipboard.writeText(button.dataset.url).then(() => {
    button.textContent = 'Copied!';
    button.classList.add('copied');
    setTimeout(() => {
      button.textContent = original;
      button.classList.remove('copied');
    }, 2000);
  }).catch(() => {
    button.textContent = original;
    button.classList.remove('copied');
    if (document.getElementById('manifestUrl')) return;
    const note = document.createElement('p');
    note.className = 'copy-error';
    note.textContent = 'Copy failed. Select and copy the manifest URL manually.';
    const label = document.createElement('label');
    label.className = 'manual-copy';
    label.setAttribute('for', 'manifestUrl');
    label.textContent = 'Manifest URL';
    const input = document.createElement('input');
    input.id = 'manifestUrl';
    input.name = 'manifestUrl';
    input.readOnly = true;
    input.value = button.dataset.url;
    input.setAttribute('autocomplete', 'off');
    input.addEventListener('focus', () => input.select());
    label.append(input);
    result.append(note, label);
    input.focus();
  });
}

function renderInstallLinks(addonUrl) {
  result.replaceChildren();
  settingsDirty = false;

  const ready = document.createElement('p');
  ready.className = 'result-success';
  ready.textContent = 'Links ready. Choose your client, or copy the manifest URL.';

  const group = document.createElement('div');
  group.className = 'button-group';
  const desktop = document.createElement('a');
  desktop.className = 'btn btn-primary';
  desktop.id = 'installDesktop';
  desktop.href = 'stremio://' + addonUrl.replace(/^https?:\\/\\//, '');
  desktop.textContent = 'Install to Stremio Desktop';
  const web = document.createElement('a');
  web.className = 'btn btn-secondary';
  web.id = 'installWeb';
  web.href = 'https://web.stremio.com/#/addons?addon=' + encodeURIComponent(addonUrl);
  web.target = '_blank';
  web.rel = 'noopener noreferrer';
  web.textContent = 'Install to Stremio Web';
  group.append(desktop, web);

  const copy = document.createElement('button');
  copy.className = 'btn btn-outline';
  copy.id = 'copyBtn';
  copy.type = 'button';
  copy.dataset.url = addonUrl;
  copy.textContent = 'Copy manifest URL';
  copy.addEventListener('click', () => copyManifestUrl(copy));
  result.append(ready, group, copy);
}

function build() {
  const cfg = {
    autoDiscover: document.getElementById('auto').checked,
    redditCatalog: document.getElementById('reddit').checked,
    englishOnly: document.getElementById('en').checked,
    strictEnglish: document.getElementById('strict').checked,
    epg: document.getElementById('epg').checked,
    maxStreams: Number(document.getElementById('max').value) || 20,
    firstRunWaitMs: Number(document.getElementById('wait').value) || 0,
    xtreamUrl: '', xtreamUser: '', xtreamPass: '', m3uUrl: '', xmltvUrl: '',
  };
  if (!cfg.autoDiscover) {
    showConfigError('Enable auto-discovery to generate an install link. Turn on “Scan public IPTV portals (Cloud Vault)” in Advanced discovery.', 'auto');
    return;
  }
  // The bare manifest requires configuration, so every install uses the same
  // full encoded config URL, whether the values are defaults or customized.
  const path = '/' + b64url(JSON.stringify(cfg)) + '/manifest.json';
  renderInstallLinks(location.origin + path);
}

generateButton.addEventListener('click', build);
for (const input of document.querySelectorAll('#advanced input')) {
  input.addEventListener('change', () => { settingsDirty = true; });
}
window.addEventListener('beforeunload', (event) => {
  if (!settingsDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

async function refreshStats() {
  try {
    const res = await fetch('/status?_=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const s = await res.json();
    const found = document.getElementById('statFound');
    const alive = document.getElementById('statAlive');
    const next = document.getElementById('statNext');
    const mins = (s.config && s.config.refreshMinutes) ? s.config.refreshMinutes : 5;
    if (found) found.textContent = new Intl.NumberFormat('en-US').format(s.hits ?? 0);
    if (alive) alive.textContent = new Intl.NumberFormat('en-US').format(s.aliveHits ?? 0);
    if (next) {
      const left = s.updatedAt ? Math.max(0, Math.round((s.updatedAt + mins * 60000 - Date.now()) / 60000)) : 0;
      next.textContent = (s.updatedAt ? 'Next refresh in ' + left + ' min' : 'Next refresh pending') + ' · every ' + mins + ' min';
    }
  } catch {
    // Keep the server-rendered values if the request fails.
  }
}
refreshStats();
setInterval(refreshStats, 30000);
</script>
</body>
</html>`;
}
