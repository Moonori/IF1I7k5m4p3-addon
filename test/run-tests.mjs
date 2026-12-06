// Test suite: run with `node test/run-tests.mjs`. Uses only the Node stdlib.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE_PORT = 45991;
const AUTO_FIXTURE_PORT = 45992;
const PORT = 45990;
const AUTO_PORT = 45993;
const DIVERSITY_FIXTURE_PORT = 45996;
const DIVERSITY_PORT = 45997;
const LEGACY_PORT = 45999;
const TMP = path.join(os.tmpdir(), 'f1-addon-tests');
fs.mkdirSync(TMP, { recursive: true });

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

let passed = 0, failed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ok  ${name}`); })
    .catch((e) => { failed++; console.error(`FAIL  ${name}\n      ${e.stack || e.message}`); });
}

// ── unit: matching ──
const {
  matchesKeywords, tagsOf, likelyEnglish, languageOf, epgScore, epgLooksLikeF1,
  isF1Channel, channelPriority, probeStream,
} = await import('../src/matching.js');
const { parseM3U, parseXMLTV } = await import('../src/sources/m3u.js');
const { encodeConfig, parseConfig } = await import('../src/config.js');
const { parseScoreboard } = await import('../src/espn.js');
const { parseCsvLine, parsePortalCsv, portalFromRow } = await import('../src/catalog/cloudvault.js');
const {
  extractPortals, decodeXmlEntities, isPasteSite, fetchPaste,
} = await import('../src/catalog/reddit.js');
const format = await import('../src/format.js');
const { buildStream } = format;
const { findSessionStreams } = await import('../src/session-streams.js');
const portals = await import('../src/portals.js');
const { encryptState, decryptState, connectionLimit } = await import('../src/harvester.js');
const { redactPath } = await import('../src/redact.js');
const {
  visitorHash, summarise, buildSeries, changePct, utcDay, shiftDay,
} = await import('../src/analytics.js');

await test('keyword match: word-boundary for short keywords', () => {
  assert.ok(matchesKeywords('Sky Sports F1 HD'));
  assert.ok(matchesKeywords('F1 TV Pro'));
  assert.ok(matchesKeywords('F1 2023 Game'));
  assert.ok(!matchesKeywords('F2 Championship'));
});
await test('keyword match: exclusions beat keywords', () => {
  assert.ok(!matchesKeywords('F1 MotoGP Highlights', undefined, ['motogp']));
});
await test('keyword match: rejects non-F1 channels', () => {
  assert.ok(!matchesKeywords('CNN International'));
  assert.ok(!matchesKeywords('Cartoon Network'));
  assert.ok(matchesKeywords('beIN Sports F1'));
  assert.ok(matchesKeywords('Sky Sports F1'));
});
await test('F1 channel filter rejects other motorsports', () => {
  assert.ok(isF1Channel('EN: Sky Sports F1 HD'));
  assert.ok(isF1Channel('F1 TV PRO LIVE'));
  assert.ok(!isF1Channel('MotoGP Racing'));
  assert.ok(!isF1Channel('NASCAR Cup Series'));
  assert.ok(!isF1Channel('Formula 2 Championship'));
  assert.ok(!isF1Channel('CNN International'));
});
await test('liveness: probeStream separates busy, dead and alive', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/busy') {
      res.statusCode = 401;
      res.end('busy');
      return;
    }
    if (req.url === '/busy429') {
      res.statusCode = 429;
      res.end('busy');
      return;
    }
    if (req.url === '/dead') {
      res.statusCode = 404;
      res.end('missing');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await probeStream(`${base}/busy`)).state, 'busy',
      'HTTP 401 means the account is busy, not that the stream is dead');
    assert.equal((await probeStream(`${base}/busy429`)).state, 'busy',
      'HTTP 429 is also a busy account, not a dead stream');
    assert.equal((await probeStream(`${base}/dead`)).state, 'dead');
    assert.equal((await probeStream(`${base}/live`)).state, 'alive');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('playback health: HLS needs a segment, TS works, TTL is 3 hours', async () => {
  const { probePlayback, isRecentlyVerified } = await import('../src/playback-health.js');
  const server = http.createServer((req, res) => {
    if (req.url === '/good.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/good.ts\n');
      return;
    }
    if (req.url === '/bad.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/busy.ts\n');
      return;
    }
    if (req.url === '/busy.ts') {
      res.statusCode = 401;
      res.end('busy');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await probePlayback(`${base}/good.m3u8`),
      { state: 'alive', status: 200, detail: 'hls-segment-ok' });
    assert.deepEqual(await probePlayback(`${base}/bad.m3u8`),
      { state: 'busy', status: 401, detail: 'http-401' });
    assert.deepEqual(await probePlayback(`${base}/raw.ts`),
      { state: 'alive', status: 200, detail: 'ts-ok' });
    const now = Date.now();
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - 5 * 60e3 }, now), true);
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - 31 * 60e3 }, now), true,
      'a 31-minute-old pass is still inside the 3-hour window');
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - (3 * 3600e3 + 1) }, now), false,
      'a pass older than 3 hours is expired');
    assert.equal(isRecentlyVerified({ alive: null, probedAt: now - 5 * 60e3 }, now), false);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: batches, busy states, and serial per-account probes', async () => {
  const harvestFile = path.join(TMP, 'harvest-rolling.json');
  const active = new Map();
  const maxActive = new Map();
  const server = http.createServer((req, res) => {
    const m = /^\/live\/([^/]+)\/\d+\.ts$/.exec(req.url);
    if (m) {
      const account = m[1];
      active.set(account, (active.get(account) ?? 0) + 1);
      maxActive.set(account, Math.max(maxActive.get(account) ?? 0, active.get(account)));
      setTimeout(() => {
        res.setHeader('content-type', 'video/mp2t');
        res.end(tsBytes());
        active.set(account, active.get(account) - 1);
      }, 40);
      return;
    }
    if (req.url === '/busy.ts') {
      res.statusCode = 401;
      res.end('busy');
      return;
    }
    res.statusCode = 404;
    res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = (account, n, alive = null) => ({
    id: `${account}-${n}`, name: `Sky Sports F1 ${n}`, source: 'auto', alive, probedAt: null,
    url: `${base}/live/${account}/${n}.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: account, maxConnections: '1' }, streamId: n,
  });
  const busyHit = {
    ...hit('alpha', 8),
    url: `${base}/busy.ts`,
  };
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: Date.now(), stats: {}, portals: [],
    hits: [hit('alpha', 1), hit('alpha', 2), hit('alpha', 3), hit('alpha', 4), hit('beta', 5), hit('beta', 6), hit('beta', 7), busyHit],
  }), 'utf8');
  const script = `
    import { startRollingValidation } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'rolling-validation.js')).href)};
    import { getHits, decryptState } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'harvester.js')).href)};
    import fs from 'node:fs';
    const first = startRollingValidation();
    const second = startRollingValidation();
    await Promise.all([first, second]);
    const afterFirst = getHits().map((h) => ({ url: h.url, alive: h.alive, probedAt: h.probedAt, detail: h.detail }));
    await startRollingValidation();
    const afterSecond = getHits().map((h) => ({ url: h.url, alive: h.alive, probedAt: h.probedAt, detail: h.detail }));
    await startRollingValidation();
    const afterThird = getHits().map((h) => ({ url: h.url, alive: h.alive, probedAt: h.probedAt, detail: h.detail }));
    const persisted = decryptState(fs.readFileSync(${JSON.stringify(harvestFile)}, 'utf8'));
    process.stdout.write(JSON.stringify({ afterFirst, afterSecond, afterThird, persisted: persisted.hits.map((h) => ({ url: h.url, alive: h.alive, probedAt: h.probedAt, detail: h.detail })), samePromise: first === second }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    const { afterFirst, afterSecond, afterThird, persisted, samePromise } = JSON.parse(stdout);
    assert.equal(samePromise, true, 'a running validation must be shared, not duplicated');
    assert.equal(afterFirst.filter((h) => h.alive === true).length, 4,
      'two feeds per account must be checked in the first rolling batch');
    assert.equal(afterFirst.filter((h) => h.alive === null).length, 4,
      'feeds outside the first batch stay unknown');
    assert.equal(afterSecond.filter((h) => h.alive === true).length, 7,
      'the second rolling batch completes this small full pass');
    assert.equal(afterThird.filter((h) => h.detail === 'busy').length, 1,
      'a 401 is retained as busy, not dead');
    assert.ok(afterThird.every((h) => h.probedAt > 0 && h.detail), 'health detail and timestamp are persisted');
    assert.deepEqual(persisted, afterThird, 'the persisted state file contains the same health records');
    assert.equal(maxActive.get('alpha'), 1, 'alpha feeds must be probed sequentially');
    assert.equal(maxActive.get('beta'), 1, 'beta feeds must be probed sequentially');
  } finally {
    child.kill();
    await new Promise((r) => server.close(r));
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});
await test('user health: M3U/Xtream candidates are validated and cached separately', async () => {
  const { applyUserHealth, validateUserCandidates } = await import('../src/rolling-validation.js');
  const { isRecentlyVerified } = await import('../src/playback-health.js');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    setTimeout(() => {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
    }, 40);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidate = { name: 'Sky Sports F1', source: 'M3U', url: `${base}/user.ts`, alive: null, probedAt: null };
  try {
    const first = applyUserHealth([{ ...candidate }]);
    assert.equal(first[0].alive, null, 'an unchecked user feed starts unknown');
    assert.equal(isRecentlyVerified(first[0]), false, 'unknown user health is not verified');
    await new Promise((r) => setTimeout(r, 140));
    const second = applyUserHealth([{ ...candidate }]);
    assert.equal(second[0].alive, true, 'background validation updates the next request');
    assert.ok(second[0].probedAt > 0, 'the cache stores the verification time');
    assert.equal(second[0].detail, 'ts-ok');
    assert.equal(isRecentlyVerified(second[0]), true, 'a recent pass counts as verified');
    const before = requests;
    const auto = { name: 'Sky Sports F1', source: 'Auto', url: `${base}/auto.ts`, alive: null, probedAt: null };
    applyUserHealth([auto]);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(requests, before, 'auto harvest feeds are not sent through the user-health cache');
    await validateUserCandidates([{ ...candidate, alive: null, probedAt: null }]);
    const fresh = applyUserHealth([{ ...candidate }]);
    assert.ok(isRecentlyVerified(fresh[0]), 'explicit validation also populates the user cache');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('verified only: plain keeps fresh feeds and All Sources shows health', async () => {
  const harvestFile = path.join(TMP, 'harvest-verified-only.json');
  const now = Date.now();
  const hit = (id, alive, probedAt, detail) => ({
    id, name: `Sky Sports F1 ${id}`, source: 'auto', alive, probedAt, detail,
    url: `http://127.0.0.1:1/live/u/p/${id}.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: 'http://127.0.0.1:1', username: 'u', maxConnections: '1' }, streamId: id,
  });
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: now, stats: {}, portals: [],
    hits: [
      hit('fresh', true, now - 5 * 60e3, 'ts-ok'),
      hit('stale', true, now - 4 * 3600e3, 'ts-ok'),
      hit('unknown', null, null, null),
      hit('dead', false, now - 60e3, 'http-404'),
    ],
  }), 'utf8');
  const script = `
    import { findSessionStreams } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'session-streams.js')).href)};
    const session = { shortName:'Abu Dhabi GP', raceName:'Abu Dhabi Grand Prix', circuit:'Yas Marina Circuit', label:'Race', type:'Race', start:new Date(Date.now()-3600e3), end:new Date(Date.now()+3600e3) };
    const cfg = { autoDiscover:true, englishOnly:false, probe:false, epg:false, maxStreams:20, firstRunWaitMs:0 };
    const plain = await findSessionStreams(cfg, session, { fast:true });
    const all = await findSessionStreams(cfg, session, { fast:true, allSources:true });
    process.stdout.write(JSON.stringify({ plain, all }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    const { plain, all } = JSON.parse(stdout);
    const plainReal = plain.filter((s) => s.url);
    assert.equal(plainReal.length, 1, 'plain keeps only the recent detailed pass');
    assert.match(plainReal[0].name, /fresh/);
    assert.match(plainReal[0].description, /HD · English · LIVE\n✔️ \(\d{2}:\d{2}\) · Source: 127\.0\.0\.1/);
    const allReal = all.filter((s) => s.url);
    assert.equal(allReal.length, 3, 'All Sources keeps fresh, stale, and unknown backups');
    assert.match(allReal.find((s) => s.name.includes('stale')).description, /unverified · Source: 127\.0\.0\.1/);
    assert.match(allReal.find((s) => s.name.includes('unknown')).description, /unverified · Source: 127\.0\.0\.1/);
    assert.equal(all[0].name, '📊 Stream Stats');
    assert.equal(all[0].url, undefined);
    assert.equal(all[1].name, 'Playback Tip');
    assert.equal(all[1].externalUrl, 'https://www.videolan.org/vlc/');
    assert.equal(all[1].url, undefined);
  } finally {
    child.kill();
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});
await test('verified only: no recent passes returns a status-only list', async () => {
  const harvestFile = path.join(TMP, 'harvest-no-verified.json');
  const now = Date.now();
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: now, stats: {}, portals: [],
    hits: [{
      id: 'stale', name: 'Sky Sports F1', source: 'auto', alive: true, probedAt: now - 4 * 3600e3,
      detail: 'ts-ok', url: 'http://127.0.0.1:1/1.ts', lang: 'en', quality: 'HD', priority: 100,
      portal: { url: 'http://127.0.0.1:1', username: 'u', maxConnections: '1' }, streamId: 1,
    }],
  }), 'utf8');
  const script = `
    import { findSessionStreams } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'session-streams.js')).href)};
    const session = { shortName:'Abu Dhabi GP', raceName:'Abu Dhabi Grand Prix', circuit:'Yas Marina Circuit', label:'Race', type:'Race', start:new Date(Date.now()-3600e3), end:new Date(Date.now()+3600e3) };
    const cfg = { autoDiscover:true, englishOnly:false, probe:false, epg:false, maxStreams:20, firstRunWaitMs:0 };
    process.stdout.write(JSON.stringify(await findSessionStreams(cfg, session, { fast:true })));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    const streams = JSON.parse(stdout);
    assert.equal(streams.length, 2, 'no recent pass means stats plus the VLC tip');
    assert.equal(streams[0].name, '📊 Stream Stats');
    assert.equal(streams[1].name, 'Playback Tip');
    assert.equal(streams[1].externalUrl, 'https://www.videolan.org/vlc/');
    assert.match(streams[0].description, /No verified streams/);
    assert.equal(streams[0].url, undefined);
    assert.equal(streams[1].url, undefined);
  } finally {
    child.kill();
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});
await test('playback health: extensionless HLS, master playlists, and strict TS evidence', async () => {
  const { probePlayback, isRecentlyVerified } = await import('../src/playback-health.js');
  const server = http.createServer((req, res) => {
    if (req.url === '/master.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n/media.m3u8\n');
      return;
    }
    if (req.url === '/media.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
      return;
    }
    if (req.url === '/playlist-only') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/missing.ts\n');
      return;
    }
    if (req.url === '/missing.ts') {
      res.statusCode = 404;
      res.end('missing');
      return;
    }
    if (req.url === '/not-ts') {
      res.setHeader('content-type', 'video/mp4');
      res.end(Buffer.from('not mpeg ts packets'));
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await probePlayback(`${base}/master.m3u8`),
      { state: 'alive', status: 200, detail: 'hls-segment-ok' });
    assert.deepEqual(await probePlayback(`${base}/playlist-only`),
      { state: 'dead', status: 404, detail: 'http-404' });
    assert.deepEqual(await probePlayback(`${base}/not-ts`),
      { state: 'unknown', status: 200, detail: 'bad-ts' });
    assert.equal(isRecentlyVerified({ alive: true, probedAt: Date.now() + 60e3 }), false,
      'a future timestamp is not a valid recent pass');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: dead and busy retries respect their backoff windows', async () => {
  const { isDueForValidation } = await import('../src/rolling-validation.js');
  const now = Date.now();
  assert.equal(isDueForValidation({ alive: false, probedAt: now - 5 * 60e3, detail: 'http-404' }, now), false,
    'a dead feed is not retried inside 15 minutes');
  assert.equal(isDueForValidation({ alive: false, probedAt: now - 16 * 60e3, detail: 'http-404' }, now), true,
    'a dead feed is retried after 15 minutes');
  assert.equal(isDueForValidation({ alive: null, probedAt: now - 4 * 60e3, detail: 'busy' }, now), false,
    'a busy feed is not retried inside 5 minutes');
  assert.equal(isDueForValidation({ alive: null, probedAt: now - 6 * 60e3, detail: 'busy' }, now), true,
    'a busy feed is retried after 5 minutes');
  assert.equal(isDueForValidation({ alive: true, probedAt: now - 5 * 60e3, detail: 'ts-ok' }, now), false,
    'a recent pass is not retried');
  assert.equal(isDueForValidation({ alive: null, probedAt: null, detail: null }, now), true,
    'an unknown feed is always eligible');
});
await test('harvest merge: unprobed siblings keep recent rolling health', async () => {
  const { probePortal } = await import('../src/harvester.js');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.statusCode = 401;
    res.end('busy');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const recent = Date.now() - 5 * 60e3;
  const previousAlive = new Map([
    [`${base}/busy.ts`, { alive: true, probedAt: recent, detail: 'ts-ok' }],
    [`${base}/live/u/p/2.ts`, { alive: true, probedAt: recent, detail: 'ts-ok' }],
    [`${base}/live/u/p/3.ts`, { alive: null, probedAt: recent, detail: 'busy' }],
  ]);
  const hits = [
    { url: `${base}/busy.ts`, alive: null, probedAt: null },
    { url: `${base}/live/u/p/2.ts`, alive: null, probedAt: null },
    { url: `${base}/live/u/p/3.ts`, alive: null, probedAt: null },
  ];
  try {
    const out = await probePortal({ url: base, username: 'u', maxConnections: '1' }, hits, previousAlive);
    assert.equal(out[0].alive, true, 'a busy probe must not erase a recent detailed pass');
    assert.equal(out[0].probedAt, recent, 'the busy result keeps the original verification time');
    assert.equal(out[0].detail, 'ts-ok', 'the busy result keeps the detailed evidence');
    assert.equal(out[1].alive, true, 'a recent detailed pass is not erased by a later harvest');
    assert.equal(out[1].probedAt, recent, 'the original verification timestamp survives');
    assert.equal(out[1].detail, 'ts-ok', 'the detailed evidence survives');
    assert.equal(out[2].detail, 'busy', 'a recent busy result survives too');
    assert.equal(out[2].alive, null, 'busy remains unknown rather than dead');
    assert.equal(requests, 1, 'recent passes are skipped, while the unknown busy feed is retried');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('user health: overlapping requests share probes and respect backoff', async () => {
  const { applyUserHealth } = await import('../src/rolling-validation.js');
  let active = 0;
  let maxActive = 0;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      active -= 1;
    }, 60);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidate = { name: 'Sky Sports F1', source: 'M3U', url: `${base}/user.ts`, alive: null, probedAt: null };
  try {
    applyUserHealth([candidate]);
    applyUserHealth([{ ...candidate }]);
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(requests, 1, 'overlapping plain requests must share one probe');
    assert.equal(maxActive, 1, 'one account is never probed concurrently');
    const cached = applyUserHealth([{ ...candidate }]);
    assert.equal(cached[0].alive, true, 'the second caller sees the completed pass');
    const before = requests;
    applyUserHealth([{
      name: 'Sky Sports F1', source: 'M3U', url: `${base}/dead.ts`,
      alive: false, probedAt: Date.now(), detail: 'http-404',
    }]);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(requests, before, 'a dead feed is not retried inside 15 minutes');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: a harvest during a run cannot orphan health updates', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { getHits } = await import('../src/harvester.js');
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
    }, 60);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = {
    id: 'old', name: 'Sky Sports F1', source: 'auto', alive: null, probedAt: null,
    url: `${base}/old.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'u', maxConnections: '1' }, streamId: 1,
  };
  const replacement = {
    id: 'new', name: 'Sky Sports F1', source: 'auto', alive: null, probedAt: null,
    url: hit.url, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'u', maxConnections: '1' }, streamId: 2,
  };
  try {
    const hits = getHits();
    hits.splice(0, hits.length, hit);
    const first = startRollingValidation();
    hits.splice(0, hits.length, replacement);
    await first;
    assert.equal(replacement.alive, true,
      'a result is applied to the current hit object, not a detached pre-harvest object');
    assert.ok(replacement.probedAt > 0, 'the current hit gets a verification timestamp');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('playback health: extensionless master variants and oversized playlists', async () => {
  const { probePlayback } = await import('../src/playback-health.js');
  const server = http.createServer((req, res) => {
    if (req.url === '/master-noext.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n/media\n');
      return;
    }
    if (req.url === '/media') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
      return;
    }
    if (req.url === '/big.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n${'x'.repeat(1024 * 1024 + 100)}`);
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await probePlayback(`${base}/master-noext.m3u8`),
      { state: 'alive', status: 200, detail: 'hls-segment-ok' });
    assert.deepEqual(await probePlayback(`${base}/big.m3u8`),
      { state: 'unknown', status: 200, detail: 'bad-playlist' });
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('user health: disjoint accounts share the global two-worker pool and merge pending URLs', async () => {
  const { validateUserCandidates } = await import('../src/rolling-validation.js');
  let active = 0;
  let maxActive = 0;
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    active += 1;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      active -= 1;
    }, 50);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidate = (account, id) => ({
    name: `Sky Sports F1 ${id}`, source: 'M3U', m3uUrl: `http://${account}.test/list.m3u`,
    url: `${base}/${account}/${id}.ts`, alive: null, probedAt: null,
  });
  try {
    const first = validateUserCandidates([candidate('alpha', 1)]);
    const second = validateUserCandidates([candidate('beta', 2)]);
    await Promise.all([first, second]);
    assert.ok(maxActive <= 2, `global probe concurrency must not exceed two accounts, got ${maxActive}`);
    const third = validateUserCandidates([candidate('alpha', 1)]);
    const fourth = validateUserCandidates([candidate('alpha', 3)]);
    await Promise.all([third, fourth]);
    const unique = new Set(requests);
    assert.equal(unique.size, 3, 'pending URLs are merged rather than probed twice');
    assert.ok(requests.some((url) => url.endsWith('/alpha/3.ts')), 'a URL added during an active run is not dropped');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: full pass uses total account hits for batch sizing', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { getHits } = await import('../src/harvester.js');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hits = Array.from({ length: 15 }, (_, i) => ({
    id: `h${i}`, name: `Sky Sports F1 ${i}`, source: 'auto', alive: null, probedAt: null,
    url: `${base}/live/u/p/${i}.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'u', maxConnections: '1' }, streamId: i,
  }));
  try {
    getHits().splice(0, getHits().length, ...hits);
    await startRollingValidation();
    const checked = getHits().filter((h) => h.probedAt > 0).length;
    assert.equal(checked, 3, '15 feeds means three feeds in the first batch, not two');
    for (let i = 0; i < 4; i += 1) await startRollingValidation();
    assert.equal(getHits().filter((h) => h.alive === true).length, 15,
      'a full rolling pass completes within five cycles');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('tagsOf parses name tags', () => {
  assert.deepEqual(tagsOf('EN: Sky Sports F1 HD'), { number: null, lang: 'EN', quality: 'HD' });
  assert.deepEqual(tagsOf('beIN SPORTS 2 AR FHD'), { number: '2', lang: 'AR', quality: 'FHD' });
});
await test('channelKey collapses quality markers and language tags', () => {
  const keys = [
    'F1 TV - Race Feed',
    'F1 TV - Race Feed ¹⁰⁸⁰ᵖ (ENG)',
    'F1 TV - Race Feed ¹⁰⁸⁰ᵖ ʰᵉᵛᶜ (ENG)',
    'F1TV: Race Feed 4K (English)',
  ].map((name) => format.channelKey(name));
  assert.deepEqual([...new Set(keys)], ['f1 tv race feed'],
    `quality/language variants must share one channel key: ${keys.join(' | ')}`);
  assert.notEqual(format.channelKey('F1 TV - Data Feed'), format.channelKey('F1 TV - Race Feed'));
  assert.equal(format.channelKey('Sky Sports F1 (ENG) FHD'), format.channelKey('Sky Sports F1 FHD'),
    'a language tag before the quality suffix must not create a duplicate');
  assert.notEqual(format.channelKey('Sky Sports F1 (UK)'), format.channelKey('Sky Sports F1 (US)'),
    'region feeds must stay distinct');
  assert.notEqual(format.channelKey('Sky Sports F1 ²'), format.channelKey('Sky Sports F1 ³'),
    'standalone numeric variants must stay distinct');
  assert.ok(!format.displayName('F1 TV: Race Channel ¹⁰⁸⁰ᵖ (ENG)').includes('  '),
    'removing quality modifiers must not leave double spaces');
});
await test('likelyEnglish: explicit tags and broadcasters', () => {
  assert.ok(likelyEnglish('EN: Sky Sports F1 HD'));
  assert.ok(!likelyEnglish('beIN SPORTS 2 AR FHD'));
  assert.ok(likelyEnglish('Sky Sports F1 HD'));
  assert.ok(likelyEnglish('SKY SPORT F1 FHD'));
  assert.ok(likelyEnglish('F1 TV PRO LIVE'));
  assert.ok(likelyEnglish('x', 'en'));
  assert.ok(!likelyEnglish('x', 'ar'));
  assert.equal(languageOf('DAZN F1 HD'), 'unknown');
  assert.equal(languageOf('ES: DAZN F1 HD'), 'other');
});
await test('channelPriority ranks Sky/F1 TV above generic', () => {
  assert.ok(channelPriority('EN: Sky Sports F1 HD') > channelPriority('F1 Channel'));
  assert.ok(channelPriority('F1 TV PRO LIVE') > channelPriority('F1 Channel'));
});
const SESSION = { shortName: 'Qatar Grand Prix', raceName: 'Qatar Grand Prix', circuit: 'Lusail International Circuit', label: 'Race', type: 'Race', start: new Date('2026-12-06T13:00:00Z'), end: new Date('2026-12-06T15:30:00Z') };
await test('epgScore: guide naming race inside window scores', () => {
  const p = { title: 'Formula 1: Qatar Grand Prix Race', desc: 'Live coverage from Lusail', start: new Date('2026-12-06T12:30:00Z'), stop: new Date('2026-12-06T16:00:00Z') };
  assert.ok(epgScore(p, SESSION) >= 2);
  assert.ok(epgLooksLikeF1(p));
});
await test('epgScore: wrong programme scores 0', () => {
  const p = { title: 'Premier League Match of the Day', desc: '', start: new Date('2026-12-06T13:00:00Z'), stop: new Date('2026-12-06T15:00:00Z') };
  assert.equal(epgScore(p, SESSION), 0);
  assert.ok(!epgLooksLikeF1(p));
});
await test('epgScore: outside window scores 0', () => {
  const p = { title: 'Qatar Grand Prix Race', desc: '', start: new Date('2026-12-05T13:00:00Z'), stop: new Date('2026-12-05T15:00:00Z') };
  assert.equal(epgScore(p, SESSION), 0);
});

// ── unit: analytics + redaction ──
await test('http request logging is opt-in', async () => {
  const { httpLogEnabled } = await import('../src/log.js');
  const previous = process.env.F1_HTTP_LOG;
  try {
    delete process.env.F1_HTTP_LOG;
    assert.equal(httpLogEnabled(), false, 'request logs are off by default');
    process.env.F1_HTTP_LOG = '1';
    assert.equal(httpLogEnabled(), true, 'F1_HTTP_LOG=1 enables request logs');
    process.env.F1_HTTP_LOG = '0';
    assert.equal(httpLogEnabled(), false, 'F1_HTTP_LOG=0 disables request logs');
  } finally {
    if (previous === undefined) delete process.env.F1_HTTP_LOG;
    else process.env.F1_HTTP_LOG = previous;
  }
});
await test('playback tip: VLC dummy row follows Stream Stats and never plays', async () => {
  const { buildVlcStream } = await import('../src/format.js');
  const tip = buildVlcStream();
  assert.equal(tip.name, 'Playback Tip');
  assert.equal(tip.externalUrl, 'https://www.videolan.org/vlc/');
  assert.equal(tip.url, undefined, 'the VLC tip is not a playable stream');
  assert.equal(tip.title, undefined, 'the VLC tip must not send title');
  assert.equal(tip.behaviorHints, undefined, 'the VLC tip must not send behaviorHints');
  assert.match(tip.description, /consistency.*VLC/i);
});
await test('redactPath: hides the config segment and credentials', () => {
  const cfg = Buffer.from(JSON.stringify({
    xtreamUser: 'leak-user', xtreamPass: 'leak-pass', xtreamUrl: 'http://portal.example:8080',
  }), 'utf8').toString('base64url');
  assert.equal(
    redactPath(`/${cfg}/manifest.json`),
    '/<config:redacted>/manifest.json',
  );
  assert.equal(redactPath('/catalog/movie/f1.json'), '/catalog/movie/f1.json');
  assert.equal(redactPath('/manifest.json'), '/manifest.json');
  assert.equal(
    redactPath('/analytics.json?token=secret-value&days=30'),
    '/analytics.json?token=<redacted>&days=30',
  );
  assert.equal(
    redactPath('/admin/refresh?token=abc'),
    '/admin/refresh?token=<redacted>',
  );
});
await test('visitor hashes are day-scoped and stable within a day', () => {
  const a = visitorHash('2026-12-02', '203.0.113.7', 'test-salt');
  assert.equal(a, visitorHash('2026-12-02', '203.0.113.7', 'test-salt'));
  assert.notEqual(a, visitorHash('2026-12-03', '203.0.113.7', 'test-salt'));
  assert.notEqual(a, visitorHash('2026-12-02', '203.0.113.8', 'test-salt'));
  assert.equal(a.length, 43);
  assert.ok(!a.includes('203'));
});
await test('summarise: rolling window, previous window, peak, stream split', () => {
  const rows = [
    { day: '2026-12-02', uniques: 3 },
    { day: '2026-12-01', uniques: 2 },
    { day: '2026-11-03', uniques: 1 },
    { day: '2026-11-02', uniques: 4 },
    { day: '2026-10-01', uniques: 99 },
  ];
  const streamRows = [
    { day: '2026-12-02', uniques: 2, requests: 3, empty: 1 },
    { day: '2026-12-01', uniques: 1, requests: 2, empty: 0 },
    { day: '2026-11-02', uniques: 3, requests: 4, empty: 0 },
  ];
  const s = summarise(rows, { days: 30, today: '2026-12-02' }, streamRows);
  assert.equal(s.active.visitorDays, 6, 'three days inside the trailing 30-day window');
  assert.equal(s.active.previous, 4, 'the previous 30-day window');
  assert.equal(s.active.changePct, 50);
  assert.equal(s.active.peak.uniques, 3);
  assert.equal(s.active.peak.date, '2026-12-02');
  assert.equal(s.stream.visitorDays, 3);
  assert.equal(s.stream.previous, 3);
  assert.equal(s.stream.changePct, 0);
  assert.equal(s.stream.requests, 5);
  assert.equal(s.stream.empty, 1);
  assert.equal(s.stream.emptyPct, 20);
  assert.equal(s.today.uniques, 3);
  assert.equal(s.today.streamUniques, 2);
  assert.equal(s.yesterday.uniques, 2);
  assert.equal(s.yesterday.streamUniques, 1);
  assert.equal(s.series.length, 30);
  assert.equal(s.series[0].date, '2026-11-03');
  assert.equal(s.series[1].uniques, 0, 'idle days stay in the series as zero');
  assert.equal(s.series[1].streamUniques, 0);
  assert.equal(s.series.at(-1).date, '2026-12-02');
  assert.equal(s.series.at(-1).streamUniques, 2);
});
await test('analytics helpers: day math and empty comparisons', () => {
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(utcDay(Date.parse('2026-12-02T23:59:00Z')), '2026-12-02');
  assert.equal(buildSeries([], '2026-12-01', '2026-12-02').length, 2);
  assert.equal(changePct(5, 0), null);
  assert.equal(changePct(0, 4), -100);
});

await test('analytics page: touch copy, visible read-only status, terminal refresh action', async () => {
  const { analyticsPage } = await import('../src/dashboard.js');
  const series = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 4) + index * 86400000).toISOString().slice(0, 10);
    return { date, uniques: 3, streamUniques: index % 5 };
  });
  const data = {
    ok: true,
    generatedAt: '2026-12-03T12:00:00.000Z',
    storage: 'libSQL',
    series,
    active: { visitorDays: 60 },
    stream: {
      visitorDays: 42, requests: 21, empty: 2, emptyPct: 9.5,
      previous: 30, changePct: 40, peak: { date: series[20].date, uniques: 4 },
    },
    today: { uniques: 3, streamUniques: 4 },
    yesterday: { uniques: 2, streamUniques: 1 },
  };
  const html = analyticsPage({ data, token: 'test-token', days: 30, version: '0.6.0' });
  assert.match(html, /Select a bar/);
  assert.ok(!html.includes('Hover a bar'), 'chart copy must work for touch, not hover');
  assert.match(html, /Analytics read-only/);
  assert.ok(!html.includes('.topbar-meta .chip { display: none; }'), 'read-only status must stay visible on phones');
  assert.match(html, /id="refresh-done"[^>]*hidden/);
});

await test('html helpers: escapes values and renders the shared version footer', async () => {
  const { esc, versionFooter } = await import('../src/html.js');
  assert.equal(esc('<&"'), '&lt;&amp;&quot;');
  assert.match(versionFooter('0.6.0'), /F1 Live v0\.6\.0/);
  assert.ok(versionFooter('<x>').includes('&lt;x&gt;'));
  assert.match(versionFooter('0.6.0'), /translate="no"/);
});
await test('configure renderer: exposes the shared version footer', async () => {
  const { configurePage } = await import('../src/configure.js');
  const html = configurePage({
    status: { hits: 4, aliveHits: 2, updatedAt: 0 },
    harvest: { refreshMs: 300000 }, version: '0.6.0', referral: 'https://example.test',
  });
  assert.match(html, /F1 Live v0\.6\.0/);
});
await test('configure renderer: install-first structure preserves controls and disclaimers', async () => {
  const { configurePage } = await import('../src/configure.js');
  const render = (prefill = null) => configurePage({
    prefill,
    status: { hits: 4, aliveHits: 2, updatedAt: 0 },
    harvest: { refreshMs: 300000 }, version: '0.6.0', referral: 'https://example.test',
  });
  const html = render();
  const prefilled = render({
    autoDiscover: false, redditCatalog: true, maxStreams: 35, firstRunWaitMs: 9000,
  });
  assert.match(html, /01 · GENERATE/);
  assert.match(html, /02 · CHOOSE/);
  assert.match(html, /03 · INSTALL/);
  assert.match(html, /<details[^>]*id="advanced"(?! open)/);
  assert.match(prefilled, /<details[^>]*id="advanced" open/);
  for (const id of ['auto', 'reddit', 'en', 'strict', 'epg', 'max', 'wait']) {
    assert.match(html, new RegExp(`for="${id}"`), `label for ${id}`);
    assert.match(html, new RegExp(`id="${id}"`), `control ${id}`);
  }
  assert.match(prefilled, /value="35"/);
  assert.match(prefilled, /value="9000"/);
  assert.match(html, /id="generate"/);
  assert.match(html, /id="result" aria-live="polite"/);
  assert.equal((html.match(/class="service-line"/g) || []).length, 1);
  assert.ok(!html.includes('class="stats-grid"'));
  const referencedHosts = new Set(
    [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)]
      .map((match) => new URL(match[1], 'https://configure.test').hostname),
  );
  assert.ok(!referencedHosts.has('fonts.googleapis.com'), 'fonts must not come from Google');
  assert.ok(!html.includes('torbox.app/assets'));
  assert.ok(!html.includes('alert('));
  assert.match(html, /Disclaimers &amp; legal/);
  assert.match(html, /does <strong>not host<\/strong> any video content/);
  assert.match(html, /<strong>not affiliated<\/strong> with Formula 1/);
  assert.match(html, /quality, and language are <strong>not guaranteed<\/strong>/);
  assert.match(html, /comply with local laws and terms of service/);
  assert.match(html, /Schedule data sourced from a public API/);
});
await test('configure renderer: TorBox referral is a prominent banner with one secondary action', async () => {
  const { configurePage } = await import('../src/configure.js');
  const html = configurePage({
    status: { hits: 4, aliveHits: 2, updatedAt: 0 },
    harvest: { refreshMs: 300000 }, version: '0.6.0',
    referral: 'https://example.test/referral',
  });
  assert.match(html, /<aside class="referral" aria-labelledby="referral-title">/);
  assert.match(html, /<h2 id="referral-title">Get 3&nbsp;months free on TorBox<\/h2>/);
  assert.match(html, /Use my referral link to support me and get 3&nbsp;months extra free on TorBox with the 1&nbsp;year plan\./);
  assert.match(html, /class="referral-mark" aria-hidden="true"/);
  assert.match(html, /<svg[^>]*viewBox="367 308 766 884"/);
  assert.match(html, /fill="#00444D"/);
  assert.match(html, /fill="#34BA90"/);
  assert.match(html, /fill="#52A153"/);
  assert.match(html, /fill="#FFFFFF"/);
  assert.ok(!html.includes('class="st0"'), 'the vendored logo must not leak Illustrator style classes');
  assert.match(html, /class="btn btn-secondary referral-cta"/);
  assert.match(html, /href="https:\/\/example\.test\/referral"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /referrerpolicy="no-referrer"/);
  assert.match(html, /Purchase TorBox<span class="sr-only"> \(opens in a new tab\)<\/span>/);
  assert.match(html, /Stream Formula&nbsp;1 in Stremio, Nuvio and AIOStreams/);
  assert.ok(!html.includes('Configuration happens in your browser'));
  assert.ok(!/referral-cta[^>]*btn-primary/.test(html), 'referral must not add a second red primary action');
  assert.ok(!html.includes('torbox.app/assets'));
});
await test('configure renderer: legal disclosure text centers between its hairlines', async () => {
  const { configurePage } = await import('../src/configure.js');
  const html = configurePage({
    status: { hits: 4, aliveHits: 2, updatedAt: 0 },
    harvest: { refreshMs: 300000 }, version: '0.6.0', referral: 'https://example.test',
  });
  const legalRule = html.match(/(?:^|\n)\.legal \{([^}]*)\}/)?.[1] ?? '';
  const summaryRule = html.match(/(?:^|\n)\.legal summary \{([^}]*)\}/)?.[1] ?? '';
  assert.match(legalRule, /padding:\s*0(?:;|\s)/, 'legal row owns no uneven vertical padding');
  assert.match(summaryRule, /display:\s*flex/);
  assert.match(summaryRule, /align-items:\s*center/);
  assert.match(summaryRule, /min-height:\s*56px/);
});
await test('configure renderer: inline client script parses as JavaScript', async () => {
  const { configurePage } = await import('../src/configure.js');
  const { default: vm } = await import('node:vm');
  const html = configurePage({
    status: { hits: 0, aliveHits: 0, updatedAt: 0 },
    harvest: { refreshMs: 300000 }, version: '0.6.0', referral: 'https://example.test',
  });
  const startMarker = '<script>';
  const endMarker = '</script>';
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, 'inline client script is present');
  const end = html.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, 'inline client script has a closing tag');
  const source = html.slice(start + startMarker.length, end);
  assert.ok(source.trim(), 'inline client script is not empty');
  assert.match(source, /const path = '\/' \+ b64url\(JSON\.stringify\(cfg\)\) \+ '\/manifest\.json'/,
    'default and custom installs should share the same full encoded config URL');
  assert.doesNotThrow(() => new vm.Script(source), 'client script must compile in the browser');
});
await test('harvest refresh API: empty token makes no request', async () => {
  const { runHarvestRefresh } = await import('../src/client/harvest-refresh.js');
  let calls = 0;
  const result = await runHarvestRefresh({
    token: '   ', fetchImpl: async () => { calls += 1; throw new Error('must not fetch'); },
  });
  assert.deepEqual(result, { kind: 'empty' });
  assert.equal(calls, 0);
});
await test('harvest refresh API: encodes tokens and maps HTTP outcomes', async () => {
  const { runHarvestRefresh } = await import('../src/client/harvest-refresh.js');
  const calls = [];
  const success = await runHarvestRefresh({
    token: ' a b&c ',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ running: true }) };
    },
  });
  assert.deepEqual(success, { kind: 'success', running: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/admin/refresh?token=a%20b%26c');
  for (const [status, kind] of [[401, 'unauthorized'], [404, 'disabled'], [500, 'server']]) {
    const result = await runHarvestRefresh({
      token: 'token',
      fetchImpl: async () => ({ ok: false, status, json: async () => ({ error: 'no' }) }),
    });
    assert.deepEqual(result, { kind }, `HTTP ${status}`);
  }
});
await test('harvest refresh API: network failure has its own result', async () => {
  const { runHarvestRefresh } = await import('../src/client/harvest-refresh.js');
  const result = await runHarvestRefresh({
    token: 'token', fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  assert.deepEqual(result, { kind: 'network' });
});
await test('harvest refresh API: timeout aborts a hung request', async () => {
  const { runHarvestRefresh } = await import('../src/client/harvest-refresh.js');
  const result = await runHarvestRefresh({
    token: 'token', timeoutMs: 5,
    fetchImpl: async (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }),
  });
  assert.deepEqual(result, { kind: 'timeout' });
});
await test('analytics renderer: exposes the shared version footer', async () => {
  const { analyticsPage } = await import('../src/dashboard.js');
  const html = analyticsPage({
    data: { ok: true, generatedAt: new Date().toISOString(), series: [], active: {}, stream: {} },
    token: 't', days: 30, version: '0.6.0',
  });
  assert.match(html, /F1 Live v0\.6\.0/);
});
await test('analytics renderer: footer aligns first baselines and groups metadata', async () => {
  const { analyticsPage } = await import('../src/dashboard.js');
  const html = analyticsPage({
    data: { ok: true, generatedAt: new Date().toISOString(), series: [], active: {}, stream: {} },
    token: 't', days: 30, version: '0.6.1',
  });
  const footerRule = html.match(/(?:^|\n)\.footer \{([^}]*)\}/)?.[1] ?? '';
  const navRule = html.match(/(?:^|\n)\.footer nav \{([^}]*)\}/)?.[1] ?? '';
  assert.match(footerRule, /align-items:\s*baseline/);
  assert.doesNotMatch(footerRule, /justify-content:\s*space-between/);
  assert.match(navRule, /margin-left:\s*auto/);
});
await test('release: package metadata and server agree on v0.7.0', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.equal(pkg.version, '0.7.0');
  assert.equal(lock.version, '0.7.0');
  assert.equal(lock.packages[''].version, '0.7.0');
  assert.match(server, /const VERSION = '0\.7\.0';/);
});

// ── unit: catalog parsing ──
await test('Cloud Vault CSV parser', () => {
  assert.deepEqual(parseCsvLine('"http://a:8080","user","pass","x"'), ['http://a:8080', 'user', 'pass', 'x']);
  const portals = parsePortalCsv([
    'http://one.example:8080,user1,pass1,extra',
    'http://two.example:8080,user2,pass2',
    'not-a-host,user3,pass3',
    'http://one.example:8080,user1,pass1',
  ].join('\n'));
  assert.equal(portals.length, 2);
  assert.equal(portals[0].url, 'http://one.example:8080');
  assert.equal(portals[0].username, 'user1');
  assert.equal(portalFromRow(['http://x.example', 'ab', 'pass']), null);
});
await test('Reddit portal extraction (query, path, labelled, combo)', () => {
  const text = [
    'Portal: http://p1.example:8080 Username: alpha Password: secret1',
    'http://p2.example:8080/live/beta/secret2/12.ts',
    'http://p3.example:8080?username=gamma&password=secret3',
    'http://p4.example:8080 delta secret4',
  ].join('\n');
  const found = extractPortals(text, 'test');
  assert.ok(found.length >= 4, `expected 4 portals, got ${found.length}`);
  assert.ok(found.some((p) => p.username === 'alpha' && p.password === 'secret1'));
  assert.ok(found.some((p) => p.username === 'beta' && p.password === 'secret2'));
  assert.ok(found.some((p) => p.username === 'gamma' && p.password === 'secret3'));
});
await test('Reddit portal extraction decodes &amp; last', () => {
  const found = extractPortals('http://p5.example:8080/live/epsilon/secret&amp;quot;/12.ts', 'test');
  const portal = found.find((p) => p.username === 'epsilon');
  assert.ok(portal, 'expected the stream-path portal to be extracted');
  assert.equal(portal.password, 'secret', 'double-encoded quotes must not be decoded twice');
});
await test('Reddit XML entities decode exactly once', () => {
  assert.equal(decodeXmlEntities('&lt;p&gt;A &amp; B&lt;/p&gt;'), '<p>A & B</p>');
  assert.equal(decodeXmlEntities('?username=user&amp;password=pass'), '?username=user&password=pass');
  assert.equal(decodeXmlEntities('&amp;lt;tag&amp;gt;'), '&lt;tag&gt;');
  assert.equal(decodeXmlEntities('&amp;quot;'), '&quot;');
  assert.equal(decodeXmlEntities('&amp;amp;'), '&amp;');
});
await test('Paste-site validation uses the parsed HTTP(S) hostname', () => {
  const allowed = [
    'https://pastebin.com/abc',
    'https://www.pastebin.com/abc',
    'https://pastebin.com./abc',
    'HTTPS://PASTEBIN.COM/abc',
    'http://rentry.co/abc',
    'https://justpaste.it/abc',
  ];
  for (const url of allowed) assert.ok(isPasteSite(url), `should allow ${url}`);

  const rejected = [
    'https://pastebin.com.evil.example/abc',
    'https://evil.example/pastebin.com/abc',
    'https://evil.example/?next=pastebin.com/abc',
    'https://pastebin.com@evil.example/abc',
    'https://notpastebin.com/abc',
    'https://justpaste.it.evil.example/abc',
    'file://pastebin.com/etc/passwd',
    'ftp://pastebin.com/abc',
    'not a url',
  ];
  for (const url of rejected) assert.equal(isPasteSite(url), false, `should reject ${url}`);
});
await test('fetchPaste preserves raw conversions and never fetches lookalike hosts', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, text: async () => 'paste text' };
  };

  try {
    const valid = [
      'https://pastebin.com/abc',
      'https://pastebin.com/raw/abc',
      'https://pastebin.com/abc?next=/raw/other',
      'https://pastes.dev/abc',
      'https://rentry.co/abc',
      'https://rentry.co/abc/raw',
      'https://justpaste.it/abc',
    ];
    for (const url of valid) {
      assert.equal(await fetchPaste(url), 'paste text', `should fetch ${url}`);
    }

    const skipped = [
      'https://paste.sh/abc',
      'https://pastebin.com.evil.example/abc',
      'https://evil.example/pastebin.com/abc',
      'https://pastebin.com@evil.example/abc',
      'ftp://pastebin.com/abc',
      'not a url',
    ];
    for (const url of skipped) {
      assert.equal(await fetchPaste(url), null, `should skip ${url}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(calls, [
    'https://pastebin.com/raw/abc',
    'https://pastebin.com/raw/abc',
    'https://pastebin.com/raw/abc',
    'https://api.pastes.dev/abc',
    'https://rentry.co/abc/raw',
    'https://rentry.co/abc/raw',
    'https://justpaste.it/abc',
  ], 'only validated URLs and intended raw conversions should be requested');
});

