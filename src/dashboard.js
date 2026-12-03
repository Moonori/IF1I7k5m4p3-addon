// Server-rendered operator dashboard for the analytics API.
// No client framework, no external assets: the token stays in this document's
// URL, so the page must not make third-party requests.

import { esc, versionFooter } from './html.js';

const numberFmt = new Intl.NumberFormat('en-US');
const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDayFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});

function num(value) {
  return numberFmt.format(Number(value) || 0);
}

function shortDay(day) {
  return dayFmt.format(new Date(`${day}T00:00:00Z`));
}

function deltaText(change, hasPrevious, days) {
  const window = `${days} days`;
  if (!hasPrevious) return `No data in the previous ${window} yet`;
  if (change === 0) return `Level with the previous ${window}`;
  return `${change > 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}% vs the previous ${window}`;
}

function rangeHref(days, token) {
  return `?days=${days}&amp;token=${encodeURIComponent(token)}`;
}

export function analyticsPage({ data, token, days, version }) {
  const series = Array.isArray(data.series) ? data.series : [];
  const active = data.active ?? {};
  const stream = data.stream ?? {};
  const max = Math.max(1, ...series.map((x) => x.streamUniques ?? 0));
  // The 90-day view needs tighter gaps to fit a phone without overflowing.
  const barGap = series.length > 60 ? 1 : series.length > 30 ? 3 : 4;
  const hasPrevious = (stream.previous ?? 0) > 0;
  const hasAny = (active.visitorDays ?? 0) > 0 || (stream.visitorDays ?? 0) > 0;
  const hasStreams = (stream.visitorDays ?? 0) > 0;
  const todayKey = series.length ? series[series.length - 1].date : '';
  const peak = stream.peak ?? { date: '', uniques: 0 };
  const change = stream.changePct ?? 0;
  const changeClass = !hasPrevious || change === 0 ? 'flat' : change > 0 ? 'up' : 'down';

  // One tab stop for the whole chart, arrow keys move between days. The
  // button is the full column, so a short bar is still easy to point at.
  const bars = series.map((point) => {
    const count = point.streamUniques ?? 0;
    const pct = count > 0 ? Math.max(2, (count / max) * 100) : 0;
    const isToday = point.date === todayKey;
    const longDay = longDayFmt.format(new Date(`${point.date}T00:00:00Z`));
    const label = `${longDay}: ${num(count)} stream ${count === 1 ? 'visitor' : 'visitors'}`;
    return `<li${isToday ? ' class="is-today"' : ''}>`
      + `<button type="button" class="bar-hit" tabindex="${isToday ? 0 : -1}"`
      + ` data-day="${esc(longDay)}" data-visitors="${count}"`
      + ` aria-label="${esc(label)}">`
      + `<span class="bar${count === 0 ? ' is-zero' : ''}${isToday ? ' is-today' : ''}"`
      + ` style="--h:${pct.toFixed(2)}%" aria-hidden="true"></span>`
      + `</button></li>`;
  }).join('');

  const tableRows = series.map((point) => (
    `<tr${point.date === todayKey ? ' class="is-today"' : ''}>`
    + `<th scope="row">${esc(longDayFmt.format(new Date(`${point.date}T00:00:00Z`)))}`
    + `${point.date === todayKey ? '<span class="tag">Today</span>' : ''}</th>`
    + `<td>${num(point.uniques)}</td>`
    + `<td>${num(point.streamUniques)}</td></tr>`
  )).join('');

  const fromLabel = series.length ? longDayFmt.format(new Date(`${series[0].date}T00:00:00Z`)) : '—';
  const toLabel = series.length ? longDayFmt.format(new Date(`${series[series.length - 1].date}T00:00:00Z`)) : '—';
  const chartLabel = `Daily unique stream visitors from ${fromLabel} to ${toLabel}. `
    + `Peak ${num(peak.uniques)} on ${peak.date ? longDayFmt.format(new Date(`${peak.date}T00:00:00Z`)) : 'no day'}.`;

  const today = data.today ?? { uniques: 0, streamUniques: 0 };
  const yesterday = data.yesterday ?? { uniques: 0, streamUniques: 0 };
  const windowDays = Number(days) || 30;
  // On the 7-day view the headline already is the 7-day total; repeating it in
  // the ledger would show the same number twice in one viewport.
  const lastWeekRow = Number(days) === 7
    ? ''
    : `<div><dt>Last 7 days</dt><dd>${num(series.slice(-7).reduce((n, x) => n + (x.streamUniques ?? 0), 0))}</dd></div>`;
  const peakRow = peak.uniques
    ? `<div><dt>Peak stream day</dt><dd>${num(peak.uniques)}<span class="dd-note">${esc(shortDay(peak.date))}</span></div>`
    : '<div><dt>Peak stream day</dt><dd class="dd-empty">No streams yet</dd></div>';
  const emptyRow = stream.requests
    ? `<div><dt>Empty stream lists</dt><dd>${num(stream.empty)}<span class="dd-note">${esc(String(stream.emptyPct ?? 0))}%</span></dd></div>`
    : '<div><dt>Empty stream lists</dt><dd class="dd-empty">No requests yet</dd></div>';

  const storageNote = data.ok
    ? esc(data.storage || 'libSQL')
    : `<span class="warn">Storage unreachable</span>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0a0c12">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>F1 Live — Analytics</title>
<link rel="icon" type="image/png" href="/logo.png">
<style>
:root {
  --bg: #0a0c12;
  --panel: #10131c;
  --panel-2: #151925;
  --line: #242a3a;
  --line-strong: #333b51;
  --text: #f2f4fa;
  --muted: #aab2c6;
  --faint: #8b93a8;
  --accent: #e10600;
  --ok: #52c78c;
  --warn: #ffb15c;
  --radius: 12px;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
* { box-sizing: border-box; }
html { background: var(--bg); color-scheme: dark; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 400 15px/1.55 var(--sans);
  -webkit-font-smoothing: antialiased;
  touch-action: manipulation;
}
::selection { background: var(--accent); color: #fff; }
* { scrollbar-color: var(--line-strong) var(--bg); scrollbar-width: thin; }
a { color: var(--text); text-decoration-color: var(--faint); text-underline-offset: 3px; }
a:hover { text-decoration-color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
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
.shell { max-width: 1180px; margin: 0 auto; padding: 24px 24px 56px; }

.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  padding-bottom: 18px; border-bottom: 1px solid var(--line);
}
.brand { display: inline-flex; align-items: center; min-height: 44px; }
.brand img { display: block; width: 88px; height: auto; }
.topbar-meta { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 13px; color: var(--faint); }
.refresh-open {
  min-height: 44px; padding: 0 13px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: transparent; color: var(--text); font: 600 12px/1 var(--sans); cursor: pointer;
}
.refresh-open:hover { background: var(--panel-2); border-color: var(--faint); }
.topbar-meta a, .footer a { display: inline-flex; align-items: center; min-height: 44px; color: var(--muted); }
.chip {
  display: inline-flex; align-items: center; gap: 7px;
  border: 1px solid var(--line); border-radius: 999px; padding: 5px 10px;
  font-size: 12px; color: var(--muted);
}
.chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }

.page-head {
  display: flex; align-items: flex-end; justify-content: space-between; gap: 24px;
  padding: 30px 0 22px;
}
h1 { margin: 0; font-size: 22px; line-height: 1.2; font-weight: 600; text-wrap: balance; }
.page-note { margin: 6px 0 0; color: var(--faint); font-size: 13px; text-wrap: pretty; }
.page-note a { color: var(--muted); }

.grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr); gap: 20px; align-items: start; }
.panel {
  background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 22px 24px 20px;
}
.panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
h2 { margin: 0; font-size: 14px; line-height: 1.3; font-weight: 600; color: var(--muted); }
.figure { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin: 10px 0 0; }
.figure-num { font-size: 52px; line-height: 1; font-weight: 650; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.figure-unit { color: var(--faint); font-size: 13px; }
.delta { margin: 12px 0 0; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
.delta::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 7px; border-radius: 50%; background: var(--faint); vertical-align: 1px; }
.delta.up::before { background: var(--ok); }
.delta.down::before { background: var(--accent); }
.delta.flat::before { background: var(--faint); }

.range { display: flex; gap: 4px; border: 1px solid var(--line); border-radius: 9px; padding: 3px; background: var(--bg); }
.range a {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 44px; min-height: 44px; padding: 0 10px;
  color: var(--faint); font-size: 13px; text-decoration: none; border-radius: 6px;
}
.range a:hover { color: var(--text); background: var(--panel-2); }
.range a[aria-current="page"] { color: #fff; background: var(--accent); font-weight: 600; }

.chart { margin: 26px 0 0; }
.plot { position: relative; height: 248px; margin-left: 38px; border-bottom: 1px solid var(--line-strong); }
.gridline { position: absolute; left: 0; right: 0; height: 1px; background: var(--line); }
.gridline.top { top: 0; }
.gridline.mid { top: 50%; }
.axis-y {
  position: absolute; left: -38px; width: 32px; text-align: right;
  font-size: 11px; color: var(--faint); font-variant-numeric: tabular-nums;
}
.axis-y.top { top: -7px; }
.axis-y.mid { top: calc(50% - 7px); }
.axis-y.zero { bottom: -7px; }
.bars {
  position: absolute; inset: 0; display: grid; gap: var(--gap, 4px);
  grid-template-columns: repeat(${series.length || 1}, minmax(0, 1fr));
  list-style: none; margin: 0; padding: 0; align-items: end;
}
.bars li {
  position: relative; display: flex; align-items: flex-end; justify-content: center;
  height: 100%; min-width: 0;
}
.bar-hit {
  position: absolute; inset: 0; display: flex; align-items: flex-end; justify-content: center;
  width: 100%; padding: 0; border: 0; border-radius: 3px; background: none;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.bar-hit:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.bar {
  display: block; width: 100%; max-width: 46px; height: var(--h); min-height: 0;
  background: #454f68; border-radius: 2px 2px 0 0;
  transition: opacity 120ms ease;
}
.bar.is-zero { height: 1px; background: var(--line-strong); }
.bar.is-today { background: var(--accent); }
.bars li.is-today .bar { outline: 1px solid rgba(255,255,255,0.22); outline-offset: 1px; }
.bars.has-active .bar { opacity: 0.38; }
.bars.has-active .bar-hit.is-active .bar { opacity: 1; }

.tip {
  position: absolute; z-index: 3; min-width: 104px; padding: 7px 10px 8px;
  transform: translate(-50%, -100%);
  border: 1px solid var(--line-strong); border-radius: 8px;
  background: #05070c; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  pointer-events: none; text-align: center; white-space: nowrap;
}
.tip[hidden] { display: none; }
.tip-day { display: block; color: var(--faint); font-size: 11px; line-height: 1.35; }
.tip-val {
  display: block; color: var(--text); font-size: 15px; font-weight: 650;
  font-variant-numeric: tabular-nums; line-height: 1.3;
}
.axis-x {
  display: flex; justify-content: space-between; gap: 12px;
  margin: 9px 0 0 38px; color: var(--faint); font-size: 11px;
  font-variant-numeric: tabular-nums;
}
figcaption { margin: 14px 0 0 38px; color: var(--faint); font-size: 12px; text-wrap: pretty; }

.empty {
  margin-top: 26px; padding: 34px 24px; border: 1px dashed var(--line-strong);
  border-radius: 10px; text-align: left;
}
.empty h3 { margin: 0 0 6px; font-size: 16px; font-weight: 600; }
.empty p { margin: 0 0 18px; color: var(--muted); font-size: 14px; max-width: 52ch; }
.button {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 44px; padding: 0 18px; border-radius: 8px;
  background: var(--accent); color: #fff; font-weight: 600; font-size: 14px;
  text-decoration: none;
}
.button:hover { background: #c40500; color: #fff; }
.alert {
  margin-bottom: 20px; padding: 14px 16px; border: 1px solid #5a3a18;
  border-radius: 10px; background: #1b1409; color: #ffd7a5; font-size: 13px;
}
.alert strong { display: block; margin-bottom: 3px; color: #ffe9cc; }

.ledger h2 { margin-bottom: 14px; }
.ledger dl { margin: 0; }
.ledger dl > div {
  display: flex; align-items: baseline; justify-content: space-between; gap: 18px;
  padding: 13px 0; border-top: 1px solid var(--line);
}
.ledger dl > div:first-child { border-top: 0; padding-top: 2px; }
.ledger dt { color: var(--muted); font-size: 13px; }
.ledger dd {
  margin: 0; display: flex; align-items: baseline; gap: 8px;
  font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums;
}
.dd-note { color: var(--faint); font-size: 12px; font-weight: 400; }
.dd-empty { color: var(--faint); font-size: 13px; font-weight: 400; }
.ledger-foot {
  margin: 18px 0 0; padding-top: 16px; border-top: 1px solid var(--line);
  color: var(--faint); font-size: 12px; line-height: 1.6; text-wrap: pretty;
}
.warn { color: var(--warn); }

.data { margin-top: 20px; border-top: 1px solid var(--line); padding-top: 16px; }
.data summary {
  cursor: pointer; color: var(--muted); font-size: 13px; min-height: 44px;
  display: flex; align-items: center; gap: 8px;
}
.data summary::marker { color: var(--accent); }
.data table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
.data th, .data td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }
.data thead th { color: var(--faint); font-weight: 500; }
.data th { font-weight: 400; color: var(--muted); }
.data td { text-align: right; font-variant-numeric: tabular-nums; }
.data thead th:not(:first-child) { text-align: right; }
.data tr.is-today th, .data tr.is-today td { color: var(--text); background: #191d29; }
.tag {
  display: inline-block; margin-left: 8px; padding: 1px 6px; border-radius: 4px;
  background: var(--accent); color: #fff; font-size: 10px; font-weight: 600;
}

.footer {
  display: flex; align-items: baseline; gap: 12px 24px; flex-wrap: wrap;
  margin-top: 28px; padding-top: 18px; border-top: 1px solid var(--line);
  color: var(--faint); font-size: 12px;
}
.footer p { margin: 0; max-width: 72ch; text-wrap: pretty; }
.footer nav { display: flex; gap: 16px; margin-left: auto; }
.footer a { color: var(--muted); }
.version-indicator { color: var(--faint); font-variant-numeric: tabular-nums; }

.refresh-dialog {
  width: min(460px, calc(100% - 32px)); max-height: calc(100vh - 48px); padding: 0; overflow-y: auto;
  border: 1px solid var(--line-strong); border-radius: 14px;
  background: var(--panel); color: var(--text); box-shadow: 0 18px 60px rgba(0, 0, 0, 0.6);
  overscroll-behavior: contain;
}
.refresh-dialog::backdrop { background: rgba(2, 4, 8, 0.76); }
.refresh-dialog form { padding: 24px; }
.refresh-dialog h2 { margin: 0 0 10px; color: var(--text); font-size: 19px; }
.refresh-dialog p { margin: 0 0 17px; color: var(--muted); font-size: 13px; text-wrap: pretty; }
.refresh-dialog label { display: block; margin-bottom: 7px; color: var(--text); font-size: 13px; font-weight: 600; }
.refresh-dialog input {
  width: 100%; min-height: 46px; padding: 10px 12px; margin-bottom: 8px;
  border: 1px solid var(--line-strong); border-radius: 7px;
  background: var(--bg); color: var(--text); font: 14px/1.4 var(--sans);
}
.refresh-dialog input:focus { border-color: var(--text); }
.refresh-dialog .token-note { margin-bottom: 18px; color: var(--faint); font-size: 12px; }
.dialog-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }
.dialog-button {
  min-height: 44px; padding: 0 16px; border: 1px solid var(--line-strong); border-radius: 7px;
  background: transparent; color: var(--text); font: 600 13px/1 var(--sans); cursor: pointer;
}
.dialog-button:hover { background: var(--panel-2); }
.dialog-button.primary { border-color: var(--accent); background: var(--accent); color: #fff; }
.dialog-button.primary:hover { background: #c40500; }
.dialog-button:disabled { opacity: 0.55; cursor: wait; }
.dialog-button[hidden] { display: none; }
.refresh-dialog input:disabled { opacity: 0.55; }
#refresh-result:empty { display: none; }
.refresh-message { margin: 15px 0 0 !important; padding: 12px 13px; border-radius: 8px; font-size: 13px !important; }
.refresh-message.error { border: 1px solid #6e3533; background: #251415; color: #ffc5c0 !important; }
.refresh-message.success { border: 1px solid #285540; background: #10241b; color: #a6e4c2 !important; }
.refresh-message a { display: inline-block; margin-left: 5px; color: inherit; }

@media (max-width: 900px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
  .ledger dl { display: grid; grid-template-columns: 1fr 1fr; gap: 0 24px; }
  .ledger dl > div:nth-child(2) { border-top: 0; }
}
@media (max-width: 620px) {
  .shell { padding: 16px 16px 40px; }
  .page-head { padding: 22px 0 18px; align-items: flex-start; flex-direction: column; gap: 10px; }
  .panel { padding: 18px 16px; }
  .panel-head { flex-direction: column; gap: 16px; }
  .range { width: 100%; }
  .range a { flex: 1; }
  .figure-num { font-size: 44px; }
  .plot { height: 190px; margin-left: 32px; }
  .bars { gap: var(--gap, 3px); }
  .axis-y { left: -32px; width: 26px; }
  .axis-x { margin-left: 32px; }
  figcaption { margin-left: 0; }
  .topbar-meta .chip { padding: 4px 8px; font-size: 11px; }
  .topbar-meta { gap: 10px; }
  .refresh-dialog form { padding: 20px; }
  .dialog-actions { flex-direction: column-reverse; }
  .dialog-button { width: 100%; }
  .footer p { flex: 1 1 100%; }
  .footer nav { margin-left: 0; }
  .footer .version-indicator { margin-left: auto; }
  .ledger dl { grid-template-columns: 1fr; }
  .ledger dl > div:nth-child(2) { border-top: 1px solid var(--line); }
}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to analytics</a>
<div class="shell">
  <header class="topbar">
    <a class="brand" href="/configure" aria-label="F1 Live — open the configure page">
      <img src="/logo.png" alt="F1 Live" width="88" height="50" fetchpriority="high">
    </a>
    <div class="topbar-meta">
      <span class="chip">Analytics read-only</span>
      <button class="refresh-open" id="refresh-open" type="button">Force Refresh</button>
      <a href="/status">Addon status</a>
    </div>
  </header>

  <div class="page-head">
    <div>
      <h1>Analytics</h1>
      <p class="page-note">Trailing ${Number(days) || 30} days · UTC · updated ${esc(new Date(data.generatedAt).toISOString().replace('T', ' ').slice(0, 16))}</p>
    </div>
    <p class="page-note"><a href="/analytics.json?days=${Number(days) || 30}&amp;token=${encodeURIComponent(token)}">Open JSON API</a></p>
  </div>

  ${data.ok ? '' : `<div class="alert" role="alert"><strong>Analytics storage is unreachable.</strong>
    Check <code>TURSO_DATABASE_URL</code> and <code>TURSO_AUTH_TOKEN</code>, or read the server log. Counts below are empty until storage recovers.</div>`}

  <main id="main">
    <div class="grid">
      <section class="panel" aria-labelledby="active-title">
        <div class="panel-head">
          <div>
            <h2 id="active-title">Stream visitor days</h2>
            <p class="figure">
              <span class="figure-num">${num(stream.visitorDays)}</span>
              <span class="figure-unit">over the last ${Number(days) || 30} days</span>
            </p>
            ${hasStreams
    ? `<p class="delta ${changeClass}">${esc(deltaText(change, hasPrevious, windowDays))}</p>`
    : hasAny ? '<p class="delta flat">No playable stream has been returned yet</p>' : ''}
          </div>
          <nav class="range" aria-label="Time range">
            <a href="${rangeHref(7, token)}"${Number(days) === 7 ? ' aria-current="page"' : ''}>7 days</a>
            <a href="${rangeHref(30, token)}"${Number(days) === 30 ? ' aria-current="page"' : ''}>30 days</a>
            <a href="${rangeHref(90, token)}"${Number(days) === 90 ? ' aria-current="page"' : ''}>90 days</a>
          </nav>
        </div>

        ${!hasAny ? `<div class="empty">
          <h3>No visitors recorded yet</h3>
          <p>Open the addon once from Stremio, Nuvio, or AIOStreams. The first addon request creates today's data point; the dashboard updates on reload.</p>
          <a class="button" href="/configure">Open the configure page</a>
        </div>` : !hasStreams ? `<div class="empty">
          <h3>No stream pulls yet</h3>
          <p>${num(active.visitorDays)} visitor-days were recorded, but no stream list has returned a playable feed. The daily table below still shows both counts.</p>
          <a class="button" href="/configure">Open the configure page</a>
        </div>` : `<figure class="chart">
          <p class="sr-only" id="chart-keys">Select a bar, or focus the chart and use the arrow keys, to read each day's stream visitor count.</p>
          <div class="plot" role="group" aria-label="${esc(chartLabel)}" aria-describedby="chart-keys">
            <span class="gridline top" aria-hidden="true"></span>
            <span class="gridline mid" aria-hidden="true"></span>
            <span class="axis-y top" aria-hidden="true">${num(max)}</span>
            <span class="axis-y mid" aria-hidden="true">${num(Math.round(max / 2))}</span>
            <span class="axis-y zero" aria-hidden="true">0</span>
            <ol class="bars" style="--gap:${barGap}px">${bars}</ol>
            <div class="tip" id="bar-tip" role="tooltip" hidden>
              <span class="tip-day"></span><span class="tip-val"></span>
            </div>
          </div>
          <div class="axis-x" aria-hidden="true">
            <span>${esc(shortDay(series[0].date))}</span>
            <span>${esc(shortDay(series[Math.floor(series.length / 2)].date))}</span>
            <span>${esc(shortDay(series[series.length - 1].date))}</span>
          </div>
          <figcaption>Daily unique stream visitors. Select a bar for the exact count; the red bar is today. The daily table below also shows all addon visitors.</figcaption>
        </figure>`}

        ${!hasAny ? '' : `<details class="data">
          <summary>View daily numbers</summary>
          <table>
            <caption class="sr-only">Daily unique visitors and stream pulls</caption>
            <thead><tr><th scope="col">Day</th><th scope="col">All visitors</th><th scope="col">Stream pulls</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </details>`}
      </section>

      <aside class="panel ledger" aria-labelledby="window-title">
        <h2 id="window-title">Windows</h2>
        <dl>
          <div><dt>Today</dt><dd>${num(today.streamUniques)}</dd></div>
          <div><dt>Yesterday</dt><dd>${num(yesterday.streamUniques)}</dd></div>
          ${lastWeekRow}
          <div><dt>All addon visitors</dt><dd>${num(active.visitorDays)}</dd></div>
          <div><dt>Stream requests</dt><dd>${num(stream.requests)}</dd></div>
          ${emptyRow}
          <div><dt>Daily average</dt><dd>${esc(String(stream.average ?? 0))}</dd></div>
          ${peakRow}
        </dl>
        <p class="ledger-foot">
          The chart counts a person once per day when at least one playable feed was
          returned, so a window total is stream visitor-days, not distinct people.
          “All addon visitors” counts anyone who successfully reached the addon.
          Identities are one-way hashes scoped to a single UTC day; hashes are purged
          after 40 days. Storage: ${storageNote}.
        </p>
      </aside>
    </div>
  </main>

  <footer class="footer">
    <p>Daily-only hashes. No raw addresses stored. Counts are aggregate; this page cannot identify a visitor.</p>
    <nav aria-label="Footer">
      <a href="/configure">Configure</a>
      <a href="/status">Status</a>
    </nav>
    ${versionFooter(version)}
  </footer>
</div>
<dialog class="refresh-dialog" id="refresh-dialog" aria-labelledby="refresh-title" aria-describedby="refresh-desc">
  <form id="refresh-form" method="dialog" novalidate>
    <h2 id="refresh-title">Force a harvest refresh</h2>
    <p id="refresh-desc">Start a new portal scan now. Enter the harvest admin token, which is different from the analytics token. It is used once and never stored.</p>
    <label for="refresh-token">Harvest admin token</label>
    <input id="refresh-token" name="adminToken" type="password" autocomplete="off" spellcheck="false" required>
    <p class="token-note">This is the value of <code>F1_ADMIN_TOKEN</code>, not your analytics token.</p>
    <div id="refresh-result" aria-live="polite" aria-atomic="true"></div>
    <div class="dialog-actions">
      <button class="dialog-button" id="refresh-cancel" type="button">Cancel</button>
      <button class="dialog-button primary" id="refresh-submit" type="submit">Start Harvest</button>
      <button class="dialog-button primary" id="refresh-done" type="button" hidden>Done</button>
    </div>
  </form>
</dialog>
<script type="module" src="/ui/harvest-refresh.js"></script>
<script>
(() => {
  const plot = document.querySelector('.plot');
  const bars = plot && plot.querySelector('.bars');
  const tip = plot && plot.querySelector('.tip');
  if (!plot || !bars || !tip) return;

  const dayEl = tip.querySelector('.tip-day');
  const valEl = tip.querySelector('.tip-val');
  const hits = Array.from(bars.querySelectorAll('.bar-hit'));
  const numberFmt = new Intl.NumberFormat('en-US');
  let active = null;

  function place(hit) {
    const plotRect = plot.getBoundingClientRect();
    const hitRect = hit.getBoundingClientRect();
    const barRect = hit.querySelector('.bar').getBoundingClientRect();

    const count = Number(hit.dataset.visitors) || 0;
    dayEl.textContent = hit.dataset.day;
    valEl.textContent = numberFmt.format(count) + (count === 1 ? ' visitor' : ' visitors');
    tip.hidden = false;

    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const centre = hitRect.left - plotRect.left + hitRect.width / 2;
    const left = Math.min(Math.max(centre, width / 2 + 1), plotRect.width - width / 2 - 1);
    const top = barRect.top - plotRect.top;

    // Tall bars leave no room above the plot, so the tooltip flips below its top.
    tip.style.transform = top >= height + 10 ? 'translate(-50%, -100%)' : 'translate(-50%, 0)';
    tip.style.top = (top >= height + 10 ? top - 8 : top + 8) + 'px';
    tip.style.left = left + 'px';
  }

  function show(hit) {
    active = hit;
    for (const h of hits) h.classList.toggle('is-active', h === hit);
    bars.classList.add('has-active');
    place(hit);
  }

  function hide() {
    active = null;
    tip.hidden = true;
    bars.classList.remove('has-active');
    for (const h of hits) h.classList.remove('is-active');
  }

  bars.addEventListener('pointerover', (event) => {
    const hit = event.target.closest('.bar-hit');
    if (hit) show(hit);
  });
  bars.addEventListener('pointerdown', (event) => {
    const hit = event.target.closest('.bar-hit');
    if (hit) show(hit);
  });
  bars.addEventListener('pointerleave', () => {
    if (!bars.contains(document.activeElement)) hide();
  });
  bars.addEventListener('focusin', (event) => {
    const hit = event.target.closest('.bar-hit');
    if (hit) show(hit);
  });
  bars.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (!bars.contains(document.activeElement)) hide();
    });
  });
  bars.addEventListener('keydown', (event) => {
    const index = hits.indexOf(document.activeElement);
    if (index < 0) return;

    let next = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = hits[Math.min(index + 1, hits.length - 1)];
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = hits[Math.max(index - 1, 0)];
    } else if (event.key === 'Home') {
      next = hits[0];
    } else if (event.key === 'End') {
      next = hits[hits.length - 1];
    } else if (event.key === 'Escape') {
      hide();
      return;
    }
    if (!next) return;

    event.preventDefault();
    for (const h of hits) h.tabIndex = h === next ? 0 : -1;
    next.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!bars.contains(event.target)) hide();
  });
})();
</script>
</body>
</html>`;
}