// ── unit: M3U / XMLTV ──
await test('M3U parser', () => {
  const ch = parseM3U([
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="skyf1.uk" tvg-name="Sky F1" tvg-logo="http://l.png" group-title="Sports",EN: Sky Sports F1 HD',
    'http://stream.example.com/skyf1.m3u8',
    '#EXTINF:-1 tvg-id="bein2" group-title="Sports",beIN SPORTS 2 AR FHD',
    'http://stream.example.com/bein2.ts',
  ].join('\n'));
  assert.equal(ch.length, 2);
  assert.equal(ch[0].name, 'EN: Sky Sports F1 HD');
  assert.equal(ch[0].tvgId, 'skyf1.uk');
  assert.equal(ch[1].url, 'http://stream.example.com/bein2.ts');
});
await test('XMLTV parser (times, CDATA, lang)', () => {
  const xml = `<?xml version="1.0"?>
<tv>
  <programme start="20261206130000 +0000" stop="20261206160000 +0000" channel="skyf1.uk">
    <title lang="en">Formula 1: Qatar Grand Prix Race</title>
    <desc lang="en"><![CDATA[Live from Lusail]]></desc>
  </programme>
</tv>`;
  const p = parseXMLTV(xml);
  assert.equal(p.length, 1);
  assert.equal(p[0].channel, 'skyf1.uk');
  assert.equal(p[0].start.toISOString(), '2026-12-06T13:00:00.000Z');
  assert.equal(p[0].title, 'Formula 1: Qatar Grand Prix Race');
  assert.equal(p[0].desc, 'Live from Lusail');
  assert.equal(p[0].lang, 'en');
});

// ── unit: config ──
await test('config encode/parse round trip', () => {
  const cfg = {
    autoDiscover: true, redditCatalog: false, englishOnly: true, strictEnglish: false,
    epg: true, probe: false, maxStreams: 12, firstRunWaitMs: 0,
    pastHours: 6, aheadDays: 14,
    xtreamUrl: 'http://p:8080', xtreamUser: 'u1', xtreamPass: 'pw', m3uUrl: '', xmltvUrl: '',
  };
  const back = parseConfig(encodeConfig(cfg));
  assert.equal(back.xtreamUrl, 'http://p:8080');
  assert.equal(back.xtreamUser, 'u1');
  assert.equal(back.probe, false);
  assert.equal(back.maxStreams, 12);
});
await test('config: default works, auto-off without a source is invalid', () => {
  assert.ok(parseConfig(null));
  assert.equal(parseConfig(encodeConfig({ autoDiscover: false })), null);
  assert.ok(parseConfig(encodeConfig({ autoDiscover: false, m3uUrl: 'http://x/y.m3u' })));
});

// ── unit: instance secret ──
await test('secret: F1_SECRET_FILE cannot escape the working directory', () => {
  const entry = pathToFileURL(path.resolve('src/secret.js')).href;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(entry)})`], {
    env: { ...process.env, F1_SECRET_FILE: path.join(os.tmpdir(), 'f1-outside-secret') },
    encoding: 'utf8',
  });
  assert.notEqual(res.status, 0, 'process should refuse a secret path outside cwd');
  assert.match(res.stderr, /escapes the working directory/);
});

// ── unit: stream formatting ──
await test('buildStream: channel name + detail line, TS marked notWebReady', () => {
  const s = buildStream(
    { name: 'EN: Sky Sports F1 HD', quality: 'FHD', english: true, score: 2 },
    { url: 'http://example/a.ts', live: true },
  );
  assert.deepEqual(Object.keys(s).sort(), ['behaviorHints', 'description', 'name', 'url']);
  assert.equal(s.name, 'Sky Sports F1');
  assert.equal(s.description, '1080p · English · LIVE\nunverified · Source: example');
  assert.deepEqual(s.behaviorHints, { notWebReady: true });
  assert.equal(s.title, undefined, 'title must not be sent');
});
await test('buildStream: auto and Xtream TS feeds play through HLS', () => {
  const auto = buildStream(
    { name: 'Sky Sports F1', source: 'Auto' },
    { url: 'http://portal/live/u/p/1.ts', live: true },
  );
  assert.equal(auto.url, 'http://portal/live/u/p/1.m3u8');
  assert.match(auto.description, /unverified · Source: portal/);
  const xtream = buildStream(
    { name: 'Sky Sports F1', source: 'Xtream' },
    { url: 'http://portal/live/u/p/2.ts', live: true },
  );
  assert.equal(xtream.url, 'http://portal/live/u/p/2.m3u8');
  const existingHls = buildStream(
    { name: 'Sky Sports F1', source: 'Auto' },
    { url: 'http://portal/live/u/p/3.m3u8', live: true },
  );
  assert.equal(existingHls.url, 'http://portal/live/u/p/3.m3u8');
  const m3u = buildStream(
    { name: 'Sky Sports F1', source: 'M3U' },
    { url: 'http://example/sky.ts', live: true },
  );
  assert.equal(m3u.url, 'http://example/sky.ts', 'user M3U URLs must not be rewritten');
});
await test('buildStream: source domain strips scheme, TLD, and port', async () => {
  const { sourceDomain } = await import('../src/format.js');
  assert.equal(sourceDomain('http://vca.easy747.com/live/A272D42Y8WDXCST/UScCOpE7hI/1171971.m3u8'), 'vca.easy747');
  assert.equal(sourceDomain('http://31.43.191.125:8080/live/u/p/1668.m3u8'), '31.43.191.125');
  assert.equal(sourceDomain('not a url'), null);
});
await test('buildStream: upcoming start time and ended fallback', () => {
  const start = new Date(Date.now() + 20 * 60000);
  const soon = buildStream(
    { name: 'F1 TV', english: true },
    { url: 'u', session: { start, end: new Date(start.getTime() + 3600e3) } },
  );
  assert.ok(soon.description.includes('Starts in 20 min'), soon.description);

  const now = Date.now();
  const ended = buildStream(
    { name: 'F1 TV' },
    { url: 'u', session: { start: new Date(now - 7200e3), end: new Date(now - 3600e3) } },
  );
  assert.ok(ended.description.includes('Ended'), ended.description);
});
await test('numberStreams: prefixes every feed 1. through N. in display order', () => {
  const streams = [
    { name: 'Sky Sports F1', description: 'English · 1080p', url: 'http://example/1.ts' },
    { name: 'Sky Sports F1 (Arabic)', description: 'Arabic · 720p', url: 'http://example/2.ts' },
    { name: 'Sky Sports F1', description: 'English · HD', url: 'http://example/3.ts' },
    { name: 'F1 TV - Race Feed', description: 'English · 1080p', url: 'http://example/4.ts' },
    { name: 'F1 TV - Data Feed', description: 'English · 1080p', url: 'http://example/5.ts' },
    { name: 'F1 TV - Race Feed', description: 'English · 720p', url: 'http://example/6.ts' },
  ];
  const numbered = format.numberStreams(streams);
  assert.deepEqual(numbered.map((s) => s.name), [
    '1. Sky Sports F1',
    '2. Sky Sports F1 (Arabic)',
    '3. Sky Sports F1',
    '4. F1 TV - Race Feed',
    '5. F1 TV - Data Feed',
    '6. F1 TV - Race Feed',
  ]);
  assert.equal(numbered[1].description, 'Arabic · 720p');
  assert.equal(numbered[1].url, 'http://example/2.ts');
  assert.equal(streams[0].name, 'Sky Sports F1', 'input streams must not be mutated');
  assert.equal(streams[2].name, 'Sky Sports F1', 'input streams must not be mutated');
});

// ── unit: portal client ──
await test('portals: normalizeUrl adds a scheme and strips trailing slashes', () => {
  assert.equal(portals.normalizeUrl(' CCTV '), 'http://CCTV');
  assert.equal(portals.normalizeUrl('https://x.example:8080///'), 'https://x.example:8080');
  assert.equal(portals.normalizeUrl(''), '');
});
await test('portals: verifyPortal and shortEpg parse player_api', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.searchParams.get('action') === 'get_short_epg') {
      const b64 = (v) => Buffer.from(v, 'utf8').toString('base64');
      return {
        ok: true,
        async text() {
          return JSON.stringify({
            epg_listings: [{
              title: b64('Formula 1: Qatar Grand Prix Race'),
              description: b64('Live from Lusail'),
              start_timestamp: 1796560200,
              stop_timestamp: 1796569200,
              lang: 'en',
            }],
          });
        },
      };
    }
    return {
      ok: true,
      async text() {
        return JSON.stringify({
          user_info: { auth: 1, status: 'Active', username: 'u', max_connections: '2' },
        });
      },
    };
  };
  try {
    const verified = await portals.verifyPortal({ url: 'http://portal.example:8080/', username: 'u', password: 'p' });
    assert.equal(verified.url, 'http://portal.example:8080');
    assert.equal(verified.maxConnections, '2');
    assert.equal(verified.alive, true);

    const epg = await portals.shortEpg(verified, '12', { limit: 2 });
    assert.equal(epg.length, 1);
    assert.equal(epg[0].title, 'Formula 1: Qatar Grand Prix Race');
    assert.equal(epg[0].lang, 'en');
    assert.equal(epg[0].start.toISOString(), new Date(1796560200 * 1000).toISOString());
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ── unit: harvest state at rest ──
await test('harvest state: max_connections parsing treats 0 as unlimited', () => {
  assert.equal(connectionLimit({ maxConnections: '1' }), 1);
  assert.equal(connectionLimit({ maxConnections: '0' }), 0);
  assert.equal(connectionLimit({ maxConnections: '4' }), 4);
  assert.equal(connectionLimit({}), 1);
  assert.equal(connectionLimit({ maxConnections: 'n/a' }), 1);
});
await test('harvest state: encrypted at rest, decrypts, detects tampering', () => {
  const state = {
    portals: [{ url: 'http://p', username: 'u', password: 'hunter2', alive: true }],
    hits: [{ url: 'http://p/live/u/hunter2/1.ts', alive: true }],
  };
  const raw = encryptState(state);
  assert.ok(!raw.includes('hunter2'), 'password must not be stored in plaintext');
  assert.ok(!raw.includes('username'), 'credentials must not be stored in plaintext');
  assert.deepEqual(decryptState(raw), state);

  // Legacy plaintext files must still load.
  assert.deepEqual(decryptState(JSON.stringify(state)), state);

  const tampered = JSON.parse(raw);
  const body = Buffer.from(tampered.data, 'base64');
  body[0] ^= 1;
  tampered.data = body.toString('base64');
  assert.throws(() => decryptState(JSON.stringify(tampered)));
});

// ── unit: ESPN scoreboard parse ──
await test('ESPN scoreboard → sessions with per-session times', () => {
  const body = {
    leagues: [{ logos: [{ href: 'http://logo.png' }] }],
    events: [{
      id: '600057451', uid: 's:2000~l:2030~e:600057451',
      name: 'Etihad Airways Abu Dhabi Grand Prix', shortName: 'Abu Dhabi GP',
      circuit: { fullName: 'Yas Marina Circuit', address: { city: 'Abu Dhabi', country: 'United Arab Emirates' } },
      competitions: [
        { id: '401839143', type: { abbreviation: 'FP1' }, startDate: '2026-12-04T09:30Z', endDate: '2026-12-04T10:30Z', status: { type: { state: 'pre' } }, broadcasts: [{ names: ['Apple TV'] }] },
        { id: '401839147', type: { abbreviation: 'Race' }, startDate: '2026-12-06T13:00Z', endDate: '2026-12-06T15:00Z', status: { type: { state: 'pre' } }, broadcasts: [{ names: ['Apple TV'] }], geoBroadcasts: [{ media: { shortName: 'Apple TV' }, lang: 'en' }] },
      ],
    }],
  };
  const out = parseScoreboard(body);
  assert.equal(out.length, 2);
  assert.equal(out[0].label, 'Practice 1');
  assert.equal(out[1].label, 'Race');
  assert.equal(out[1].raceName, 'Abu Dhabi Grand Prix');
  assert.equal(out[1].broadcasts[0], 'Apple TV');
});

// ── unit: Grand Prix grouping, IDs and metas ──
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
  assert.equal(abu(Date.parse('2026-12-04T09:45:00Z')).primary.label, 'Practice 1',
    'a live session must win over upcoming sessions');
  assert.equal(abu(Date.parse('2026-12-09T00:00:00Z')).primary.label, 'Race',
    'the most recent session must represent a finished GP');

  const fallback = gp.groupSessionsByGrandPrix([
    { ...mk(null, 'x1', 'Practice 1', 'FP1', '2026-12-04T09:30Z', '2026-12-04T10:30Z'), round: '24' },
    { ...mk(null, 'x2', 'Race', 'Race', '2026-12-06T13:00Z', '2026-12-06T15:30Z'), round: '24' },
  ], now);
  assert.equal(fallback.length, 1, 'sessions without eventId must group by shortName and round');
  assert.equal(fallback[0].eventId, null);
  assert.equal(fallback[0].sessions.length, 2);
});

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
  assert.throws(() => gp.grandPrixId({ eventId: null }), /eventId/);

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
  assert.equal(tvFull.behaviorHints.isLive, true,
    'a TV channel stays live even when its programme is upcoming');
});

// ── helpers ──
function tsBytes() {
  const buf = Buffer.alloc(564, 0);
  for (let i = 0; i < 564; i += 188) buf[i] = 0x47;
  return buf;
}

function spawnServer(env) {
  const child = spawn(process.execPath, ['src/server.js'], {
    // Analytics is off unless a test opts in, so unrelated fixtures never
    // write a local analytics database.
    env: { ...process.env, F1_ANALYTICS: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });
  return { child, logs: () => logs };
}

async function waitForStatus(base, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const s = await (await fetch(`${base}/status`)).json();
      if (predicate(s)) return s;
    } catch { /* server not up yet */ }
    await wait(300);
  }
  throw new Error('timed out waiting for addon status');
}

// ── end-to-end: BYO M3U ──
await test('end-to-end: manifest → catalog → meta → stream (M3U)', async () => {
  const analyticsFile = path.join(TMP, 'analytics-fixture.db');
  const harvestFile = path.join(TMP, 'harvest-m3u-fixture.json');
  try { fs.unlinkSync(analyticsFile); } catch { /* first run */ }
  try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  const fixtureM3U = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="skyf1" group-title="Sports",EN: Sky Sports F1 HD',
    `http://127.0.0.1:${FIXTURE_PORT}/skyf1.ts`,
    '#EXTINF:-1 tvg-id="bein2" group-title="Sports",beIN SPORTS 2 AR FHD',
    `http://127.0.0.1:${FIXTURE_PORT}/bein2.ts`,
    '#EXTINF:-1 tvg-id="cnn" group-title="News",CNN International HD',
    `http://127.0.0.1:${FIXTURE_PORT}/cnn.ts`,
  ].join('\n');
  const fixtureXMLTV = `<tv><programme start="20261206123000 +0000" stop="20261206163000 +0000" channel="skyf1"><title lang="en">Formula 1: Abu Dhabi Grand Prix Race</title><desc lang="en">Live from Yas Marina</desc></programme></tv>`;

  const fixtureServer = http.createServer((req, res) => {
    if (req.url === '/m3u.m3u') { res.end(fixtureM3U); return; }
    if (req.url === '/epg.xml') { res.end(fixtureXMLTV); return; }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => fixtureServer.listen(FIXTURE_PORT, '127.0.0.1', r));

  const cfg = encodeConfig({
    autoDiscover: false,
    m3uUrl: `http://127.0.0.1:${FIXTURE_PORT}/m3u.m3u`,
    xmltvUrl: `http://127.0.0.1:${FIXTURE_PORT}/epg.xml`,
    englishOnly: true, probe: true, pastHours: 72, aheadDays: 14,
  });
  const { child, logs } = spawnServer({
    PORT: String(PORT),
    F1_AUTO_START: '0',
    F1_ANALYTICS: '1',
    F1_ANALYTICS_TOKEN: 'fixture-analytics-token',
    F1_ANALYTICS_DB: analyticsFile,
    F1_ANALYTICS_SECRET: 'fixture-analytics-secret',
    F1_HARVEST_FILE: harvestFile,
    F1_PAST_HOURS: '72',
  });
  try {
    await wait(900);
    const base = `http://127.0.0.1:${PORT}/${cfg}`;

    const bareMan = await (await fetch(`http://127.0.0.1:${PORT}/manifest.json`)).json();
    assert.equal(bareMan.configurationRequired, undefined,
      'the checker flag belongs in behaviorHints, not at the root');
    assert.equal(bareMan.behaviorHints.configurationRequired, true,
      'the bare manifest keeps the status checker at needs-configuration');

    const man = await (await fetch(`${base}/manifest.json`)).json();
    assert.equal(man.configurationRequired, undefined,
      'configured manifests must not carry a root-level checker flag');
    assert.equal(man.behaviorHints.configurationRequired, undefined,
      'configured manifests must let Stremio install, as NexoTV does');
    assert.deepEqual(man.types, ['movie', 'tv']);
    assert.equal(man.catalogs.length, 4);
    assert.ok(man.catalogs.some((x) => x.type === 'movie' && x.id === 'f1'));
    assert.ok(man.catalogs.some((x) => x.type === 'tv' && x.id === 'f1'));

    // The addon logo is the high-resolution F1 wordmark served by this addon.
    assert.match(man.logo, /^http:\/\/[^/]+\/logo\.png$/, `manifest logo should be self-hosted: ${man.logo}`);
    const logoRes = await fetch(man.logo);
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/png');
    assert.match(logoRes.headers.get('cache-control') || '', /immutable/, 'logo should be cacheable');
    const logoBytes = Buffer.from(await logoRes.arrayBuffer());
    assert.equal(logoBytes.subarray(1, 4).toString('ascii'), 'PNG', 'logo should be a real PNG');
    assert.ok(logoBytes.length > 5000, `high-resolution logo expected, got ${logoBytes.length} bytes`);
    assert.equal(logoBytes.readUInt32BE(16), 3840, 'logo keeps its 4K width');
    assert.equal(logoBytes.readUInt32BE(20), 2160, 'logo keeps its 4K height');

    // The manifest background is the same logo.
    assert.equal(man.background, man.logo, 'manifest background should be the logo too');

    // The configure page uses the same wordmark as its favicon.
    const cfgPage = await (await fetch(`${base}/configure`)).text();
    assert.match(cfgPage, /rel="icon"[^>]*href="\/logo\.png"/, 'favicon should be the unified logo');

    const cat = await (await fetch(`${base}/catalog/movie/f1.json`)).json();
    assert.ok(cat.metas.length > 0, 'catalog should have Grands Prix');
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
    assert.match(gpAll.description, /All auto-discovered sources, including backups and unverified feeds\./);
    assert.equal(gp.type, 'movie');
    assert.ok(gp.videos === undefined);

    const liveCat = await (await fetch(`${base}/catalog/movie/f1-live.json`)).json();
    assert.ok(liveCat.metas.every((m) => !m.name.endsWith('All Sources')));
    assert.ok(liveCat.metas.every((m) => m.name.includes(' — ')));

    const tvCat = await (await fetch(`${base}/catalog/tv/f1.json`)).json();
    const tvRace = tvCat.metas.find((m) => m.id === gp.id);
    assert.equal(tvRace.type, 'tv');
    assert.equal(typeof tvRace.behaviorHints.isLive, 'boolean');
    assert.equal(tvRace.behaviorHints.hasScheduledVideos, true);
    assert.equal(tvRace.videos, undefined, 'catalog TV metas keep today\'s no-videos shape');

    const srch = await (await fetch(`${base}/catalog/movie/f1.json?search=abu%20dhabi`)).json();
    assert.deepEqual(srch.metas.map((m) => m.name).sort(),
      ['Abu Dhabi GP', 'Abu Dhabi GP - All Sources']);
    const qual = await (await fetch(`${base}/catalog/movie/f1.json?search=qualifying`)).json();
    const qualNames = qual.metas.map((m) => m.name);
    assert.ok(qualNames.includes('Abu Dhabi GP'), 'session-word search must find the plain GP');
    assert.ok(qualNames.includes('Abu Dhabi GP - All Sources'), 'session-word search must find the all-sources GP');
    const noMatch = await (await fetch(`${base}/catalog/movie/f1.json?search=zzzz`)).json();
    assert.equal(noMatch.metas.length, 0);

    const meta = await (await fetch(`${base}/meta/movie/${gp.id}.json`)).json();
    assert.equal(meta.meta.id, gp.id);
    assert.equal(meta.meta.name, 'Abu Dhabi GP');
    const tvMeta = await (await fetch(`${base}/meta/tv/${gp.id}.json`)).json();
    assert.ok(tvMeta.meta.videos[0].id.startsWith(`${gp.id}:epg:`));
    assert.equal(tvMeta.meta.id, gp.id);
    assert.ok(tvMeta.meta.videos[0].startTime);
    assert.ok(tvMeta.meta.videos[0].endTime);
    assert.equal(tvMeta.meta.behaviorHints.defaultVideoId, undefined);
    const allMeta = await (await fetch(`${base}/meta/movie/${gpAll.id}.json`)).json();
    assert.equal(allMeta.meta.name, 'Abu Dhabi GP - All Sources');

    const tvAllMeta = await (await fetch(`${base}/meta/tv/${gpAll.id}.json`)).json();
    assert.equal(tvAllMeta.meta.videos[0].id, `${gpAll.id}:epg:${tvAllMeta.meta.videos[0].startTime}`);
    assert.equal(tvAllMeta.meta.videos[0].title, 'Abu Dhabi GP - All Sources');
    assert.match(tvAllMeta.meta.videos[0].overview, /Abu Dhabi Grand Prix/);

    const movieMeta = await (await fetch(`${base}/meta/movie/${gp.id}.json`)).json();
    assert.equal(movieMeta.meta.type, 'movie');
    assert.equal(movieMeta.meta.logo, man.logo, 'meta logo should be the unified logo');
    assert.equal(movieMeta.meta.poster, man.logo, 'meta poster should be the unified logo');
    assert.equal(movieMeta.meta.background, man.logo, 'meta background should be the unified logo');
    assert.equal(movieMeta.meta.posterShape, 'landscape', '16:9 wordmark should not be cropped to a poster');
    const wideRes = await fetch(movieMeta.meta.logo);
    assert.equal(wideRes.status, 200);
    assert.equal(wideRes.headers.get('content-type'), 'image/png');
    assert.match(wideRes.headers.get('cache-control') || '', /immutable/);
    const wideBytes = Buffer.from(await wideRes.arrayBuffer());
    assert.equal(wideBytes.readUInt32BE(16), 3840, 'logo keeps its 4K width');
    assert.equal(wideBytes.readUInt32BE(20), 2160, 'logo keeps its 4K height');

    // The old wide-logo URL still serves the unified logo (cached clients).
    // Image URLs are origin-relative, not config-prefixed.
    const legacy = await fetch(`${new URL(man.logo).origin}/logo-wide.png`);
    assert.equal(legacy.status, 200);
    const legacyBytes = Buffer.from(await legacy.arrayBuffer());
    assert.ok(legacyBytes.equals(wideBytes), 'legacy logo URL should serve the same image');
    assert.ok(movieMeta.meta.videos === undefined);

    await (await fetch(`${base}/stream/movie/${gp.id}.json`)).json();
    await wait(900);
    const str = await (await fetch(`${base}/stream/movie/${gp.id}.json`)).json();
    assert.ok(str.streams.length >= 2, 'plain GP item keeps the M3U feed');

    // The first row is the non-playable status/referral stream.
    const info = str.streams[0];
    assert.equal(info.name, '📊 Stream Stats');
    assert.equal(info.url, undefined, 'status stream must not carry a playable url');
    assert.equal(info.title, undefined, 'status stream must not send title');
    assert.equal(info.behaviorHints, undefined, 'status stream must not send hints');
    assert.equal(info.externalUrl, 'https://torbox.app/subscription?referral=8c0e48b0-1704-4aa7-8216-8b9e21938cdd',
      'status stream should open the TorBox referral in a browser');
    assert.match(info.description, /^Streams found 0 · Alive 0 · Showing \d+ · Next refresh pending/,
      `a clean M3U-only fixture has no harvest counters; actual: ${info.description}`);
    assert.match(info.description, / — Tap for a TorBox Referral$/,
      'status stream invites the TorBox referral tap');

    // Real feeds follow the status row and the VLC playback tip.
    assert.equal(str.streams[1].name, 'Playback Tip');
    assert.equal(str.streams[1].externalUrl, 'https://www.videolan.org/vlc/');
    const real = str.streams[2];
    assert.ok(real, 'expected a real feed after the status row');
    assert.deepEqual(real.behaviorHints, { notWebReady: true },
      'HTTP MPEG-TS streams must not use Stremio\'s web-ready playback path');
    assert.equal(real.title, undefined, 'title must not be sent: Stremio aliases it to description');
    assert.ok(real.description, 'description should carry the detail line');
    assert.ok(!real.description.includes('via '), 'source host should not be shown');
    assert.ok(!real.description.includes('sources'), 'collapsed duplicate count should not be shown');
    const names = str.streams.map((s) => s.name).join(' | ');
    assert.ok(names.includes('Sky Sports F1'), `English feed missing: ${names}`);
    assert.ok(!names.includes('beIN SPORTS 2 AR'), 'arabic feed should be filtered in englishOnly mode');
    assert.ok(!names.includes('CNN'), 'non-F1 channel should be filtered');

    const tvStr = await (await fetch(`${base}/stream/tv/${gp.id}.json`)).json();
    assert.equal(tvStr.streams.length, str.streams.length, 'tv and movie streams should match');
    const viaVideo = await (await fetch(`${base}/stream/tv/${tvMeta.meta.videos[0].id}.json`)).json();
    assert.equal(viaVideo.streams.length, str.streams.length, 'TV video id must resolve the same GP');

    // A playable list counts a stream visitor; the status row alone does not.
    await wait(700);
    const usage = await (await fetch(
      `http://127.0.0.1:${PORT}/analytics.json?days=30&token=fixture-analytics-token`,
    )).json();
    assert.equal(usage.ok, true, JSON.stringify(usage));
    assert.equal(usage.stream.visitorDays, 1, `same-day requests must dedupe: ${JSON.stringify(usage.stream)}`);
    assert.ok(usage.stream.requests >= 2, `expected both stream requests: ${JSON.stringify(usage.stream)}`);
    assert.equal(usage.stream.empty, 1,
      'the initial health-warmup request is empty; the later playable request is not');
    assert.ok(usage.active.visitorDays >= 1, 'broad addon visits should still be counted');

    const dashboard = await (await fetch(
      `http://127.0.0.1:${PORT}/analytics?token=fixture-analytics-token`,
    )).text();
    assert.match(dashboard, /Stream visitor days/);
    assert.match(dashboard, /class="bar-hit"/);
    assert.match(dashboard, /data-visitors="\d+"/);
    assert.match(dashboard, /role="tooltip"/);
    assert.match(dashboard, /All addon visitors/);

    // Checked after the analytics snapshot: an All Sources list with no auto
    // feeds is legitimately empty, so it must not pollute the playable-list
    // "empty" counter asserted above.
    const allStr = await (await fetch(`${base}/stream/movie/${gpAll.id}.json`)).json();
    assert.equal(allStr.streams.length, 2, 'All Sources must ignore M3U feeds, keeping stats and VLC only');
    assert.match(allStr.streams[0].description, /Showing 0\b/);

    // A stale or out-of-window `-all` id still must not include M3U/Xtream
    // feeds: the variant comes from the id, not from a successful GP lookup.
    const staleAll = await (await fetch(`${base}/stream/movie/f1es999999999-all.json`)).json();
    assert.equal(staleAll.streams.length, 2, 'out-of-window All Sources keeps stats and VLC only');
    assert.match(staleAll.streams[0].description, /Showing 0\b/);

    // Old session IDs must keep working for clients holding a cached catalog.
    const debug = await (await fetch(`http://127.0.0.1:${PORT}/debug`)).json();
    const raceSession = debug.sessions.find((s) => s.name.includes('Abu Dhabi') && s.name.includes('Race'));
    assert.ok(raceSession, 'debug should still list sessions');
    const old = await (await fetch(`${base}/stream/movie/${raceSession.id}.json`)).json();
    assert.ok(old.streams.length >= 2, 'old session IDs must still serve streams');
  } finally {
    child.kill();
    await new Promise((r) => fixtureServer.close(r));
  }
});

// ── end-to-end: automatic catalog + portal ──
await test('end-to-end: auto discovery → harvest → direct English F1 stream', async () => {
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const epgStart = Math.floor(Date.parse('2026-12-06T12:30:00Z') / 1000);
  const epgStop = Math.floor(Date.parse('2026-12-06T16:00:00Z') / 1000);
  const liveStreams = [
    { stream_id: 1, name: 'EN: Sky Sports F1 HD', stream_icon: '', category_id: '1', epg_channel_id: 'skyf1', container_extension: 'ts' },
    { stream_id: 2, name: 'AR: beIN SPORTS 2 FHD', stream_icon: '', category_id: '1', epg_channel_id: 'bein2', container_extension: 'ts' },
    { stream_id: 3, name: 'CNN International HD', stream_icon: '', category_id: '2', epg_channel_id: 'cnn', container_extension: 'ts' },
  ];

  const fixtureServer = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${AUTO_FIXTURE_PORT}`);
    if (u.pathname === '/player_api.php') {
      const action = u.searchParams.get('action');
      res.setHeader('content-type', 'application/json');
      if (action === 'get_live_streams') { res.end(JSON.stringify(liveStreams)); return; }
      if (action === 'get_short_epg') {
        res.end(JSON.stringify({
          epg_listings: [{
            title: b64('Formula 1: Abu Dhabi Grand Prix Race'),
            description: b64('Live from Yas Marina'),
            start_timestamp: epgStart,
            stop_timestamp: epgStop,
          }],
        }));
        return;
      }
      res.end(JSON.stringify({ user_info: { auth: 1, status: 'Active', username: 'u', max_connections: '1' } }));
      return;
    }
    const hls = /^(\/live\/u\/p\/\d+)\.m3u8$/.exec(u.pathname);
    if (hls) {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n${hls[1]}.ts\n`);
      return;
    }
    if (/^\/live\/u\/p\/\d+\.ts$/.test(u.pathname)) {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      return;
    }
    res.statusCode = 404;
    res.end('nope');
  });
  await new Promise((r) => fixtureServer.listen(AUTO_FIXTURE_PORT, '127.0.0.1', r));

  const catalogFile = path.join(TMP, 'catalog.json');
  const harvestFile = path.join(TMP, 'harvest.json');
  fs.writeFileSync(catalogFile, JSON.stringify([{
    url: `http://127.0.0.1:${AUTO_FIXTURE_PORT}`,
    username: 'u',
    password: 'p',
  }]), 'utf8');
  try { fs.unlinkSync(harvestFile); } catch { /* first run */ }

  const { child, logs } = spawnServer({
    PORT: String(AUTO_PORT),
    F1_CATALOG_FILE: catalogFile,
    F1_HARVEST_FILE: harvestFile,
    F1_TARGET_PORTALS: '1',
    F1_MAX_VERIFY: '3',
    F1_MAX_PER_PORTAL: '10',
    F1_REFRESH_MS: '600000',
    F1_AUTO_START: '1',
  });
  try {
    const base = `http://127.0.0.1:${AUTO_PORT}`;
    const status = await waitForStatus(base, (s) => s.hits > 0, 30000);

    // Dynamic pages must tell Cloudflare not to cache them (stale counters bug).
    const rawStatus = await fetch(`${base}/status`);
    assert.match(rawStatus.headers.get('cache-control') || '', /no-store/,
      '/status must be served with Cache-Control: no-store');
    const cfgPage = await (await fetch(`${base}/configure`)).text();
    assert.match(cfgPage, /id="statFound"/, 'configure page shows the live stream counters');
    assert.match(cfgPage, /torbox\.app\/subscription\?referral=/, 'stream counters link to the TorBox referral');
    assert.ok(status.aliveHits >= 1, `no alive hits; status: ${JSON.stringify(status)}`);

    const cat = await (await fetch(`${base}/catalog/tv/f1.json`)).json();
    const race = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
    assert.ok(race, `expected Abu Dhabi GP, got ${cat.metas.map((m) => m.name).join(' | ')}`);

    const str = await (await fetch(`${base}/stream/tv/${race.id}.json`)).json();
    assert.ok(str.streams.length >= 1, `expected auto streams; logs: ${logs()}`);
    assert.ok(!str.streams.some((s) => s.url === 'about:blank'), 'info stream must not use about:blank');
    const statusStream = str.streams[0];
    assert.equal(statusStream.name, '📊 Stream Stats');
    assert.ok(statusStream.externalUrl?.includes('torbox.app/subscription?referral='),
      'status stream should link to the TorBox referral');
    assert.match(statusStream.description, new RegExp(`Showing ${str.streams.filter((s) => s.url).length}\\b`),
      `status row must state how many streams are shown: ${statusStream.description}`);
    const names = str.streams.map((s) => s.name).join(' | ');
    assert.ok(names.includes('Sky Sports F1'), `English feed missing: ${names}`);
    assert.ok(!names.includes('beIN SPORTS 2'), 'Arabic feed should be filtered');
    assert.ok(!names.includes('CNN'), 'non-F1 feed should be filtered');
    // The real streams point straight at the portal.
    const firstReal = str.streams.find((s) => s.url && s.url.startsWith('http://127.0.0.1:'));
    assert.ok(firstReal, 'no direct stream URL found');
    assert.ok(firstReal.url.includes('/live/u/p/'), `unexpected stream URL: ${firstReal.url}`);
    assert.ok(firstReal.url.endsWith('.m3u8'), `auto feeds should play through HLS: ${firstReal.url}`);

    const direct = await fetch(firstReal.url);
    assert.equal(direct.status, 200);
    const playlist = await direct.text();
    assert.ok(playlist.includes('#EXTM3U'), 'HLS URL should serve a playlist');
    const segment = playlist.split(/\r?\n/).find((line) => line && !line.startsWith('#'));
    assert.ok(segment, 'playlist should contain a segment');
    const directSegment = await fetch(new URL(segment, firstReal.url));
    assert.equal(directSegment.status, 200);
    const body = Buffer.from(await directSegment.arrayBuffer());
    assert.equal(body[0], 0x47, 'HLS segment should serve MPEG-TS bytes directly');
  } finally {
    child.kill();
    await new Promise((r) => fixtureServer.close(r));
  }
});

// ── end-to-end: user feeds on a busy single-slot portal ──
await test('liveness: a busy user portal is unknown, not dead', async () => {
  const fixture = http.createServer((req, res) => {
    if (req.url === '/list.m3u') {
      res.setHeader('content-type', 'audio/x-mpegurl');
      res.end([
        '#EXTM3U',
        '#EXTINF:-1 group-title="Sports",EN: Sky Sports F1 HD',
        `http://127.0.0.1:${fixture.address().port}/busy.ts`,
      ].join('\n'));
      return;
    }
    // The user's max_connections=1 account is already playing elsewhere.
    res.statusCode = 401;
    res.end('busy');
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  try {
    const port = fixture.address().port;
    const session = {
      shortName: 'Abu Dhabi Grand Prix',
      raceName: 'Abu Dhabi Grand Prix',
      circuit: 'Yas Marina Circuit',
      label: 'Race',
      type: 'Race',
      start: new Date(Date.now() - 3600e3),
      end: new Date(Date.now() + 3600e3),
    };
    const streams = await findSessionStreams({
      autoDiscover: false,
      m3uUrl: `http://127.0.0.1:${port}/list.m3u`,
      englishOnly: true,
      probe: true,
      epg: false,
      maxStreams: 20,
    }, session, { fast: false });
    const real = streams.filter((s) => s.url);
    assert.equal(real.length, 0, `a busy 401 is not verified, so it is not offered: ${JSON.stringify(streams)}`);
    assert.match(streams[0].description, /No verified streams/);
  } finally {
    await new Promise((r) => fixture.close(r));
  }
});

// ── non-fast requests must not re-probe harvested auto feeds ──
await test('non-fast requests leave harvested auto feeds alone', async () => {
  let autoProbes = 0;
  const fixture = http.createServer((req, res) => {
    autoProbes += 1;
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const port = fixture.address().port;
  const harvestFile = path.join(TMP, 'harvest-nonfast-auto.json');
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3,
    updatedAt: Date.now(),
    stats: { hitsAlive: 0, hitsFound: 1 },
    portals: [],
    hits: [{
      id: 'auto-nonfast',
      name: 'EN: Sky Sports F1 HD',
      url: `http://127.0.0.1:${port}/auto.ts`,
      source: 'auto',
      alive: true,
      probedAt: Date.now(),
      detail: 'ts-ok',
      lang: 'en',
      quality: 'HD',
      priority: 100,
      portal: {
        url: `http://127.0.0.1:${port}`,
        username: 'u',
        password: 'p',
        maxConnections: '1',
      },
      streamId: 1,
    }],
  }), 'utf8');

  const script = `
    import { findSessionStreams } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'session-streams.js')).href)};
    const session = {
      shortName: 'Abu Dhabi Grand Prix',
      raceName: 'Abu Dhabi Grand Prix',
      circuit: 'Yas Marina Circuit',
      label: 'Race',
      type: 'Race',
      start: new Date(Date.now() - 3600e3),
      end: new Date(Date.now() + 3600e3),
    };
    const streams = await findSessionStreams({
      autoDiscover: true,
      englishOnly: true,
      probe: true,
      epg: false,
      maxStreams: 20,
      firstRunWaitMs: 50,
    }, session, { fast: false });
    process.stdout.write(JSON.stringify(streams));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    assert.equal(autoProbes, 0,
      'a non-fast request must not re-probe auto feeds left unknown by the harvester');
    const streams = JSON.parse(stdout);
    assert.ok(streams.some((s) => s.url), `expected the cached auto feed: ${stdout}`);
  } finally {
    child.kill();
    await new Promise((r) => fixture.close(r));
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});

// ── unit: All Sources keeps every non-dead auto feed ──
await test('all sources: keeps unverified backups, drops dead, ignores maxStreams', async () => {
  const harvestFile = path.join(TMP, 'harvest-all-sources.json');
  const hit = (id, name, alive, portal, streamId) => ({
    id, name, source: 'auto', alive, probedAt: alive === null ? null : Date.now(),
    url: `http://127.0.0.1:${portal}/${streamId}.ts`, lang: 'en', quality: 'HD',
    priority: 100, portal: { url: `http://127.0.0.1:${portal}`, username: 'u', maxConnections: '1' },
    streamId,
  });
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: Date.now(), stats: {}, portals: [],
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
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    const { all, plain } = JSON.parse(stdout);
    assert.equal(plain.filter((s) => s.url).length, 1, 'plain still honors maxStreams');
    const real = all.filter((s) => s.url);
    assert.equal(real.length, 4, 'all non-dead auto feeds must remain');
    real.forEach((s, index) => {
      assert.match(s.name, new RegExp(`^${index + 1}\\. `),
        `stream ${index + 1} must be numbered in display order: ${s.name}`);
    });
    const skyNames = real
      .map((s) => s.name)
      .filter((name) => name.includes('Sky Sports F1'));
    assert.equal(skyNames.length, 2, 'backups must remain');
    assert.equal(all[0].name, '📊 Stream Stats', 'status row stays unnumbered');
    assert.ok(!real.some((s) => s.url.endsWith('/4.ts')), 'dead feed must be removed');
    assert.match(all[0].description, /Showing 4\b/);
  } finally {
    child.kill();
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});

// ── unit: All Sources is status-only when every harvested feed is dead ──
await test('all sources: a dead-only harvest is status-only', async () => {
  const harvestFile = path.join(TMP, 'harvest-all-sources-dead.json');
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: Date.now(), stats: {}, portals: [],
    hits: [{
      id: 'dead-1', name: 'Sky Sports F1', source: 'auto', alive: false, probedAt: Date.now(),
      url: 'http://127.0.0.1:1/1.ts', lang: 'en', quality: 'HD', priority: 100,
      portal: { url: 'http://127.0.0.1:1', username: 'u', maxConnections: '1' },
      streamId: 1,
    }],
  }), 'utf8');
  const script = `
    import { findSessionStreams } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), 'src', 'session-streams.js')).href)};
    const session = { shortName:'Abu Dhabi GP', raceName:'Abu Dhabi Grand Prix', circuit:'Yas Marina Circuit', label:'Race', type:'Race', start:new Date(Date.now()-3600e3), end:new Date(Date.now()+3600e3) };
    const cfg = { autoDiscover:true, englishOnly:false, probe:false, epg:false, maxStreams:1, firstRunWaitMs:0 };
    const all = await findSessionStreams(cfg, session, { fast:true, allSources:true });
    process.stdout.write(JSON.stringify(all));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, `child failed: ${stderr}`);
    const all = JSON.parse(stdout);
    assert.equal(all.length, 2, 'dead-only All Sources keeps stats and VLC only');
    assert.equal(all[0].name, '📊 Stream Stats');
    assert.equal(all[1].name, 'Playback Tip');
    assert.match(all[0].description, /Showing 0\b/);
    assert.ok(!all.some((s) => s.url));
  } finally {
    child.kill();
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});

// ── end-to-end: old harvest cache must not poison the next scan ──
await test('harvest state: legacy alive flags are discarded on load', async () => {
  const harvestFile = path.join(TMP, 'harvest-legacy-state.json');
  fs.writeFileSync(harvestFile, encryptState({
    version: 1,
    updatedAt: Date.now(),
    hits: [
      { id: 'old-alive', name: 'F1 TV - Race Feed', url: 'http://127.0.0.1:1/live/u/p/1.ts', alive: true },
      { id: 'old-busy', name: 'Sky Sports F1', url: 'http://127.0.0.1:1/live/u/p/2.ts', alive: false },
    ],
    stats: { hitsAlive: 1, hitsFound: 2, channelsScanned: 2 },
    portals: [],
  }), 'utf8');
  const { child, logs } = spawnServer({
    PORT: String(LEGACY_PORT),
    F1_AUTO_START: '0',
    F1_HARVEST_FILE: harvestFile,
  });
  try {
    const status = await waitForStatus(
      `http://127.0.0.1:${LEGACY_PORT}`,
      (s) => s.hits === 2,
      10000,
    );
    assert.equal(status.aliveHits, 0,
      `old alive/401 flags must not be trusted: ${logs()}`);
    assert.equal(status.stats.hitsAlive, 0,
      `migrated stats must not keep the old alive count: ${JSON.stringify(status.stats)}`);
  } finally {
    child.kill();
  }
});

// ── end-to-end: single-slot portal accounts stay playable ──
await test('auto discovery: single-slot portals are probed once and keep channel variety', async () => {
  const liveStreams = [
    { stream_id: 1, name: 'EN: Sky Sports F1 4K', stream_icon: '', category_id: '1', epg_channel_id: 'skyf1', container_extension: 'ts' },
    { stream_id: 2, name: 'F1 TV - Race Feed', stream_icon: '', category_id: '1', epg_channel_id: 'f1race', container_extension: 'ts' },
    { stream_id: 3, name: 'F1 TV - Data Feed', stream_icon: '', category_id: '1', epg_channel_id: 'f1data', container_extension: 'ts' },
    { stream_id: 4, name: 'F1 TV - Race Feed ¹⁰⁸⁰ᵖ (ENG)', stream_icon: '', category_id: '1', epg_channel_id: 'f1race', container_extension: 'ts' },
    { stream_id: 5, name: 'F1 TV - Race Feed ¹⁰⁸⁰ᵖ ʰᵉᵛᶜ (ENG)', stream_icon: '', category_id: '1', epg_channel_id: 'f1race', container_extension: 'ts' },
  ];
  const liveCounts = new Map();
  // Alpha is already streaming to someone else, so its single slot answers
  // 401. Beta is free. Both accounts carry the same three channels: the list
  // must cover all three channels, not repeat one channel as six backups.
  const busyAccount = 'alpha';
  const fixtureServer = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${DIVERSITY_FIXTURE_PORT}`);
    if (u.pathname === '/player_api.php') {
      const action = u.searchParams.get('action');
      const user = u.searchParams.get('username') || '';
      res.setHeader('content-type', 'application/json');
      if (action === 'get_live_streams') { res.end(JSON.stringify(liveStreams)); return; }
      res.end(JSON.stringify({
        user_info: { auth: 1, status: 'Active', username: user, max_connections: '1' },
      }));
      return;
    }
    const live = /^\/live\/([^/]+)\/([^/]+)\/(\d+)\.ts$/.exec(u.pathname);
    if (live) {
      liveCounts.set(live[1], (liveCounts.get(live[1]) || 0) + 1);
      if (live[1] === busyAccount) {
        res.statusCode = 401;
        res.end('busy');
        return;
      }
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      return;
    }
    res.statusCode = 404;
    res.end('nope');
  });
  await new Promise((r) => fixtureServer.listen(DIVERSITY_FIXTURE_PORT, '127.0.0.1', r));

  const catalogFile = path.join(TMP, 'catalog-diversity.json');
  const harvestFile = path.join(TMP, 'harvest-diversity.json');
  fs.writeFileSync(catalogFile, JSON.stringify([
    { url: `http://127.0.0.1:${DIVERSITY_FIXTURE_PORT}`, username: 'alpha', password: 'p' },
    { url: `http://127.0.0.1:${DIVERSITY_FIXTURE_PORT}`, username: 'beta', password: 'p' },
  ]), 'utf8');
  try { fs.unlinkSync(harvestFile); } catch { /* first run */ }

  const { child, logs } = spawnServer({
    PORT: String(DIVERSITY_PORT),
    F1_CATALOG_FILE: catalogFile,
    F1_HARVEST_FILE: harvestFile,
    F1_TARGET_PORTALS: '2',
    F1_MAX_VERIFY: '4',
    F1_MAX_PER_PORTAL: '10',
    F1_REFRESH_MS: '600000',
    F1_AUTO_START: '1',
  });
  try {
    const base = `http://127.0.0.1:${DIVERSITY_PORT}`;
    const harvest = await waitForStatus(base, (s) => s.hits >= 6, 30000);

    // A max_connections=1 account must not receive a probe for every feed.
    assert.ok((liveCounts.get('alpha') || 0) <= 3,
      `alpha was probed ${liveCounts.get('alpha') || 0} times; logs: ${logs()}`);
    assert.ok((liveCounts.get('beta') || 0) <= 3,
      `beta was probed ${liveCounts.get('beta') || 0} times; logs: ${logs()}`);
    // The harvest verifies one feed, then rolling validation verifies the next
    // two on the same single-slot account.
    assert.equal(harvest.aliveHits, 3,
      `harvest plus rolling validation should verify three feeds, got ${harvest.aliveHits}`);

    const cat = await (await fetch(`${base}/catalog/movie/f1.json`)).json();
    const gp = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
    const gpAll = cat.metas.find((m) => m.name === 'Abu Dhabi GP - All Sources');
    assert.ok(gp && gpAll, `expected both GP items: ${cat.metas.map((m) => m.name).join(' | ')}`);
    const plain = await (await fetch(`${base}/stream/movie/${gp.id}.json`)).json();
    const all = await (await fetch(`${base}/stream/movie/${gpAll.id}.json`)).json();
    const plainReal = plain.streams.filter((s) => s.url);
    const allReal = all.streams.filter((s) => s.url);
    const accounts = plainReal.map((s) => new URL(s.url).pathname.split('/')[2]);
    const channels = plainReal.map((s) => format.channelKey(s.name.replace(/^\d+\. /, '')));
    assert.equal(plainReal.length, 3, `expected one entry per channel, got: ${plainReal.map((s) => s.name).join(' | ')}`);
    assert.deepEqual([...channels].sort(), ['f1 tv data feed', 'f1 tv race feed', 'sky sports f1'],
      `expected exactly three logical channels, got: ${plainReal.map((s) => s.name).join(' | ')}`);
    const plainNames = plainReal.map((s) => s.name);
    plainNames.forEach((name, index) => {
      assert.match(name, new RegExp(`^${index + 1}\\. `),
        `plain streams must be numbered in display order: ${plainNames.join(' | ')}`);
    });
    const allNames = allReal.map((s) => s.name);
    allNames.forEach((name, index) => {
      assert.match(name, new RegExp(`^${index + 1}\\. `),
        `All Sources streams must be numbered in display order: ${allNames.join(' | ')}`);
    });
    assert.ok(accounts.every((a) => a === 'beta'),
      `a busy single-slot account must not appear in Verified Only: ${accounts.join(', ')}`);
    assert.ok(accounts.filter((a) => a === 'alpha').length <= 1,
      `busy account occupies more than one entry: ${accounts.join(', ')}`);
    assert.equal(accounts[0], 'beta', `healthy account must rank first: ${accounts.join(', ')}`);
    assert.ok(!accounts.includes('alpha'), 'a busy account is unverified and stays out of Verified Only');
    assert.match(plain.streams[0].description, new RegExp(`Showing ${plainReal.length}\\b`),
      `status row must state how many streams are shown: ${plain.streams[0].description}`);

    assert.equal(allReal.length, harvest.hits, 'All Sources keeps every non-dead harvested feed');
    assert.ok(allReal.length > plainReal.length, 'All Sources includes backups');
    assert.match(all.streams[0].description, new RegExp(`Showing ${allReal.length}\\b`));
  } finally {
    child.kill();
    await new Promise((r) => fixtureServer.close(r));
  }
});

// ── end-to-end: analytics API, token gate, dashboard, /debug redaction ──
await test('end-to-end: analytics is token-gated and /debug is redacted', async () => {
  const analyticsFile = path.join(TMP, 'analytics-e2e.db');
  try { fs.unlinkSync(analyticsFile); } catch { /* first run */ }
  const TOKEN = 'analytics-test-token';
  const base = 'http://127.0.0.1:45994';
  const { child, logs } = spawnServer({
    PORT: '45994',
    F1_AUTO_START: '0',
    F1_ANALYTICS: '1',
    F1_ANALYTICS_TOKEN: TOKEN,
    F1_ADMIN_TOKEN: 'admin-test-token',
    F1_ANALYTICS_DB: analyticsFile,
    F1_ANALYTICS_SECRET: 'test-analytics-secret',
  });
  let second;
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { up = (await fetch(`${base}/status`)).ok; } catch { /* not yet */ }
      if (!up) await wait(200);
    }
    assert.ok(up, `server did not start: ${logs()}`);

    // A config-bearing addon request, forwarded from a client address.
    const cfg = encodeConfig({
      autoDiscover: false,
      xtreamUrl: 'http://portal.example:8080',
      xtreamUser: 'leak-user',
      xtreamPass: 'leak-pass',
    });
    const man = await fetch(`${base}/${cfg}/manifest.json`, {
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });
    assert.equal(man.status, 200);

    await wait(600);
    const api = await (await fetch(`${base}/analytics.json?days=30&token=${TOKEN}`)).json();
    assert.equal(api.ok, true, JSON.stringify(api));
    assert.equal(api.series.length, 30);
    assert.equal(api.timezone, 'UTC');
    assert.ok(api.today.uniques >= 1, `expected a recorded visitor: ${JSON.stringify(api.today)}`);
    assert.ok(api.active.visitorDays >= 1);

    const wrong = await fetch(`${base}/analytics.json?token=wrong`);
    assert.equal(wrong.status, 401);
    const missing = await fetch(`${base}/analytics.json`);
    assert.equal(missing.status, 401);
    const bearer = await fetch(`${base}/analytics.json`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(bearer.status, 200);

    // The read-only token and the admin token are not interchangeable.
    const crossAdmin = await fetch(`${base}/admin/refresh?token=${TOKEN}`);
    assert.equal(crossAdmin.status, 401, 'analytics token must not force a harvest');
    const crossAnalytics = await fetch(`${base}/analytics.json?token=admin-test-token`);
    assert.equal(crossAnalytics.status, 401, 'admin token must not open analytics');

    const pageRes = await fetch(`${base}/analytics?token=${TOKEN}`);
    const html = await pageRes.text();
    assert.equal(pageRes.status, 200);
    assert.match(html, /Stream visitor days/);
    assert.match(html, /No stream pulls yet/, 'a manifest visit alone is not a stream pull');
    assert.match(html, /All addon visitors/);
    assert.match(html, /Daily-only hashes/);
    assert.match(html, /View daily numbers/);
    assert.ok(!html.includes('class="bar-hit"'), 'a zero-stream window must not draw an empty chart');
    assert.ok(!html.includes('203.0.113.7'), 'raw address must not reach the dashboard');

    assert.match(html, /id="refresh-open"[^>]*>Force Refresh</);
    assert.match(html, /<dialog[^>]*id="refresh-dialog"/);
    assert.match(html, /<form id="refresh-form" method="dialog"/, 'a no-JS submit must never place the admin token in the URL');
    assert.match(html, /for="refresh-token"/);
    assert.match(html, /type="password"/);
    assert.match(html, /harvest admin token/i);
    assert.match(html, /different from the analytics token/i);
    assert.match(html, /id="refresh-result" aria-live="polite"/);
    assert.match(html, /<script type="module" src="\/ui\/harvest-refresh\.js"><\/script>/);
    assert.ok(!html.includes('localStorage') && !html.includes('sessionStorage'), 'admin token must never be persisted');
    const refreshModule = await fetch(`${base}/ui/harvest-refresh.js`);
    assert.equal(refreshModule.status, 200);
    assert.match(refreshModule.headers.get('content-type') || '', /javascript/);
    assert.match(refreshModule.headers.get('cache-control') || '', /no-store/);

    const dbg = await (await fetch(`${base}/debug`)).json();
    assert.equal(dbg.analytics.enabled, true);
    const trace = JSON.stringify(dbg.recentRequests);
    assert.ok(!trace.includes(cfg), 'the config segment leaked into /debug');
    assert.ok(!trace.includes('leak-pass'), 'credentials leaked into /debug');
    assert.ok(!trace.includes('admin-test-token'), 'admin token leaked into /debug');
    assert.ok(trace.includes('<config:redacted>'), 'config path should be visibly redacted');
    assert.ok(trace.includes('token=<redacted>'), 'query tokens should be visibly redacted');

    // With no token configured the whole surface is disabled, like /admin.
    second = spawnServer({
      PORT: '45998',
      F1_AUTO_START: '0',
      F1_ANALYTICS: '1',
      F1_ANALYTICS_TOKEN: '',
      F1_ANALYTICS_DB: analyticsFile,
    }).child;
    let up2 = false;
    for (let i = 0; i < 60 && !up2; i++) {
      try { up2 = (await fetch('http://127.0.0.1:45998/status')).ok; } catch { /* not yet */ }
      if (!up2) await wait(200);
    }
    assert.ok(up2, 'second server did not start');
    const disabled = await fetch('http://127.0.0.1:45998/analytics.json?token=anything');
    assert.equal(disabled.status, 404);
  } finally {
    child.kill();
    second?.kill();
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
