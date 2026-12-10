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
const CHANNELS_PORT = 45995;
const INVALID_CONFIG_PORT = 45989;
const LEGACY_PORT = 45999;
const METRICS_PORT = 45988;
const METRICS_FIXTURE_PORT = 45987;
const TMP = path.join(os.tmpdir(), 'f1-addon-tests');
fs.mkdirSync(TMP, { recursive: true });

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function encodeRawConfig(config) {
  return Buffer.from(JSON.stringify(config), 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function runJsonScript(script, env = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0, `child failed: ${stderr}`);
  return JSON.parse(stdout);
}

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
    if (req.url === '/network-failure') {
      req.socket.destroy();
      return;
    }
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
    assert.equal((await probeStream(`${base}/network-failure`)).state, 'unknown',
      'a transport failure is inconclusive, not confirmed death');
    assert.equal((await probeStream(`${base}/live`)).state, 'alive');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('playback health: HLS needs a segment, TS works, TTL is 30 minutes', async () => {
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
    const { playbackProbeUrl } = await import('../src/playback-health.js');
    assert.equal(playbackProbeUrl({ source: 'auto', url: `${base}/raw.ts` }), `${base}/raw.m3u8`,
      'harvest source casing must not bypass HLS playback probing');
    const now = Date.now();
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - 5 * 60e3 }, now), true);
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - 31 * 60e3 }, now), false,
      'a 31-minute-old pass is outside the 30-minute window');
    assert.equal(isRecentlyVerified({ alive: true, probedAt: now - 29 * 60e3 }, now), true,
      'a 29-minute-old pass is still inside the 30-minute window');
    assert.equal(isRecentlyVerified({ alive: null, probedAt: now - 5 * 60e3 }, now), false);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('playback health: detailed refresh is due at 25 minutes but verified for 30', async () => {
  const {
    isDueForValidation, isRecentlyVerified, nextValidationAt, REVERIFY_AFTER_MS,
  } = await import('../src/playback-health.js');
  const rolling = await import('../src/rolling-validation.js');
  const now = Date.now();
  assert.equal(REVERIFY_AFTER_MS, 25 * 60e3);
  assert.equal(rolling.nextValidationAt, nextValidationAt);

  const healthy = { alive: true, probedAt: now - 25 * 60e3, detail: 'ts-ok' };
  assert.equal(isDueForValidation(healthy, now), true, 'a 25-minute pass is due for refresh');
  assert.equal(isRecentlyVerified(healthy, now), true, 'the same pass remains Verified Only');
  assert.equal(isDueForValidation({ ...healthy, probedAt: now - 24 * 60e3 }, now), false);
  assert.equal(isRecentlyVerified({ ...healthy, probedAt: now - 29 * 60e3 }, now), true);
  assert.equal(isRecentlyVerified({ ...healthy, probedAt: now - 31 * 60e3 }, now), false);
  assert.equal(nextValidationAt(healthy, now), healthy.probedAt + 25 * 60e3);

  const dead = { alive: false, probedAt: now - 30 * 60e3, recheckedAt: now - 10 * 60e3, detail: 'http-404' };
  assert.equal(nextValidationAt(dead, now), dead.recheckedAt + 15 * 60e3);
  const busy = { alive: null, probedAt: now - 10 * 60e3, recheckedAt: now - 2 * 60e3, detail: 'http-401' };
  assert.equal(nextValidationAt(busy, now), busy.recheckedAt + 5 * 60e3);
  const unknown = { alive: null, probedAt: now - 30e3, detail: 'timeout' };
  assert.equal(nextValidationAt(unknown, now), unknown.probedAt + 60e3);
  assert.equal(nextValidationAt({ alive: null, probedAt: null, detail: null }, now), now);
});
await test('media metadata: HLS selects the largest resolution and default audio language', async () => {
  const { parseHlsMetadata, normalizeLanguageCode, languageDisplayName } = await import('../src/media-metadata.js');
  const parsed = parseHlsMetadata(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160
high.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-ara",LANGUAGE="ara"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-eng",LANGUAGE="en-US",DEFAULT=YES
`);
  assert.equal(parsed.width, 3840);
  assert.equal(parsed.height, 2160);
  assert.deepEqual(parsed.languages, ['ara', 'eng']);
  assert.equal(parsed.defaultLanguage, 'eng');
  assert.equal(parsed.resolutionSource, 'hls');
  assert.equal(parsed.languageSource, 'hls');
  assert.equal(normalizeLanguageCode('pt-BR'), 'por');
  assert.equal(normalizeLanguageCode('english'), 'eng');
  assert.equal(languageDisplayName('eng'), 'English');
  assert.equal(languageDisplayName('ara'), 'Arabic');
});

await test('media metadata: TS PMT and H264 SPS expose actual resolution and audio', async () => {
  const { parseTsMetadata } = await import('../src/media-metadata.js');
  const parsed = parseTsMetadata(metadataTsSegment());
  assert.equal(parsed.width, 1920);
  assert.equal(parsed.height, 1080);
  assert.deepEqual(parsed.languages, ['eng']);
  assert.equal(parsed.defaultLanguage, 'eng');
  assert.equal(parsed.resolutionSource, 'ts-h264');
  assert.equal(parsed.languageSource, 'ts-pmt');
});

await test('media metadata: TS adaptation fields and unknown audio codes are handled', async () => {
  const { parseTsMetadata, languageDisplayName } = await import('../src/media-metadata.js');
  const { applyDetailedResult } = await import('../src/playback-health.js');
  const segment = metadataTsSegment();
  // Replace the PMT's `eng` code with this feed's nonstandard `qae` code.
  segment[217] = 0x71;
  segment[218] = 0x61;
  segment[219] = 0x65;
  const originalPes = segment.subarray(564, 752);
  const adapted = Buffer.alloc(188, 0xff);
  adapted[0] = originalPes[0];
  adapted[1] = originalPes[1];
  adapted[2] = originalPes[2];
  adapted[3] = 0x30; // adaptation field + payload
  adapted[4] = 7;    // seven adaptation bytes before the PES start code
  for (let i = 4; i < originalPes.length; i += 1) adapted[i + 8] = originalPes[i];
  const adaptedSegment = Buffer.concat([
    segment.subarray(0, 564), adapted, segment.subarray(752),
  ]);
  const parsed = parseTsMetadata(adaptedSegment);
  assert.equal(parsed.width, 1920);
  assert.equal(parsed.height, 1080);
  assert.deepEqual(parsed.languages, ['und']);
  assert.equal(parsed.defaultLanguage, 'und');
  assert.equal(languageDisplayName('und'), 'Unknown');
  const feed = applyDetailedResult({}, {
    state: 'alive', status: 200, detail: 'ts-ok', media: parsed,
  });
  assert.equal(feed.lang, 'unknown', 'unknown audio must not inherit an English label');
});

await test('media metadata: malformed and truncated input returns no evidence', async () => {
  const { parseHlsMetadata, parseTsMetadata } = await import('../src/media-metadata.js');
  const hls = parseHlsMetadata('#EXTM3U\n');
  assert.equal(hls.width, null);
  assert.equal(hls.height, null);
  assert.deepEqual(hls.languages, []);
  const ts = parseTsMetadata(Buffer.from([0x47, 0x00, 0x00]));
  assert.equal(ts.width, null);
  assert.equal(ts.height, null);
  assert.deepEqual(ts.languages, []);
  assert.doesNotThrow(() => parseTsMetadata(metadataTsSegment().subarray(0, 200)));
});
await test('playback health: detailed HLS probes capture TS resolution and language', async () => {
  const { probePlayback } = await import('../src/playback-health.js');
  const server = http.createServer((req, res) => {
    if (req.url === '/master.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n/media.m3u8\n');
      return;
    }
    if (req.url === '/media.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(metadataTsSegment());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const result = await probePlayback(`${base}/master.m3u8`);
    assert.equal(result.state, 'alive');
    assert.equal(result.media.width, 1920);
    assert.equal(result.media.height, 1080);
    assert.deepEqual(result.media.languages, ['eng']);
    assert.equal(result.media.defaultLanguage, 'eng');
    assert.equal(result.media.resolutionSource, 'ts-h264');
    assert.equal(result.media.languageSource, 'ts-pmt');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('harvest merge: media evidence survives unprobed hits and later failed results', async () => {
  const { applyDetailedResult } = await import('../src/playback-health.js');
  const { probePortal } = await import('../src/harvester.js');
  const now = Date.now();
  const base = 'http://127.0.0.1:1';
  const url = `${base}/live/u/p/1.ts`;
  const evidence = {
    width: 1920,
    height: 1080,
    languages: ['eng'],
    defaultLanguage: 'eng',
    mediaInfoAt: now - 60e3,
    resolutionSource: 'ts-h264',
    languageSource: 'ts-pmt',
    lang: 'en',
  };
  const feed = {
    alive: true,
    probedAt: now - 5 * 60e3,
    recheckedAt: now - 60e3,
    detail: 'ts-ok',
    ...evidence,
  };
  applyDetailedResult(feed, { state: 'dead', status: 404, detail: 'http-404' }, now);
  for (const [key, value] of Object.entries(evidence)) assert.deepEqual(feed[key], value, `lost ${key}`);

  applyDetailedResult(feed, {
    state: 'alive', status: 200, detail: 'hls-segment-ok',
    media: {
      width: 1280, height: 720, languages: ['ara'], defaultLanguage: 'ara',
      resolutionSource: 'hls', languageSource: 'hls',
    },
  }, now + 1000);
  assert.equal(feed.width, 1280);
  assert.equal(feed.height, 720);
  assert.deepEqual(feed.languages, ['ara']);
  assert.equal(feed.defaultLanguage, 'ara');
  assert.equal(feed.lang, 'other');
  assert.equal(feed.mediaInfoAt, now + 1000);

  const previousAlive = new Map([[url, {
    alive: true, probedAt: now, recheckedAt: now, detail: 'ts-ok', ...evidence,
  }]]);
  const out = await probePortal(
    { url: base, username: 'u', maxConnections: '1' },
    [{ name: 'Sky Sports F1', source: 'auto', url, alive: null }],
    previousAlive,
  );
  for (const [key, value] of Object.entries(evidence)) assert.deepEqual(out[0][key], value, `unprobed hit lost ${key}`);
});
await test('rolling validation: batches, busy states, and serial per-account probes', async () => {
  const harvestFile = path.join(TMP, 'harvest-rolling.json');
  const active = new Map();
  const maxActive = new Map();
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    requestCount += 1;
    const hls = /^\/live\/([^/]+)\/\d+\.m3u8$/.exec(req.url);
    if (hls) {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n#EXTINF:10,\n${req.url.replace(/\.m3u8$/, '.ts')}\n`);
      return;
    }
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
    if (req.url === '/busy.m3u8' || req.url === '/busy.ts') {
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
    assert.equal(afterFirst.filter((h) => h.alive === true).length, 7,
      'the first invocation drains every currently due bounded batch');
    assert.equal(afterFirst.filter((h) => h.alive === null).length, 1,
      'only the busy feed remains unverified');
    assert.equal(afterSecond.filter((h) => h.alive === true).length, 7,
      'later invocations preserve fresh health without another full pass');
    assert.equal(requestCount, 15, 'later invocations make no duplicate media requests');
    assert.equal(afterThird.filter((h) => h.detail === 'http-401').length, 1,
      'a 401 retains its real detail and busy state, not dead');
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
await test('auto-only rolling validation: user-health exports are gone', async () => {
  const rolling = await import('../src/rolling-validation.js');
  assert.equal(rolling.applyUserHealth, undefined);
  assert.equal(rolling.validateUserCandidates, undefined);
  assert.equal(typeof rolling.startRollingValidation, 'function');
  assert.equal(typeof rolling.isDueForValidation, 'function');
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
      { ...hit('stale', true, now - 31 * 60e3, 'ts-ok'), recheckedAt: now - 60e3 },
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
    assert.match(plainReal[0].description, /HD · English · LIVE\n\(✅ \d+ mins? ago\) · Source: 127\.0\.0\.1/);
    const allReal = all.filter((s) => s.url);
    assert.equal(allReal.length, 3, 'All Sources keeps fresh, stale, and unknown backups');
    assert.match(allReal.find((s) => s.name.includes('stale')).description, /\(✔️ 1 min ago\) · Source: 127\.0\.0\.1/,
      'a lightweight marker never makes the stale detailed pass eligible for plain Verified Only');
    assert.match(allReal.find((s) => s.name.includes('fresh')).description, /\(✅ \d+ mins? ago\) · Source: 127\.0\.0\.1/);
    assert.match(allReal.find((s) => s.name.includes('unknown')).description, /\(unverified\) · Source: 127\.0\.0\.1/);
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
  const rechecked = Date.now() - 60e3;
  const busyRechecked = Date.now() - 6 * 60e3;
  const previousAlive = new Map([
    [`${base}/busy.ts`, { alive: true, probedAt: recent, recheckedAt: rechecked, detail: 'ts-ok' }],
    [`${base}/live/u/p/2.ts`, { alive: true, probedAt: recent, recheckedAt: rechecked, detail: 'ts-ok' }],
    [`${base}/live/u/p/3.ts`, { alive: null, probedAt: recent, recheckedAt: busyRechecked, detail: 'busy' }],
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
    assert.equal(out[0].detail, 'ts-ok', 'a recent pass is retained without another probe');
    assert.equal(out[0].recheckedAt, rechecked, 'the recent-pass branch preserves recheck history');
    assert.equal(out[1].alive, true, 'a recent detailed pass is not erased by a later harvest');
    assert.equal(out[1].probedAt, recent, 'the original verification timestamp survives');
    assert.equal(out[1].detail, 'ts-ok', 'the detailed evidence survives');
    assert.equal(out[1].recheckedAt, rechecked, 'the unprobed-sibling branch preserves recheck history');
    assert.equal(out[2].detail, 'http-401', 'a reachable busy probe retains its real detail');
    assert.equal(out[2].alive, null, 'busy remains unknown rather than dead');
    assert.equal(out[2].recheckedAt, busyRechecked, 'the busy branch preserves recheck history');
    assert.equal(requests, 1, 'recent passes are skipped, while the unknown busy feed is retried');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('auto rolling validation: overlapping passes stay serial and respect backoff', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { getHits } = await import('../src/harvester.js');
  let active = 0;
  let maxActive = 0;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      if (req.url.endsWith('.m3u8')) {
        res.setHeader('content-type', 'application/x-mpegurl');
        res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
      } else {
        res.setHeader('content-type', 'video/mp2t');
        res.end(tsBytes());
      }
      active -= 1;
    }, 60);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidate = {
    name: 'Sky Sports F1', source: 'auto', url: `${base}/live/alpha/p/user.ts`, alive: null, probedAt: null,
    portal: { url: base, username: 'alpha', maxConnections: '1' },
  };
  try {
    getHits().splice(0, getHits().length, candidate);
    const first = startRollingValidation();
    const second = startRollingValidation();
    assert.equal(first, second, 'overlapping rolling passes share the in-flight promise');
    await Promise.all([first, second]);
    assert.equal(requests, 2, 'the queued pass sees fresh health and does not repeat the HLS probe');
    assert.equal(maxActive, 1, 'one auto account is never probed concurrently');
    assert.equal(candidate.alive, true, 'the completed rolling pass updates auto health');
    const before = requests;
    getHits().splice(0, getHits().length, candidate, {
      name: 'Sky Sports F1', source: 'auto', url: `${base}/live/alpha/p/dead.ts`,
      alive: false, probedAt: Date.now(), detail: 'http-404',
      portal: { url: base, username: 'alpha', maxConnections: '1' },
    });
    await startRollingValidation();
    assert.equal(requests, before, 'a dead auto feed is not retried inside 15 minutes');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: a harvest during a run cannot orphan health updates', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { getHits } = await import('../src/harvester.js');
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      if (req.url.endsWith('.m3u8')) {
        res.setHeader('content-type', 'application/x-mpegurl');
        res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
        return;
      }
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
await test('probe scheduler: disjoint auto accounts share two slots and drain pending work', async () => {
  const { canonicalAccountKey, scheduleProbe } = await import('../src/probe-scheduler.js');
  let active = 0;
  let maxActive = 0;
  const activeByAccount = new Map();
  const maxByAccount = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    const account = req.url.split('/')[1];
    requests.push(req.url);
    active += 1;
    maxActive = Math.max(maxActive, active);
    activeByAccount.set(account, (activeByAccount.get(account) ?? 0) + 1);
    maxByAccount.set(account, Math.max(maxByAccount.get(account) ?? 0, activeByAccount.get(account)));
    setTimeout(() => {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      active -= 1;
      activeByAccount.set(account, activeByAccount.get(account) - 1);
    }, 50);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidate = (account, id) => ({
    name: `Sky Sports F1 ${id}`, source: 'auto',
    url: `${base}/${account}/${id}.ts`, alive: null, probedAt: null,
    portal: { url: base, username: account, maxConnections: '1' },
  });
  const run = (account, id) => {
    const feed = candidate(account, id);
    return scheduleProbe(canonicalAccountKey(feed), () => probeStream(feed.url));
  };
  try {
    await Promise.all([
      run('alpha', 1),
      run('beta', 2),
      run('alpha', 3),
      run('gamma', 4),
    ]);
    assert.ok(maxActive <= 2, `global probe concurrency must not exceed two accounts, got ${maxActive}`);
    for (const [account, maximum] of maxByAccount) {
      assert.equal(maximum, 1, `${account} must remain serialized`);
    }
    assert.equal(new Set(requests).size, 4, 'every queued auto probe drains exactly once');
    assert.ok(requests.some((url) => url.endsWith('/alpha/3.ts')), 'same-account pending work is not dropped');
    assert.ok(requests.some((url) => url.endsWith('/gamma/4.ts')), 'the saturated third account eventually runs');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('rolling validation: continuous drain completes all bounded batches', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { getHits } = await import('../src/harvester.js');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    if (req.url.endsWith('.m3u8')) {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/segment.ts\n');
      return;
    }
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
    assert.equal(getHits().filter((h) => h.alive === true).length, 15,
      'one invocation drains every bounded batch');
    assert.equal(requests, 30, 'each healthy HLS feed fetches one playlist and one segment');
    for (let i = 0; i < 4; i += 1) await startRollingValidation();
    assert.equal(requests, 30, 'fresh feeds are not re-probed by later invocations');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('rolling validation: busy stops the current account batch and resumes remaining work after cooldown', async () => {
  const { startRollingValidation, stopRollingValidation } = await import('../src/rolling-validation.js');
  const { runAccountProbe, isAccountBusy } = await import('../src/probe-scheduler.js');
  const { getHits } = await import('../src/harvester.js');
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/first.m3u8') {
      res.statusCode = 401;
      res.end('busy');
      return;
    }
    if (req.url === '/second.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/second.ts\n');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const portal = { url: base, username: 'rolling-busy', maxConnections: '1' };
  const hit = (id) => ({
    id, name: `Sky Sports F1 ${id}`, source: 'auto', alive: null, probedAt: null,
    url: `${base}/${id}.ts`, lang: 'en', quality: 'HD', priority: 100, portal, streamId: id,
  });
  const first = hit('first');
  const second = hit('second');
  try {
    getHits().splice(0, getHits().length, first, second);
    await startRollingValidation();
    assert.deepEqual(requests, ['/first.m3u8'], 'busy stops the remainder of this account batch');
    assert.equal(second.probedAt, null, 'the second feed remains unprobed');
    assert.equal(isAccountBusy(first), true);

    await runAccountProbe(first, 'detailed', async () => ({ state: 'busy', status: 401 }), Date.now() - 6 * 60e3);
    await startRollingValidation();
    assert.equal(second.alive, true, 'the retained feed validates after cooldown');
    assert.ok(requests.includes('/second.m3u8') && requests.includes('/second.ts'));
  } finally {
    stopRollingValidation();
    await new Promise((r) => server.close(r));
  }
});

await test('rolling validation: unknown work schedules one wake and stop prevents stale probing', async () => {
  const { startRollingValidation, stopRollingValidation } = await import('../src/rolling-validation.js');
  const { getProbeTelemetry } = await import('../src/probe-telemetry.js');
  const { getHits } = await import('../src/harvester.js');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.setHeader('content-type', 'text/plain');
    res.end('not a playlist');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = {
    id: 'unknown', name: 'Sky Sports F1 unknown', source: 'auto', alive: null, probedAt: null,
    url: `${base}/unknown.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'unknown-wake', maxConnections: '1' }, streamId: 1,
  };
  try {
    getHits().splice(0, getHits().length, hit);
    await startRollingValidation();
    assert.equal(requests, 1);
    assert.equal(hit.alive, null);
    assert.equal(getProbeTelemetry().rolling.nextWakeAt, hit.probedAt + 60e3);
    await wait(1100);
    assert.equal(requests, 1, 'unknown retry does not become a tight loop');
    stopRollingValidation();
    assert.equal(getProbeTelemetry().rolling.nextWakeAt, null);
    await wait(61_000);
    assert.equal(requests, 1, 'a stopped wake-up never probes stale work');
  } finally {
    stopRollingValidation();
    await new Promise((r) => server.close(r));
  }
});

await test('non-detailed recheck: verified feeds are checked every 15 minutes and at T-2', async () => {
  const { runNonDetailedRecheck } = await import('../src/non-detailed-recheck.js');
  const { getHits } = await import('../src/harvester.js');
  const now = Date.now();
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = {
    id: 'verified', name: 'Sky Sports F1', source: 'auto', alive: true, probedAt: now - 3600e3,
    detail: 'ts-ok', recheckedAt: now - 16 * 60e3,
    url: `${base}/verified.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'u', maxConnections: '1' }, streamId: 1,
  };
  try {
    getHits().splice(0, getHits().length, hit);
    await runNonDetailedRecheck();
    assert.equal(requests, 1, 'a feed older than 15 minutes is rechecked');
    assert.ok(hit.recheckedAt > now, 'the recheck timestamp is refreshed');
    assert.equal(hit.probedAt, now - 3600e3, 'a valid same-pass recheck preserves detailed verification');
    assert.match(buildStream(hit, { url: hit.url, live: true }).description, /\(✔️ 0 mins ago\)/,
      'a valid same-pass lightweight success retains its All Sources marker');
    await runNonDetailedRecheck();
    assert.equal(requests, 1, 'a fresh recheck is not repeated immediately');
    hit.recheckedAt = now - 16 * 60e3;
    await runNonDetailedRecheck({ start: new Date(now + 90e3), id: 'next-race' });
    assert.equal(requests, 2, 'the T-2 minute session check runs once');
    await runNonDetailedRecheck({ start: new Date(now + 90e3), id: 'next-race' });
    assert.equal(requests, 2, 'the same T-2 check is not repeated');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('non-detailed recheck: a failed recheck marks the feed dead', async () => {
  const { runNonDetailedRecheck } = await import('../src/non-detailed-recheck.js');
  const { getHits } = await import('../src/harvester.js');
  const now = Date.now();
  const server = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = {
    id: 'verified', name: 'Sky Sports F1', source: 'auto', alive: true, probedAt: now - 16 * 60e3,
    detail: 'ts-ok', recheckedAt: now - 16 * 60e3,
    url: `${base}/dead.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: 'u', maxConnections: '1' }, streamId: 1,
  };
  try {
    getHits().splice(0, getHits().length, hit);
    await runNonDetailedRecheck();
    assert.equal(hit.alive, false, 'a failed recheck removes the feed from Verified Only');
    assert.equal(hit.detail, 'http-404', 'the dead reason is retained');
    assert.equal(hit.probedAt, now - 16 * 60e3, 'a failed recheck never changes the detailed timestamp');
    const { isDueForValidation } = await import('../src/rolling-validation.js');
    assert.equal(isDueForValidation(hit, hit.recheckedAt + 14 * 60e3), false);
    assert.equal(isDueForValidation(hit, hit.recheckedAt + 15 * 60e3), true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
await test('non-detailed recheck: stale success cannot resurrect a newer rolling-dead pass', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const harvestFile = path.join(TMP, 'harvest-recheck-rolling-dead-race.json');
  try {
    const result = await runJsonScript(`
      import { getHits } from ${JSON.stringify(entry('harvester.js'))};
      import { startRollingValidation } from ${JSON.stringify(entry('rolling-validation.js'))};
      import { runNonDetailedRecheck } from ${JSON.stringify(entry('non-detailed-recheck.js'))};
      import { isRecentlyVerified } from ${JSON.stringify(entry('playback-health.js'))};
      import { findSessionStreams } from ${JSON.stringify(entry('session-streams.js'))};
      const now = Date.now();
      const originalProbedAt = now - 31 * 60e3;
      const originalRecheckedAt = now - 16 * 60e3;
      const media = [];
      let releaseRolling;
      let rollingStartedResolve;
      const rollingStarted = new Promise((resolve) => { rollingStartedResolve = resolve; });
      const ts = Buffer.alloc(188 * 4);
      for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
      globalThis.fetch = async (url) => {
        const value = String(url);
        media.push(value);
        if (value.endsWith('.m3u8')) {
          rollingStartedResolve();
          await new Promise((resolve) => { releaseRolling = resolve; });
          return new Response('missing', { status: 404 });
        }
        return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
      };
      const hit = {
        id: 'race', name: 'Sky Sports F1', source: 'auto', alive: true,
        probedAt: originalProbedAt, recheckedAt: originalRecheckedAt, detail: 'hls-segment-ok',
        url: 'http://race.test/live/u/p/1.ts', lang: 'en', quality: 'HD', priority: 100,
        portal: { url: 'http://race.test', username: 'u', maxConnections: '1' }, streamId: 1,
      };
      getHits().splice(0, getHits().length, hit);
      const rolling = startRollingValidation();
      await rollingStarted;
      const recheck = runNonDetailedRecheck({ start: new Date(now + 3600e3), id: 'not-imminent' });
      releaseRolling();
      await Promise.all([rolling, recheck]);
      const current = getHits().find((item) => item.url === hit.url);
      const session = {
        shortName: 'Test GP', raceName: 'Test Grand Prix', circuit: 'Test Circuit',
        label: 'Race', type: 'Race', start: new Date(now - 3600e3), end: new Date(now + 3600e3),
      };
      const plain = await findSessionStreams({
        autoDiscover: true, englishOnly: false, probe: false, epg: false, maxStreams: 20, firstRunWaitMs: 0,
      }, session, { fast: true });
      process.stdout.write(JSON.stringify({
        current, originalProbedAt, originalRecheckedAt, media,
        recentlyVerified: isRecentlyVerified(current),
        playable: plain.filter((stream) => stream.url).map((stream) => stream.url),
      }));
    `, { F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' });
    assert.ok(result.current.probedAt > result.originalProbedAt, 'the rolling detailed dead result is newer');
    assert.equal(result.current.detail, 'http-404');
    assert.equal(result.current.alive, false, 'late lightweight success cannot resurrect detailed death');
    assert.equal(result.current.recheckedAt, result.originalRecheckedAt,
      'a stale lightweight result cannot overwrite the newer detailed pass');
    assert.equal(result.recentlyVerified, false, 'the dead feed is not recently verified');
    assert.deepEqual(result.playable, [], 'plain Verified Only exposes no playable row for the dead feed');
  } finally {
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});
await test('probe scheduler: saturated work drains and rejection does not wedge later work', async () => {
  const { scheduleProbe } = await import('../src/probe-scheduler.js');
  const events = [];
  let releaseA;
  let rejectB;
  const firstA = scheduleProbe('account-a', () => new Promise((resolve) => {
    events.push('a1');
    releaseA = resolve;
  }));
  const failedB = scheduleProbe('account-b', () => new Promise((_, reject) => {
    events.push('b1');
    rejectB = reject;
  }));
  const queuedC = scheduleProbe('account-c', async () => { events.push('c1'); });
  const queuedA = scheduleProbe('account-a', async () => { events.push('a2'); });
  await wait(20);
  assert.deepEqual([...events].sort(), ['a1', 'b1'], 'the third account waits for a global slot');
  releaseA();
  rejectB(new Error('injected probe failure'));
  const settled = await Promise.allSettled([firstA, failedB, queuedC, queuedA]);
  assert.deepEqual(settled.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.ok(events.includes('c1'), 'the third account eventually runs');
  assert.ok(events.includes('a2'), 'work queued behind an active account is not dropped');
});

await test('probe scheduler: busy cooldown retains queued work and records aggregate metrics', async () => {
  const {
    runAccountProbe, scheduleProbe, accountBusyUntil, schedulerStats,
  } = await import('../src/probe-scheduler.js');
  const { getProbeTelemetry } = await import('../src/probe-telemetry.js');
  const suffix = `${Date.now()}-${Math.random()}`;
  const accountA = `cooldown-a-${suffix}`;
  const accountB = `cooldown-b-${suffix}`;
  const before = getProbeTelemetry().detailed;

  await runAccountProbe(accountA, 'detailed', async () => {
    await wait(8);
    return { state: 'busy', status: 401 };
  });
  assert.ok(accountBusyUntil(accountA) > Date.now() + 4 * 60e3);

  let aRuns = 0;
  let bRuns = 0;
  const pendingA = scheduleProbe(accountA, async () => { aRuns += 1; });
  await scheduleProbe(accountB, async () => { bRuns += 1; });
  await wait(20);
  assert.equal(bRuns, 1, 'an unrelated account uses an available global slot');
  assert.equal(aRuns, 0, 'the busy account stays paused');
  assert.ok(schedulerStats().queuedTasks >= 1, 'busy-account work remains queued');

  await runAccountProbe(accountA, 'detailed', async () => ({ state: 'busy', status: 401 }), Date.now() - 6 * 60e3);
  await pendingA;
  assert.equal(aRuns, 1, 'retained work drains after the cooldown');

  const after = getProbeTelemetry().detailed;
  assert.equal(after.count, before.count + 2);
  assert.equal(after.states.busy, before.states.busy + 2);
  assert.ok(after.totalMs >= before.totalMs);
  assert.ok(after.lastMs >= 0 && after.maxMs >= after.lastMs);
  assert.equal(after.averageMs, after.totalMs / after.count);
  const publicShape = JSON.stringify({ ...getProbeTelemetry(), scheduler: schedulerStats() });
  assert.ok(!publicShape.includes(accountA) && !publicShape.includes(accountB));
});

await test('probe scheduler: busy stops an active account without rejecting its remainder', async () => {
  const { runAccountProbe, scheduleProbe, isAccountBusy } = await import('../src/probe-scheduler.js');
  const account = `active-busy-${Date.now()}-${Math.random()}`;
  let secondRan = false;
  const first = scheduleProbe(account, async () => {
    await runAccountProbe(account, 'detailed', async () => ({ state: 'busy', status: 429 }));
  });
  const second = scheduleProbe(account, async () => { secondRan = true; });
  await first;
  await wait(20);
  assert.equal(isAccountBusy(account), true);
  assert.equal(secondRan, false, 'the active account stops after its busy result');

  await runAccountProbe(account, 'detailed', async () => ({ state: 'busy', status: 429 }), Date.now() - 6 * 60e3);
  await second;
  assert.equal(secondRan, true, 'the queued remainder settles after cooldown');
});

await test('probe scheduler: rolling, recheck, and cached auto probes share canonical account limits', async () => {
  const { startRollingValidation } = await import('../src/rolling-validation.js');
  const { canonicalAccountKey, scheduleProbe } = await import('../src/probe-scheduler.js');
  const { runNonDetailedRecheck } = await import('../src/non-detailed-recheck.js');
  const { getHits } = await import('../src/harvester.js');
  const activeByAccount = new Map();
  const maxByAccount = new Map();
  const requests = [];
  let activeGlobal = 0;
  let maxGlobal = 0;
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://fixture.test');
    const live = /^\/live\/([^/]+)\//.exec(parsed.pathname);
    const account = live?.[1] ?? parsed.searchParams.get('account') ?? 'unknown';
    requests.push(parsed.pathname + parsed.search);
    activeGlobal += 1;
    maxGlobal = Math.max(maxGlobal, activeGlobal);
    activeByAccount.set(account, (activeByAccount.get(account) ?? 0) + 1);
    maxByAccount.set(account, Math.max(maxByAccount.get(account) ?? 0, activeByAccount.get(account)));
    setTimeout(() => {
      if (parsed.pathname.endsWith('.m3u8')) {
        res.setHeader('content-type', 'application/x-mpegurl');
        res.end(`#EXTM3U\n#EXTINF:10,\n/segment.ts?account=${account}\n`);
      } else {
        res.setHeader('content-type', 'video/mp2t');
        res.end(tsBytes());
      }
      activeGlobal -= 1;
      activeByAccount.set(account, activeByAccount.get(account) - 1);
    }, 45);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const now = Date.now();
  const hit = (account, id) => ({
    id: `${account}-${id}`, name: `Sky Sports F1 ${id}`, source: 'aUtO', alive: null, probedAt: null,
    url: `${base}/live/${account}/p/${id}.ts`, lang: 'en', quality: 'HD', priority: 100,
    portal: { url: base, username: account, maxConnections: '2' }, streamId: id,
  });
  const alpha = hit('alpha', 1);
  const beta = {
    // Rolling retains this recent pass, leaving the same pass for the recheck.
    ...hit('beta', 2), alive: true, probedAt: now - 16 * 60e3,
    recheckedAt: now - 16 * 60e3, detail: 'ts-ok',
  };
  const gamma = hit('gamma', 3);
  const oldBetaRecheck = beta.recheckedAt;
  try {
    getHits().splice(0, getHits().length, alpha, beta, gamma);
    const rolling = startRollingValidation();
    const cachedAuto = {
      name: 'Sky Sports F1 cached', source: 'auto', alive: null, probedAt: null,
      url: `${base}/live/alpha/p/cached.ts`,
    };
    const equivalentAuto = scheduleProbe(canonicalAccountKey(cachedAuto), () => probeStream(cachedAuto.url));
    const recheck = runNonDetailedRecheck({ start: new Date(now + 3600e3), id: 'not-imminent' });
    await Promise.all([rolling, equivalentAuto, recheck]);
    assert.ok(requests.some((url) => url.includes('/live/gamma/')), 'rolling work drains while another account is saturated');
    assert.ok(requests.some((url) => url.includes('/live/alpha/p/1.m3u8')), 'rolling probes actual auto HLS playback');
    assert.ok(requests.some((url) => url.includes('/live/alpha/p/cached.ts')), 'a cached auto URL without portal metadata joins its canonical account');
    assert.ok(requests.some((url) => url.includes('/live/beta/p/2.ts')), 'recheck uses the original URL');
    assert.ok(beta.recheckedAt > oldBetaRecheck, 'the overlapping recheck still updates state');
    assert.ok(maxGlobal <= 2, `at most two accounts may probe globally, got ${maxGlobal}`);
    for (const [account, maximum] of maxByAccount) {
      assert.equal(maximum, 1, `${account} must stay serialized across every probe path`);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('probe scheduler: queued harvest reads health current at execution time', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const harvestFile = path.join(TMP, 'harvest-queued-health.json');
  const catalogFile = path.join(TMP, 'catalog-queued-health.json');
  const now = Date.now();
  const url = 'http://queued-health.test/live/u/p/1.ts';
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: now - 30 * 60e3, stats: {}, portals: [],
    hits: [{
      id: 'one', name: 'Sky Sports F1', source: 'auto', alive: false,
      probedAt: now - 30 * 60e3, recheckedAt: now - 30 * 60e3, detail: 'http-404',
      url, portal: { url: 'http://queued-health.test', username: 'u', password: 'p', maxConnections: '1' }, streamId: 1,
    }],
  }), 'utf8');
  fs.writeFileSync(catalogFile, JSON.stringify([
    { url: 'http://queued-health.test', username: 'u', password: 'p' },
  ]), 'utf8');
  try {
    const result = await runJsonScript(`
      const { startRollingValidation } = await import(${JSON.stringify(entry('rolling-validation.js'))});
      const { startHarvest, getHits } = await import(${JSON.stringify(entry('harvester.js'))});
      const media = [];
      let releaseFirst;
      let firstStartedResolve;
      let catalogScannedResolve;
      const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve; });
      const catalogScanned = new Promise((resolve) => { catalogScannedResolve = resolve; });
      const ts = Buffer.alloc(188 * 4);
      for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
      globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.includes('player_api.php')) {
          const action = new URL(url).searchParams.get('action');
          if (action === 'get_live_streams') {
            catalogScannedResolve();
            return Response.json([{ stream_id: 1, name: 'Sky Sports F1', container_extension: 'ts' }]);
          }
          return Response.json({ user_info: { auth: 1, status: 'Active', username: 'u', max_connections: '1' } });
        }
        if (url.endsWith('.m3u8')) {
          media.push(url);
          if (media.length === 1) {
            firstStartedResolve();
            await new Promise((resolve) => { releaseFirst = resolve; });
          }
          const response = new Response('#EXTM3U\\n#EXTINF:10,\\n/segment.ts\\n', {
            status: 200, headers: { 'content-type': 'application/x-mpegurl' },
          });
          Object.defineProperty(response, 'url', { value: url });
          return response;
        }
        return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
      };
      const rolling = startRollingValidation();
      await firstStarted;
      const harvesting = startHarvest({ force: true });
      await catalogScanned;
      await new Promise((resolve) => setTimeout(resolve, 50));
      releaseFirst();
      await Promise.all([rolling, harvesting]);
      process.stdout.write(JSON.stringify({ media, hit: getHits()[0] }));
    `, {
      F1_HARVEST_FILE: harvestFile,
      F1_CATALOG_FILE: catalogFile,
      F1_TARGET_PORTALS: '1',
      F1_REFRESH_MS: '600000',
    });
    assert.equal(result.media.length, 1, 'harvest must not re-probe a pass completed while it was queued');
    assert.equal(result.hit.alive, true, JSON.stringify(result));
    assert.equal(result.hit.detail, 'hls-segment-ok');
  } finally {
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
    try { fs.unlinkSync(catalogFile); } catch { /* first run */ }
  }
});

await test('harvest merge: rolling health survives until sibling accounts drain', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const harvestFile = path.join(TMP, 'harvest-sibling-drain.json');
  const catalogFile = path.join(TMP, 'catalog-sibling-drain.json');
  const now = Date.now();
  const hit = (account) => ({
    id: account, name: 'Sky Sports F1', source: 'auto', alive: false,
    probedAt: now - 30 * 60e3, recheckedAt: now - 30 * 60e3, detail: 'http-404',
    url: `http://sibling.test/live/${account}/p/1.ts`,
    portal: { url: 'http://sibling.test', username: account, password: 'p', maxConnections: '2' }, streamId: 1,
  });
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: now - 30 * 60e3, stats: {}, portals: [], hits: [hit('a'), hit('b')],
  }), 'utf8');
  fs.writeFileSync(catalogFile, JSON.stringify([
    { url: 'http://sibling.test', username: 'a', password: 'p' },
    { url: 'http://sibling.test', username: 'b', password: 'p' },
  ]), 'utf8');
  try {
    const result = await runJsonScript(`
      const { startRollingValidation } = await import(${JSON.stringify(entry('rolling-validation.js'))});
      const { startHarvest, getHits } = await import(${JSON.stringify(entry('harvester.js'))});
      const media = [];
      let releaseB;
      let firstAResolve;
      let secondAFinishedResolve;
      const firstA = new Promise((resolve) => { firstAResolve = resolve; });
      const secondAFinished = new Promise((resolve) => { secondAFinishedResolve = resolve; });
      const ts = Buffer.alloc(188 * 4);
      for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
      let aSegments = 0;
      globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.includes('player_api.php')) {
          const action = new URL(url).searchParams.get('action');
          if (action === 'get_live_streams') {
            return Response.json([{ stream_id: 1, name: 'Sky Sports F1', container_extension: 'ts' }]);
          }
          const username = new URL(url).searchParams.get('username');
          return Response.json({ user_info: { auth: 1, status: 'Active', username, max_connections: '2' } });
        }
        if (url.endsWith('.m3u8')) {
          const account = new URL(url).pathname.split('/')[2];
          media.push({ url, at: Date.now() });
          if (account === 'a' && media.filter((item) => item.url.includes('/a/')).length === 1) firstAResolve();
          if (account === 'b' && media.filter((item) => item.url.includes('/b/')).length === 1) {
            await new Promise((resolve) => { releaseB = resolve; });
          }
          const response = new Response('#EXTM3U\\n#EXTINF:10,\\n/segment.ts?account=' + account + '\\n', {
            status: 200, headers: { 'content-type': 'application/x-mpegurl' },
          });
          Object.defineProperty(response, 'url', { value: url });
          return response;
        }
        if (new URL(url).searchParams.get('account') === 'a') {
          aSegments += 1;
          if (aSegments === 2) secondAFinishedResolve();
        }
        return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
      };
      const harvesting = startHarvest({ force: true });
      await firstA;
      const rolling = startRollingValidation();
      await secondAFinished;
      await new Promise((resolve) => setTimeout(resolve, 10));
      const rollingAAt = getHits().find((hit) => hit.url.includes('/a/')).probedAt;
      releaseB();
      await Promise.all([harvesting, rolling]);
      process.stdout.write(JSON.stringify({ media, rollingAAt, hit: getHits().find((hit) => hit.url.includes('/a/')) }));
    `, {
      F1_HARVEST_FILE: harvestFile,
      F1_CATALOG_FILE: catalogFile,
      F1_TARGET_PORTALS: '2',
      F1_REFRESH_MS: '600000',
    });
    assert.equal(result.media.filter((item) => item.url.includes('/a/')).length, 2);
    assert.equal(result.hit.alive, true);
    assert.equal(result.hit.probedAt, result.rollingAAt,
      'final harvest assignment must not overwrite a rolling pass finished while its sibling drained');
  } finally {
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
    try { fs.unlinkSync(catalogFile); } catch { /* first run */ }
  }
});

await test('harvest probing: raw auto hits validate HLS playback and retain real detail', async () => {
  const { probePortal } = await import('../src/harvester.js');
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/raw.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/bad-segment.ts\n');
      return;
    }
    if (req.url === '/good.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\n/good-segment.ts\n');
      return;
    }
    if (req.url === '/bad-segment.ts') {
      res.setHeader('content-type', 'video/mp4');
      res.end('not an MPEG-TS segment');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hits = [
    { name: 'Sky Sports F1 raw', source: 'auto', url: `${base}/raw.ts`, alive: null },
    { name: 'Sky Sports F1 good', source: 'Auto', url: `${base}/good.ts`, alive: null },
  ];
  try {
    const out = await probePortal({ url: base, username: 'u', maxConnections: '2' }, hits, new Map());
    assert.equal(out[0].alive, null, 'a working TS twin must not verify broken HLS playback');
    assert.equal(out[0].detail, 'bad-segment');
    assert.equal(out[1].alive, true);
    assert.equal(out[1].detail, 'hls-segment-ok', 'harvest retains the detailed probe result');
    assert.ok(!requests.includes('/raw.ts'), 'the raw TS endpoint is not used to certify auto HLS playback');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('harvest probing: timeout and non-TS evidence stay unknown with a 60-second retry', async () => {
  const { probePortal } = await import('../src/harvester.js');
  const { isRecentlyVerified } = await import('../src/playback-health.js');
  const { isDueForValidation } = await import('../src/rolling-validation.js');
  const server = http.createServer((req, res) => {
    if (req.url === '/timeout') {
      req.socket.destroy();
      return;
    }
    res.setHeader('content-type', 'video/mp4');
    res.end('not mpeg ts');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const out = await probePortal({ url: base, username: 'u', maxConnections: '2' }, [
      { name: 'Sky Sports F1 timeout', source: 'auto', url: `${base}/timeout`, alive: null },
      { name: 'Sky Sports F1 invalid', source: 'auto', url: `${base}/not-ts`, alive: null },
    ], new Map());
    assert.deepEqual(out.map((h) => h.alive), [null, null], 'inconclusive media is never confirmed dead');
    assert.deepEqual(out.map((h) => h.detail), ['timeout', 'bad-ts']);
    assert.ok(out.every((h) => h.probedAt > 0 && !isRecentlyVerified(h)));
    assert.equal(isDueForValidation(out[1], out[1].probedAt + 30e3), false);
    assert.equal(isDueForValidation(out[1], out[1].probedAt + 61e3), true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('non-detailed recheck: transport failure is unknown and busy preserves the remainder', async () => {
  const { runNonDetailedRecheck } = await import('../src/non-detailed-recheck.js');
  const { runAccountProbe } = await import('../src/probe-scheduler.js');
  const { getHits } = await import('../src/harvester.js');
  const now = Date.now();
  const requests = [];
  let mode = 'network';
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/first.ts' && mode === 'network') {
      req.socket.destroy();
      return;
    }
    if (req.url === '/first.ts' && mode === 'busy') {
      res.statusCode = 401;
      res.end('busy');
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const portal = { url: base, username: 'recheck-policy', maxConnections: '1' };
  const makeHit = (id) => ({
    id, name: `Sky Sports F1 ${id}`, source: 'auto', alive: true,
    probedAt: now - 16 * 60e3, recheckedAt: now - 16 * 60e3, detail: 'ts-ok',
    url: `${base}/${id}.ts`, lang: 'en', quality: 'HD', priority: 100, portal, streamId: id,
  });
  const first = makeHit('first');
  const second = makeHit('second');
  try {
    getHits().splice(0, getHits().length, first, second);
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.equal(first.alive, null, 'a socket failure is inconclusive');
    assert.equal(first.detail, 'unknown');
    assert.equal(second.alive, true, 'the other feed retains its detailed pass');

    mode = 'busy';
    requests.length = 0;
    first.alive = true;
    first.detail = 'ts-ok';
    first.recheckedAt = now - 16 * 60e3;
    second.recheckedAt = now - 16 * 60e3;
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.deepEqual(requests, ['/first.ts'], 'busy stops the same-account remainder');
    assert.equal(second.recheckedAt, now - 16 * 60e3, 'the second feed was not checked');

    await runAccountProbe(first, 'lightweight', async () => ({ state: 'busy', status: 401 }), Date.now() - 6 * 60e3);
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.ok(second.recheckedAt > now - 16 * 60e3, 'the retained feed runs after cooldown');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('non-detailed recheck: fresh detailed timing and busy retry use the right timestamps', async () => {
  const { runNonDetailedRecheck } = await import('../src/non-detailed-recheck.js');
  const { getHits } = await import('../src/harvester.js');
  const { isDueForValidation } = await import('../src/rolling-validation.js');
  const now = Date.now();
  let status = 200;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.statusCode = status;
    if (status !== 200) { res.end('busy'); return; }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = {
    id: 'fresh-detailed', name: 'Sky Sports F1', source: 'auto', alive: true,
    probedAt: now - 5 * 60e3, recheckedAt: now - 16 * 60e3, detail: 'ts-ok', url: `${base}/fresh.ts`,
    portal: { url: base, username: 'fresh', maxConnections: '1' },
  };
  try {
    getHits().splice(0, getHits().length, hit);
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.equal(requests, 0, 'a new detailed pass waits 15 minutes from probedAt');
    hit.probedAt = now - 16 * 60e3;
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.equal(requests, 1);
    assert.equal(hit.probedAt, now - 16 * 60e3, 'a lightweight pass never extends detailed verification');
    status = 401;
    hit.recheckedAt = now - 16 * 60e3;
    await runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    assert.equal(requests, 2, 'a fresh detailed feed has a reachable busy transition');
    assert.equal(hit.alive, null);
    assert.equal(hit.detail, 'busy');
    assert.equal(hit.probedAt, now - 16 * 60e3, 'busy does not rewrite the detailed timestamp');
    assert.equal(isDueForValidation(hit, hit.recheckedAt + 4 * 60e3), false);
    assert.equal(isDueForValidation(hit, hit.recheckedAt + 5 * 60e3), true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('non-detailed recheck: automatic T-2 discovery unions due and fresh feeds', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const result = await runJsonScript(`
    import { getHits } from ${JSON.stringify(entry('harvester.js'))};
    import { runNonDetailedRecheck } from ${JSON.stringify(entry('non-detailed-recheck.js'))};
    const now = Date.now();
    const start = new Date(now + 90e3);
    const media = [];
    const ts = Buffer.alloc(188 * 4);
    for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
    globalThis.fetch = async (url) => {
      const value = String(url);
      if (value.includes('site.api.espn.com')) {
        return new Response(JSON.stringify({ events: [{
          id: 'automatic-t2', name: 'Test Grand Prix', shortName: 'Test GP',
          competitions: [{ id: 'race', type: { abbreviation: 'Race' }, startDate: start.toISOString(), endDate: new Date(start.getTime() + 7200e3).toISOString() }],
        }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      media.push(value);
      return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
    };
    const hit = (id, recheckedAt, probedAt = now - 5 * 60e3) => ({
      id, name: 'Sky Sports F1', source: 'auto', alive: true, probedAt,
      recheckedAt, detail: 'ts-ok', url: 'http://media.test/' + id + '.ts',
      portal: { url: 'http://media.test', username: id },
    });
    getHits().splice(0, getHits().length,
      hit('due', now - 16 * 60e3, now - 16 * 60e3), hit('fresh', now - 5 * 60e3));
    await runNonDetailedRecheck();
    await runNonDetailedRecheck();
    process.stdout.write(JSON.stringify({ media }));
  `, { F1_HARVEST_FILE: path.join(TMP, 'harvest-automatic-t2.json'), F1_REFRESH_MS: '600000' });
  assert.deepEqual(result.media.map((url) => new URL(url).pathname).sort(), ['/due.ts', '/fresh.ts'],
    'automatic discovery adds imminent-session feeds even when routine due work exists, then deduplicates an immediate repeat');
});

await test('non-detailed recheck: T-2 intent survives an active run', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const result = await runJsonScript(`
    import { getHits } from ${JSON.stringify(entry('harvester.js'))};
    import { runNonDetailedRecheck } from ${JSON.stringify(entry('non-detailed-recheck.js'))};
    const now = Date.now();
    let clock = now;
    Date.now = () => clock;
    const media = [];
    let releaseFirst;
    let firstStarted;
    const started = new Promise((resolve) => { firstStarted = resolve; });
    const ts = Buffer.alloc(188 * 4);
    for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
    globalThis.fetch = async (url) => {
      const value = String(url);
      if (value.includes('site.api.espn.com')) {
        return new Response(JSON.stringify({ events: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      media.push(value);
      if (media.length === 1) {
        firstStarted();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
    };
    const hit = (id, recheckedAt, probedAt = now - 5 * 60e3) => ({
      id, name: 'Sky Sports F1', source: 'auto', alive: true, probedAt,
      recheckedAt, detail: 'ts-ok', url: 'http://queued.test/' + id + '.ts',
      portal: { url: 'http://queued.test', username: id },
    });
    getHits().splice(0, getHits().length,
      hit('active', now - 16 * 60e3, now - 16 * 60e3), hit('imminent', now - 5 * 60e3));
    const first = runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    await started;
    const second = runNonDetailedRecheck({ start: new Date(now + 90e3), id: 'queued-t2' });
    const repeated = runNonDetailedRecheck({ start: new Date(now + 90e3), id: 'queued-t2' });
    clock = now + 91e3;
    releaseFirst();
    await Promise.all([first, second, repeated]);
    process.stdout.write(JSON.stringify({ media }));
  `, { F1_HARVEST_FILE: path.join(TMP, 'harvest-queued-t2.json'), F1_REFRESH_MS: '600000' });
  assert.deepEqual(result.media.map((url) => new URL(url).pathname).sort(), ['/active.ts', '/imminent.ts'],
    'T-2 queued 90 seconds before start still runs once after start, without a duplicate media check');
});

await test('non-detailed recheck: queued routine discovery uses submission-time T-2', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const result = await runJsonScript(`
    import { getHits } from ${JSON.stringify(entry('harvester.js'))};
    import { runNonDetailedRecheck } from ${JSON.stringify(entry('non-detailed-recheck.js'))};
    const now = Date.now();
    let clock = now;
    Date.now = () => clock;
    const start = new Date(now + 90e3);
    const media = [];
    let releaseFirst;
    let firstStarted;
    const started = new Promise((resolve) => { firstStarted = resolve; });
    const ts = Buffer.alloc(188 * 4);
    for (let i = 0; i < ts.length; i += 188) ts[i] = 0x47;
    globalThis.fetch = async (url) => {
      const value = String(url);
      if (value.includes('site.api.espn.com')) {
        return new Response(JSON.stringify({ events: [{
          id: 'queued-automatic-t2', name: 'Test Grand Prix', shortName: 'Test GP',
          competitions: [{ id: 'race', type: { abbreviation: 'Race' }, startDate: start.toISOString(), endDate: new Date(start.getTime() + 7200e3).toISOString() }],
        }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      media.push(value);
      if (media.length === 1) {
        firstStarted();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      return new Response(ts, { status: 200, headers: { 'content-type': 'video/mp2t' } });
    };
    const hit = (id, recheckedAt, probedAt = now - 5 * 60e3) => ({
      id, name: 'Sky Sports F1', source: 'auto', alive: true, probedAt,
      recheckedAt, detail: 'ts-ok', url: 'http://queued-auto.test/' + id + '.ts',
      portal: { url: 'http://queued-auto.test', username: id },
    });
    getHits().splice(0, getHits().length,
      hit('active', now - 16 * 60e3, now - 16 * 60e3), hit('imminent', now - 5 * 60e3));
    const first = runNonDetailedRecheck({ start: new Date(now + 3600e3) });
    await started;
    const second = runNonDetailedRecheck();
    clock = now + 91e3;
    releaseFirst();
    await Promise.all([first, second]);
    process.stdout.write(JSON.stringify({ media }));
  `, { F1_HARVEST_FILE: path.join(TMP, 'harvest-queued-automatic-t2.json'), F1_REFRESH_MS: '600000' });
  assert.deepEqual(result.media.map((url) => new URL(url).pathname).sort(), ['/active.ts', '/imminent.ts'],
    'a routine invocation queued inside T-2 discovers the session even when execution starts after session start');
});

await test('probe disable: F1_PROBE=0 blocks every background media-probe path', async () => {
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  const harvestFile = path.join(TMP, 'harvest-probe-disabled.json');
  const now = Date.now();
  fs.writeFileSync(harvestFile, JSON.stringify({ version: 3, updatedAt: now, stats: {}, portals: [], hits: [{
    id: 'cached', name: 'Sky Sports F1', source: 'auto', alive: true, probedAt: now - 5 * 60e3,
    recheckedAt: now - 16 * 60e3, detail: 'ts-ok', url: 'http://disabled.test/cached.ts',
    portal: { url: 'http://disabled.test', username: 'cached' },
  }] }), 'utf8');
  try {
    const result = await runJsonScript(`
      let requests = 0;
      globalThis.fetch = async () => { requests += 1; throw new Error('media request while disabled'); };
      const harvester = await import(${JSON.stringify(entry('harvester.js'))});
      const rolling = await import(${JSON.stringify(entry('rolling-validation.js'))});
      const { runNonDetailedRecheck } = await import(${JSON.stringify(entry('non-detailed-recheck.js'))});
      const before = harvester.getHits()[0].probedAt;
      await rolling.startRollingValidation();
      await runNonDetailedRecheck({ start: new Date(Date.now() + 90e3) });
      const harvested = await harvester.probePortal(
        { url: 'http://disabled.test', username: 'new', maxConnections: '1' },
        [{ source: 'auto', url: 'http://disabled.test/new.ts', alive: null }],
        new Map(),
      );
      process.stdout.write(JSON.stringify({ requests, before, after: harvester.getHits()[0].probedAt, harvested }));
    `, { F1_HARVEST_FILE: harvestFile, F1_PROBE: '0', F1_REFRESH_MS: '600000' });
    assert.equal(result.requests, 0);
    assert.equal(result.after, result.before, 'disabled probing cannot create a new detailed pass');
    assert.equal(result.harvested[0].alive, null);
    assert.equal(result.harvested[0].probedAt, null);
  } finally {
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});

await test('playback health: redirected master, variant, and segment resolve relative URLs', async () => {
  const { probePlayback } = await import('../src/playback-health.js');
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/start.m3u8') {
      res.writeHead(302, { location: '/nested/master/main.m3u8' });
      res.end();
      return;
    }
    if (req.url === '/nested/master/main.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n../variant/start.m3u8\n');
      return;
    }
    if (req.url === '/nested/variant/start.m3u8') {
      res.writeHead(302, { location: '/final/media/index.m3u8' });
      res.end();
      return;
    }
    if (req.url === '/final/media/index.m3u8') {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end('#EXTM3U\n#EXTINF:10,\nsegments/live.ts\n');
      return;
    }
    if (req.url === '/final/media/segments/live.ts') {
      res.writeHead(302, { location: '/real/segment.ts' });
      res.end();
      return;
    }
    if (req.url === '/real/segment.ts') {
      res.setHeader('content-type', 'video/mp2t');
      res.end(tsBytes());
      return;
    }
    res.statusCode = 404;
    res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await probePlayback(`${base}/start.m3u8`),
      { state: 'alive', status: 200, detail: 'hls-segment-ok' });
    assert.ok(requests.includes('/nested/variant/start.m3u8'));
    assert.ok(requests.includes('/final/media/segments/live.ts'));
    assert.ok(requests.includes('/real/segment.ts'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await test('stream markers: detailed wins, lightweight is bracketed, and one minute is singular', () => {
  const now = Date.now();
  const base = { name: 'Sky Sports F1', source: 'M3U', alive: true };
  const detailed = buildStream(
    { ...base, probedAt: now - 60e3, recheckedAt: now, detail: 'ts-ok' },
    { url: 'http://example.test/live.ts', live: true },
  );
  assert.match(detailed.description, /\(✅ 1 min ago\)/);
  const lightweight = buildStream(
    { ...base, probedAt: now - 31 * 60e3, recheckedAt: now - 60e3, detail: 'ts-ok' },
    { url: 'http://example.test/live.ts', live: true },
  );
  assert.match(lightweight.description, /\(✔️ 1 min ago\)/);
  assert.doesNotMatch(lightweight.description, /✅/);
  const busy = buildStream(
    { ...base, alive: null, probedAt: now, detail: 'http-401' },
    { url: 'http://example.test/live.ts', live: true },
  );
  assert.match(busy.description, /\(busy\)/);
});

await test('harvest merge: latest dead recheck and recheckedAt survive merge and reload', async () => {
  const { probePortal } = await import('../src/harvester.js');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.statusCode = 404;
    res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const now = Date.now();
  const url = `${base}/dead`;
  const previous = {
    alive: false, probedAt: now - 30 * 60e3, recheckedAt: now - 2 * 60e3, detail: 'dead',
  };
  try {
    const [merged] = await probePortal(
      { url: base, username: 'u', maxConnections: '1' },
      [{ name: 'Sky Sports F1', source: 'auto', url, alive: null }],
      new Map([[url, previous]]),
    );
    assert.equal(requests, 0, 'a recent non-detailed dead result delays detailed retry');
    assert.equal(merged.probedAt, previous.probedAt, 'the detailed timestamp remains unchanged');
    assert.equal(merged.recheckedAt, previous.recheckedAt);
    const harvestFile = path.join(TMP, 'harvest-recheck-reload.json');
    fs.writeFileSync(harvestFile, JSON.stringify({ version: 3, updatedAt: now, stats: {}, portals: [], hits: [merged] }), 'utf8');
    try {
      const entry = pathToFileURL(path.join(process.cwd(), 'src', 'harvester.js')).href;
      const reloaded = await runJsonScript(`
        import { getHits } from ${JSON.stringify(entry)};
        process.stdout.write(JSON.stringify(getHits()[0]));
      `, { F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' });
      assert.equal(reloaded.recheckedAt, previous.recheckedAt);
      assert.equal(reloaded.probedAt, previous.probedAt);
    } finally {
      try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
    }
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
  for (const key of ['m3uUrl', 'xmltvUrl', 'xtreamUrl', 'xtreamUser', 'xtreamPass']) {
    assert.ok(!source.includes(key), `configure payload must not assign removed key ${key}`);
  }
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
await test('release: package metadata and server agree on v0.9.1', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.equal(pkg.version, '0.9.1');
  assert.equal(lock.version, '0.9.1');
  assert.equal(lock.packages[''].version, '0.9.1');
  assert.match(server, /const VERSION = '0\.9\.1';/);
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

// ── unit: auto-only config ──
await test('auto-only config: legacy user-source keys are inert', () => {
  const legacySources = {
    m3uUrl: 'http://127.0.0.1:45991/list.m3u',
    xmltvUrl: 'http://127.0.0.1:45991/guide.xml',
    xtreamUrl: 'http://127.0.0.1:45991',
    xtreamUser: 'legacy-user',
    xtreamPass: 'legacy-pass',
  };
  const legacy = parseConfig(encodeRawConfig({ autoDiscover: true, ...legacySources }));
  assert.ok(legacy, 'auto-discovery keeps a legacy config usable');
  for (const key of Object.keys(legacySources)) {
    assert.equal(Object.hasOwn(legacy, key), false, `${key} must be ignored, not parsed`);
  }
  assert.equal(
    parseConfig(encodeRawConfig({ autoDiscover: false, ...legacySources })),
    null,
    'removed sources cannot make an auto-discovery-disabled config valid',
  );

  const supported = {
    autoDiscover: true,
    redditCatalog: true,
    englishOnly: false,
    strictEnglish: true,
    epg: false,
    probe: false,
    maxStreams: 12,
    firstRunWaitMs: 9000,
    pastHours: 48,
    aheadDays: 21,
  };
  assert.deepEqual(parseConfig(encodeConfig(supported)), supported,
    'every supported auto setting still round-trips');
});
await test('config: default works and auto-off is invalid', () => {
  assert.equal(parseConfig(null).autoDiscover, true);
  assert.equal(parseConfig(encodeRawConfig({ autoDiscover: false })), null);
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
await test('stream ranking: detailed then lightweight then resolution then English', async () => {
  const { createStreamRank } = await import('../src/stream-ranking.js');
  const now = Date.now();
  const deep = { alive: true, probedAt: now - 5 * 60e3, score: 0, priority: 0 };
  const light = { alive: true, probedAt: now - 40 * 60e3, recheckedAt: now - 2 * 60e3, score: 0, priority: 0 };
  const unknown = { alive: null, probedAt: null, score: 0, priority: 0 };
  const rank = createStreamRank({ englishOnly: true });
  assert.ok(rank(deep, light) < 0, 'detailed verification comes first');
  assert.ok(rank(light, unknown) < 0, 'lightweight verification comes next');

  const highNonEnglish = { ...deep, name: 'Alpha', width: 3840, height: 2160, languages: ['ara'] };
  const lowEnglish = { ...deep, name: 'Low English', width: 1280, height: 720, languages: ['eng'] };
  assert.ok(rank(highNonEnglish, lowEnglish) < 0, 'resolution outranks language preference');

  const highEnglish = { ...highNonEnglish, name: 'Zulu', languages: ['eng'] };
  assert.ok(rank(highEnglish, highNonEnglish) < 0, 'English wins at equal resolution when preferred');
  const noPreference = createStreamRank({ englishOnly: false });
  assert.ok(noPreference(highEnglish, highNonEnglish) > 0, 'without a preference the remaining name tie-breaker applies');
  assert.ok(rank({ ...deep, quality: '4K' }, { ...deep, quality: 'HD' }) < 0, 'quality tags remain a fallback');
});

await test('buildStream: observed resolution and audio language override misleading tags', async () => {
  const { resolutionLabel } = await import('../src/format.js');
  const stream = buildStream({
    name: 'Sky Sports F1', source: 'auto', url: 'http://example.test/live/u/p/1.ts',
    width: 1920, height: 1080, languages: ['eng'], defaultLanguage: 'eng',
    quality: 'SD', alive: true, probedAt: Date.now(),
  }, { url: 'http://example.test/live/u/p/1.ts', live: true });
  assert.equal(resolutionLabel({ width: 1920, height: 1080 }), '1920×1080');
  assert.match(stream.description, /1920×1080/);
  assert.match(stream.description, /English/);
  assert.doesNotMatch(stream.description, /SD/);

  const fallback = buildStream(
    { name: 'Sky Sports F1', source: 'auto', quality: 'HD', english: true },
    { url: 'http://example.test/2.ts', live: true },
  );
  assert.match(fallback.description, /HD/);
  assert.doesNotMatch(fallback.description, /×/);
});

await test('stream pipeline: observed resolution and language survive auto candidate mapping', async () => {
  const { getHits } = await import('../src/harvester.js');
  const previous = getHits().slice();
  const now = Date.now();
  getHits().splice(0, getHits().length, {
    id: 'observed', name: 'Sky Sports F1', source: 'auto', alive: true,
    probedAt: now, detail: 'ts-ok', url: 'http://127.0.0.1:1/live/u/p/1.ts',
    lang: 'en', quality: '4K', priority: 100,
    width: 1280, height: 720, languages: ['eng'], defaultLanguage: 'eng',
    mediaInfoAt: now, resolutionSource: 'ts-h264', languageSource: 'ts-pmt',
    portal: { url: 'http://127.0.0.1:1', username: 'u', maxConnections: '1' },
    streamId: 1,
  });
  try {
    const session = {
      shortName: 'Test GP', raceName: 'Test Grand Prix', circuit: 'Test Circuit',
      label: 'Race', type: 'Race', start: new Date(now - 3600e3), end: new Date(now + 3600e3),
    };
    const streams = await findSessionStreams(
      { autoDiscover: true, englishOnly: false, probe: false, epg: false, maxStreams: 20, firstRunWaitMs: 0 },
      session,
      { fast: true },
    );
    const real = streams.find((stream) => stream.url);
    assert.ok(real, 'expected a playable auto feed');
    assert.match(real.description, /1280×720/, 'observed width/height must reach stream descriptions');
    assert.match(real.description, /English/);
    assert.doesNotMatch(real.description, /4K/);
  } finally {
    getHits().splice(0, getHits().length, ...previous);
  }
});

await test('buildStream: channel name + detail line, TS marked notWebReady', () => {
  const s = buildStream(
    { name: 'EN: Sky Sports F1 HD', quality: 'FHD', english: true, score: 2 },
    { url: 'http://example/a.ts', live: true },
  );
  assert.deepEqual(Object.keys(s).sort(), ['behaviorHints', 'description', 'name', 'url']);
  assert.equal(s.name, 'Sky Sports F1');
  assert.equal(s.description, '1080p · English · LIVE\n(unverified) · Source: example');
  assert.deepEqual(s.behaviorHints, { notWebReady: true });
  assert.equal(s.title, undefined, 'title must not be sent');
});
await test('playback URLs: only auto TS feeds use HLS', async () => {
  const { playbackProbeUrl } = await import('../src/playback-health.js');
  const autoFeed = { name: 'Sky Sports F1', source: 'aUtO', url: 'http://portal/live/u/p/1.ts' };
  const auto = buildStream(autoFeed, { url: autoFeed.url, live: true });
  assert.equal(auto.url, 'http://portal/live/u/p/1.m3u8');
  assert.equal(playbackProbeUrl(autoFeed), 'http://portal/live/u/p/1.m3u8');
  assert.match(auto.description, /\(unverified\) · Source: portal/);

  const xtreamFeed = { name: 'Sky Sports F1', source: 'Xtream', url: 'http://portal/live/u/p/2.ts' };
  const xtream = buildStream(xtreamFeed, { url: xtreamFeed.url, live: true });
  assert.equal(xtream.url, xtreamFeed.url, 'user-Xtream playback rewriting is removed');
  assert.equal(playbackProbeUrl(xtreamFeed), xtreamFeed.url, 'user-Xtream probe rewriting is removed');

  const existingHls = buildStream(
    { name: 'Sky Sports F1', source: 'Auto' },
    { url: 'http://portal/live/u/p/3.m3u8', live: true },
  );
  assert.equal(existingHls.url, 'http://portal/live/u/p/3.m3u8');
  const m3u = buildStream(
    { name: 'Sky Sports F1', source: 'M3U' },
    { url: 'http://example/sky.ts', live: true },
  );
  assert.equal(m3u.url, 'http://example/sky.ts', 'non-auto URLs must not be rewritten');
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

await test('all channels: static meta shares artwork and uses live TV behavior', async () => {
  const { ALL_CHANNELS_ID, allChannelsMeta } = await import('../src/all-channels.js');
  assert.equal(ALL_CHANNELS_ID, 'f1esall-channels');
  const movie = allChannelsMeta('movie', 'logo.png');
  const tv = allChannelsMeta('tv', 'logo.png');
  assert.equal(allChannelsMeta().type, 'movie');
  for (const meta of [movie, tv]) {
    assert.equal(meta.id, 'f1esall-channels');
    assert.equal(meta.name, 'F1 - All Channels');
    assert.equal(meta.poster, 'logo.png');
    assert.equal(meta.background, 'logo.png');
    assert.equal(meta.logo, 'logo.png');
    assert.deepEqual(meta.genres, ['Sport', 'Motorsport']);
    assert.equal(meta.videos, undefined);
    assert.equal(meta.description, 'All F1 links');
  }
  assert.equal(movie.type, 'movie');
  assert.equal(movie.posterShape, 'landscape');
  assert.equal(movie.behaviorHints, undefined);
  assert.equal(tv.type, 'tv');
  assert.equal(tv.posterShape, 'square');
  assert.deepEqual(tv.behaviorHints, { isLive: true, hasScheduledVideos: false });
});

// ── helpers ──
function writeUe(bits, value) {
  const v = value + 1;
  const width = Math.floor(Math.log2(v)) + 1;
  for (let i = 0; i < width - 1; i += 1) bits.push(0);
  for (let i = width - 1; i >= 0; i -= 1) bits.push((v >> i) & 1);
}

function bitsToBuffer(bits) {
  const out = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((bit, index) => {
    if (bit) out[Math.floor(index / 8)] |= 1 << (7 - (index % 8));
  });
  return out;
}

function ebspFromRbsp(rbsp) {
  const out = [];
  let zeroes = 0;
  for (const byte of rbsp) {
    if (zeroes >= 2 && byte <= 3) {
      out.push(3);
      zeroes = 0;
    }
    out.push(byte);
    zeroes = byte === 0 ? zeroes + 1 : 0;
  }
  return Buffer.from(out);
}

function sps1080p() {
  const bits = [];
  const byte = (value) => { for (let i = 7; i >= 0; i -= 1) bits.push((value >> i) & 1); };
  byte(66); // baseline profile, which has no high-profile chroma fields
  byte(0);
  byte(30);
  writeUe(bits, 0); // seq_parameter_set_id
  writeUe(bits, 0); // log2_max_frame_num_minus4
  writeUe(bits, 0); // pic_order_cnt_type
  writeUe(bits, 0); // log2_max_pic_order_cnt_lsb_minus4
  writeUe(bits, 1); // max_num_ref_frames
  bits.push(0); // gaps_in_frame_num_value_allowed_flag
  writeUe(bits, 119); // pic_width_in_mbs_minus1: 120 * 16 = 1920
  writeUe(bits, 67); // pic_height_in_map_units_minus1: 68 * 16 = 1088
  bits.push(1); // frame_mbs_only_flag
  bits.push(0); // direct_8x8_inference_flag
  bits.push(1); // frame_cropping_flag
  writeUe(bits, 0); // left
  writeUe(bits, 0); // right
  writeUe(bits, 0); // top
  writeUe(bits, 4); // bottom: 1088 - (4 * 2) = 1080
  bits.push(0); // vui_parameters_present_flag
  return ebspFromRbsp(bitsToBuffer(bits));
}

function metadataTsPacket(pid, payload) {
  const packet = Buffer.alloc(188, 0xff);
  packet[0] = 0x47;
  packet[1] = 0x40 | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  Buffer.from(payload).copy(packet, 4);
  return packet;
}

function metadataTsSegment() {
  const pat = metadataTsPacket(0, [
    0x00, 0x00, 0x00, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0x00, 0x01, 0xf0, 0x00,
  ]);
  const pmt = metadataTsPacket(0x1000, [
    0x00, 0x02, 0x00, 0x1d, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x00, 0xf0, 0x00,
    0x1b, 0xe1, 0x01, 0xf0, 0x00,
    0x0f, 0xe1, 0x02, 0xf0, 0x06,
    0x0a, 0x04, 0x65, 0x6e, 0x67, 0x00,
  ]);
  const pesPayload = [
    0x00, 0x00, 0x01, 0xe0, 0x00, 0x00, 0x80, 0x00,
    0x00, 0x00, 0x00, 0x01, 0x67, ...sps1080p(),
  ];
  return Buffer.concat([pat, pmt, metadataTsPacket(0x101, pesPayload)]);
}

function tsBytes() {
  const buf = Buffer.alloc(564, 0);
  for (let i = 0; i < 564; i += 188) buf[i] = 0x47;
  return buf;
}

function abuDhabiEspnFixture(now) {
  const at = (hours) => new Date(now + hours * 3600e3).toISOString();
  const competition = (id, type, startHour, endHour) => ({
    id, type: { abbreviation: type }, startDate: at(startHour), endDate: at(endHour),
  });
  return { events: [{
    id: '600057451', uid: 's:2026~e:600057451',
    name: 'Abu Dhabi Grand Prix', shortName: 'Abu Dhabi GP',
    circuit: { fullName: 'Yas Marina Circuit', address: { country: 'United Arab Emirates' } },
    competitions: [
      competition('401839143', 'FP1', -70, -69),
      competition('401839144', 'FP2', -50, -49),
      competition('401839145', 'Qual', -30, -29),
      competition('401839147', 'Race', -0.5, 2),
    ],
  }] };
}

function spawnServer(env, espnBody = null) {
  const args = espnBody
    ? ['--input-type=module', '--eval', `
      const realFetch = globalThis.fetch;
      const fixture = ${JSON.stringify(espnBody)};
      globalThis.fetch = (input, init) => {
        if (String(input).startsWith('https://site.api.espn.com/')) {
          return new Response(JSON.stringify(fixture), {
            status: 200, headers: { 'content-type': 'application/json' },
          });
        }
        return realFetch(input, init);
      };
      await import('./src/server.js');
    `]
    : ['src/server.js'];
  const child = spawn(process.execPath, args, {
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

// ── end-to-end: static All Channels needs no ESPN session ──
await test('all channels: exact auto URL union without a session', async () => {
  const harvestFile = path.join(TMP, 'harvest-all-channels.json');
  const espnRequests = path.join(TMP, 'all-channels-espn-requests.log');
  const origin = `http://127.0.0.1:${CHANNELS_PORT}`;
  const now = Date.now();
  const hit = (id, { alive = true, probedAt = now, recheckedAt = null, detail = 'ts-ok' } = {}) => ({
    id,
    name: `EN: Sky Sports F1 ${id} HD`,
    url: `http://streams.example.test/live/u/p/${id}.ts`,
    source: 'auto',
    alive,
    probedAt,
    recheckedAt,
    detail,
    lang: 'en',
    quality: 'HD',
    priority: 100,
    portal: { url: 'http://streams.example.test', username: 'u', maxConnections: '1' },
    streamId: id,
  });
  const hits = [
    hit('recent-a'),
    hit('recent-b'),
    hit('recent-c'),
    hit('stale', { probedAt: now - 31 * 60e3, recheckedAt: now - 60e3 }),
    hit('unknown', { alive: null, probedAt: null, detail: null }),
    hit('dead', { alive: false, probedAt: now - 60e3, detail: 'http-404' }),
  ];
  const writeHarvest = (records) => fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3,
    updatedAt: Date.now(),
    stats: { hitsFound: records.length, hitsAlive: records.filter((h) => h.alive === true).length },
    portals: [],
    hits: records,
  }), 'utf8');
  writeHarvest(hits);
  fs.writeFileSync(espnRequests, '', 'utf8');

  const cfg = encodeConfig({
    autoDiscover: true,
    englishOnly: false,
    epg: false,
    probe: false,
    maxStreams: 2,
    firstRunWaitMs: 0,
    pastHours: 72,
  });
  const serverEntry = pathToFileURL(path.join(process.cwd(), 'src', 'server.js')).href;
  const bootstrap = `
    import fs from 'node:fs';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (url.startsWith('https://site.api.espn.com/')) {
        fs.appendFileSync(${JSON.stringify(espnRequests)}, 'request\\n');
        return new Response(JSON.stringify({ events: [] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    };
    await import(${JSON.stringify(serverEntry)});
  `;
  const launch = () => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', bootstrap], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(CHANNELS_PORT),
        F1_AUTO_START: '0',
        F1_ANALYTICS: '0',
        F1_PROBE: '0',
        F1_REFRESH_MS: '600000',
        F1_HARVEST_FILE: harvestFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', (d) => { logs += d; });
    child.stderr.on('data', (d) => { logs += d; });
    return { child, logs: () => logs };
  };
  const stop = async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  };
  const playableUrls = (response) => response.streams.filter((s) => s.url).map((s) => s.url);
  const base = `${origin}/${cfg}`;

  let server = launch();
  try {
    await waitForStatus(origin, (s) => s.hits === hits.length, 10000);
    const man = await (await fetch(`${base}/manifest.json`)).json();
    assert.equal(man.catalogs.length, 2);
    assert.ok(man.catalogs.every((x) => x.type === 'tv'), 'only TV catalogs are advertised');
    assert.ok(man.catalogs.some((x) => x.id === 'f1' && x.name === 'F1 Sessions'));
    assert.ok(man.catalogs.some((x) => x.id === 'f1-channels' && x.name === 'F1 Channels'));
    assert.ok(!man.catalogs.some((x) => x.id === 'f1-live'), 'legacy F1 Live declaration must be removed');

    const catalogMetas = {};
    for (const type of ['movie', 'tv']) {
      const response = await fetch(`${base}/catalog/${type}/f1-channels.json`);
      assert.equal(response.status, 200);
      const catalog = await response.json();
      assert.equal(catalog.metas.length, 1);
      const meta = catalog.metas[0];
      assert.equal(meta.id, 'f1esall-channels');
      assert.equal(meta.type, type);
      assert.equal(meta.name, 'F1 - All Channels');
      assert.equal(meta.poster, `${origin}/logo.png`);
      assert.equal(meta.background, `${origin}/logo.png`);
      assert.equal(meta.logo, `${origin}/logo.png`);
      assert.equal(meta.videos, undefined);
      catalogMetas[type] = meta;

      const direct = await fetch(`${base}/meta/${type}/f1esall-channels.json`);
      assert.equal(direct.status, 200);
      assert.deepEqual((await direct.json()).meta, meta, 'direct meta must match the static catalog meta');

      const legacy = await fetch(`${base}/catalog/${type}/f1-live.json`);
      assert.equal(legacy.status, 200);
      assert.deepEqual(await legacy.json(), { metas: [] });
    }
    assert.deepEqual(catalogMetas.tv.behaviorHints, { isLive: true, hasScheduledVideos: false });
    assert.equal(catalogMetas.movie.behaviorHints, undefined);

    const movieStreamsResponse = await fetch(`${base}/stream/movie/f1esall-channels.json`);
    const tvStreamsResponse = await fetch(`${base}/stream/tv/f1esall-channels.json`);
    assert.equal(movieStreamsResponse.status, 200);
    assert.equal(tvStreamsResponse.status, 200);
    const movieStreams = await movieStreamsResponse.json();
    const tvStreams = await tvStreamsResponse.json();
    assert.equal(fs.readFileSync(espnRequests, 'utf8'), '',
      'All Channels catalog, meta, and streams must not perform an ESPN lookup');
    assert.equal(movieStreams.streams[0].name, '📊 Stream Stats');
    assert.equal(movieStreams.streams[1].name, 'Playback Tip');
    assert.deepEqual(playableUrls(tvStreams), playableUrls(movieStreams));

    const gpAll = await (await fetch(`${base}/stream/movie/f1es999999999-all.json`)).json();
    const plain = await (await fetch(`${base}/stream/movie/f1es999999999.json`)).json();
    assert.ok(fs.readFileSync(espnRequests, 'utf8').length > 0,
      'the comparison GP fixture proves ESPN was available only as an empty schedule');
    const channelUrls = playableUrls(movieStreams);
    const gpAllUrls = playableUrls(gpAll);
    const plainUrls = playableUrls(plain);
    assert.deepEqual(channelUrls, gpAllUrls, 'All Channels and GP All Sources must share the exact URL union');
    assert.equal(plainUrls.length, 2, 'Plain GP still honors maxStreams');
    assert.ok(plainUrls.every((url) => channelUrls.includes(url)), 'every Plain GP URL must be included');

    const expectedUrls = hits
      .filter((h) => h.alive !== false)
      .map((h) => h.url.replace(/\.ts$/, '.m3u8'))
      .sort();
    assert.deepEqual([...channelUrls].sort(), expectedUrls,
      'recent, stale, unknown, and cap-overflow feeds remain; dead feeds do not');
    assert.ok(channelUrls.every((url) => url.endsWith('.m3u8')), 'direct auto HLS playback URLs are preserved');
    assert.ok(!channelUrls.some((url) => url.includes('/dead.')), 'dead feed must be absent');
    const real = movieStreams.streams.filter((s) => s.url);
    real.forEach((stream, index) => {
      assert.match(stream.name, new RegExp(`^${index + 1}\\. `), 'playable rows stay sequentially numbered');
      assert.match(stream.description, /LIVE/, 'the synthetic session keeps channels currently live');
    });
    assert.match(real.find((s) => s.url.includes('/recent-a.')).description, /\(✅ \d+ mins? ago\)/);
    assert.match(real.find((s) => s.url.includes('/stale.')).description, /\(✔️ 1 min ago\)/);
    assert.match(real.find((s) => s.url.includes('/unknown.')).description, /\(unverified\)/);
  } finally {
    await stop(server.child);
  }

  writeHarvest([]);
  fs.writeFileSync(espnRequests, '', 'utf8');
  server = launch();
  try {
    await waitForStatus(origin, (s) => s.hits === 0, 10000);
    const response = await fetch(`${base}/stream/movie/f1esall-channels.json`);
    assert.equal(response.status, 200, `empty-harvest stream failed: ${server.logs()}`);
    const empty = await response.json();
    assert.equal(empty.streams.length, 2);
    assert.equal(empty.streams[0].name, '📊 Stream Stats');
    assert.equal(empty.streams[1].name, 'Playback Tip');
    assert.ok(!empty.streams.some((s) => s.url));
    assert.equal(fs.readFileSync(espnRequests, 'utf8'), '', 'empty All Channels still needs no ESPN lookup');
  } finally {
    await stop(server.child);
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
    try { fs.unlinkSync(espnRequests); } catch { /* first run */ }
  }
});

// ── end-to-end: auto-only configured contract ──
await test('end-to-end: auto-only manifest → catalog → meta → stream', async () => {
  const analyticsFile = path.join(TMP, 'analytics-fixture.db');
  const harvestFile = path.join(TMP, 'harvest-auto-only-contract.json');
  try { fs.unlinkSync(analyticsFile); } catch { /* first run */ }
  try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  const autoBase = `http://127.0.0.1:${FIXTURE_PORT}`;
  const portal = { url: autoBase, username: 'u', password: 'p', maxConnections: '2' };
  const now = Date.now();
  const espnBody = abuDhabiEspnFixture(now);
  const hit = (id, name, streamId, lang, quality) => ({
    id,
    name,
    url: `${autoBase}/live/u/p/${streamId}.ts`,
    source: 'auto',
    alive: true,
    probedAt: now,
    detail: 'hls-segment-ok',
    lang,
    quality,
    priority: 100,
    portal,
    streamId,
  });
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3,
    updatedAt: 0,
    stats: { hitsFound: 3, hitsAlive: 3 },
    portals: [portal],
    hits: [
      hit('sky', 'EN: Sky Sports F1 HD', 1, 'en', 'HD'),
      hit('bein', 'beIN SPORTS 2 AR FHD', 2, 'ar', 'FHD'),
      hit('cnn', 'CNN International HD', 3, 'en', 'HD'),
    ],
  }), 'utf8');

  const fixtureServer = http.createServer((req, res) => {
    const hls = /^(\/live\/u\/p\/\d+)\.m3u8$/.exec(req.url);
    if (hls) {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n#EXTINF:10,\n${hls[1]}.ts\n`);
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => fixtureServer.listen(FIXTURE_PORT, '127.0.0.1', r));

  const cfg = encodeConfig({
    autoDiscover: true,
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
  }, espnBody);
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
    assert.deepEqual(man.types, ['tv']);
    assert.equal(man.catalogs.length, 2);
    assert.ok(man.catalogs.every((x) => x.type === 'tv'));
    assert.ok(man.catalogs.some((x) => x.id === 'f1'));
    assert.ok(man.catalogs.some((x) => x.id === 'f1-channels' && x.name === 'F1 Channels'));
    assert.ok(!man.catalogs.some((x) => x.id === 'f1-live'));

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
    assert.deepEqual(liveCat, { metas: [] }, 'legacy F1 Live catalogs stay empty');
    const legacyTvCat = await (await fetch(`${base}/catalog/tv/f1-live.json`)).json();
    assert.deepEqual(legacyTvCat, { metas: [] }, 'legacy TV F1 Live catalog stays empty');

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
    assert.ok(str.streams.length >= 3, 'plain GP item keeps the auto-discovered feed');

    // The first row is the non-playable status/referral stream.
    const info = str.streams[0];
    assert.equal(info.name, '📊 Stream Stats');
    assert.equal(info.url, undefined, 'status stream must not carry a playable url');
    assert.equal(info.title, undefined, 'status stream must not send title');
    assert.equal(info.behaviorHints, undefined, 'status stream must not send hints');
    assert.equal(info.externalUrl, 'https://torbox.app/subscription?referral=8c0e48b0-1704-4aa7-8216-8b9e21938cdd',
      'status stream should open the TorBox referral in a browser');
    assert.match(info.description, /^Streams found 3 · Alive 3 · Showing 1 · Next refresh pending/,
      `the auto fixture drives harvest counters; actual: ${info.description}`);
    assert.match(info.description, / — Tap for a TorBox Referral$/,
      'status stream invites the TorBox referral tap');

    // Real feeds follow the status row and the VLC playback tip.
    assert.equal(str.streams[1].name, 'Playback Tip');
    assert.equal(str.streams[1].externalUrl, 'https://www.videolan.org/vlc/');
    const real = str.streams[2];
    assert.ok(real, 'expected a real feed after the status row');
    assert.equal(real.url, `${autoBase}/live/u/p/1.m3u8`, 'the auto feed keeps direct HLS playback');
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
    assert.equal(usage.stream.empty, 0,
      'pre-verified auto feeds make both initial stream requests playable');
    assert.ok(usage.active.visitorDays >= 1, 'broad addon visits should still be counted');

    const dashboard = await (await fetch(
      `http://127.0.0.1:${PORT}/analytics?token=fixture-analytics-token`,
    )).text();
    assert.match(dashboard, /Stream visitor days/);
    assert.match(dashboard, /class="bar-hit"/);
    assert.match(dashboard, /data-visitors="\d+"/);
    assert.match(dashboard, /role="tooltip"/);
    assert.match(dashboard, /All addon visitors/);

    // Checked after the analytics snapshot so this additional playable request
    // cannot change the counters asserted above.
    const allStr = await (await fetch(`${base}/stream/movie/${gpAll.id}.json`)).json();
    assert.equal(allStr.streams.length, 3, 'All Sources keeps stats, VLC, and the auto feed');
    assert.match(allStr.streams[0].description, /Showing 1\b/);

    // A stale or out-of-window `-all` id still serves the same auto-only
    // variant: it comes from the id, not from a successful GP lookup.
    const staleAll = await (await fetch(`${base}/stream/movie/f1es999999999-all.json`)).json();
    assert.equal(staleAll.streams.length, 3, 'out-of-window All Sources keeps the auto feed');
    assert.match(staleAll.streams[0].description, /Showing 1\b/);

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

await test('status: validation exposes aggregate timings and queue depth without credentials', async () => {
  const catalogFile = path.join(TMP, 'catalog-validation-metrics.json');
  const harvestFile = path.join(TMP, 'harvest-validation-metrics.json');
  const sentinelUser = 'sentinel-validation-user';
  const sentinelPassword = 'sentinel-validation-password';
  const fixtureBase = `http://127.0.0.1:${METRICS_FIXTURE_PORT}`;
  const fixture = http.createServer((req, res) => {
    const url = new URL(req.url, fixtureBase);
    if (url.pathname === '/player_api.php') {
      res.setHeader('content-type', 'application/json');
      if (url.searchParams.get('action') === 'get_live_streams') {
        res.end(JSON.stringify([{ stream_id: 1, name: 'EN: Sky Sports F1 HD', container_extension: 'ts' }]));
        return;
      }
      res.end(JSON.stringify({ user_info: { auth: 1, status: 'Active', max_connections: '1' } }));
      return;
    }
    if (url.pathname.endsWith('.m3u8')) {
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n#EXTINF:10,\n${url.pathname.replace(/\.m3u8$/, '.ts')}\n`);
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => fixture.listen(METRICS_FIXTURE_PORT, '127.0.0.1', r));
  fs.writeFileSync(catalogFile, JSON.stringify([
    { url: fixtureBase, username: sentinelUser, password: sentinelPassword },
  ]), 'utf8');
  try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  const { child, logs } = spawnServer({
    PORT: String(METRICS_PORT),
    F1_CATALOG_FILE: catalogFile,
    F1_HARVEST_FILE: harvestFile,
    F1_TARGET_PORTALS: '1',
    F1_MAX_VERIFY: '1',
    F1_AUTO_START: '1',
    F1_REFRESH_MS: '600000',
  });
  try {
    const status = await waitForStatus(
      `http://127.0.0.1:${METRICS_PORT}`,
      (s) => s.validation?.detailed?.count >= 1,
      30000,
    );
    const { validation } = status;
    assert.ok(Number.isFinite(validation.detailed.averageMs) && validation.detailed.averageMs >= 0);
    for (const field of ['activeAccounts', 'waitingAccounts', 'queuedTasks', 'busyAccounts']) {
      assert.ok(Number.isInteger(validation.scheduler[field]), `missing scheduler.${field}`);
    }
    assert.equal(typeof validation.rolling.running, 'boolean');
    assert.ok(validation.rolling.nextWakeAt === null || Number.isFinite(validation.rolling.nextWakeAt));
    assert.ok(Number.isInteger(validation.dueHits) && validation.dueHits >= 0);
    const serialized = JSON.stringify(validation);
    assert.ok(!serialized.includes(sentinelUser), 'validation must not expose usernames/account keys');
    assert.ok(!serialized.includes(sentinelPassword), 'validation must not expose passwords');
    assert.ok(!serialized.includes(fixtureBase), 'validation must not expose portal URLs');
  } finally {
    child.kill();
    await new Promise((r) => fixture.close(r));
    try { fs.unlinkSync(catalogFile); } catch { /* first run */ }
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
    if (logs().includes('sentinel-validation-password')) throw new Error('fixture leaked its sentinel password');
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
  }, abuDhabiEspnFixture(Date.now()));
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

    const resourceConfig = encodeConfig({ pastHours: 72 });
    const cat = await (await fetch(`${base}/${resourceConfig}/catalog/tv/f1.json`)).json();
    const race = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
    assert.ok(race, `expected Abu Dhabi GP, got ${cat.metas.map((m) => m.name).join(' | ')}`);

    const str = await (await fetch(`${base}/${resourceConfig}/stream/tv/${race.id}.json`)).json();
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

// ── auto-only configured streams ignore every legacy user endpoint ──
await test('auto-only streams: legacy user URLs are never requested', async () => {
  const requests = [];
  const fixture = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/legacy/list.m3u') {
      res.setHeader('content-type', 'audio/x-mpegurl');
      res.end([
        '#EXTM3U',
        '#EXTINF:-1 group-title="Sports",EN: Sky Sports F1 User HD',
        `http://127.0.0.1:${fixture.address().port}/legacy-user.ts`,
      ].join('\n'));
      return;
    }
    if (req.url === '/legacy/guide.xml') {
      res.setHeader('content-type', 'application/xml');
      res.end('<tv/>');
      return;
    }
    if (req.url.startsWith('/legacy-xtream/player_api.php')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{
        stream_id: 99, name: 'F1 TV User', stream_icon: '', category_id: '1', epg_channel_id: 'user',
      }]));
      return;
    }
    res.setHeader('content-type', 'video/mp2t');
    res.end(tsBytes());
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${fixture.address().port}`;
  const harvestFile = path.join(TMP, 'harvest-auto-only-legacy.json');
  const autoUrl = `${base}/auto/live/u/p/1.ts`;
  const now = Date.now();
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3,
    updatedAt: now,
    stats: {},
    portals: [],
    hits: [{
      id: 'auto-only', name: 'EN: Sky Sports F1 HD', source: 'auto', alive: true,
      probedAt: now, detail: 'hls-segment-ok', url: autoUrl, lang: 'en', quality: 'HD', priority: 100,
      portal: { url: `${base}/auto`, username: 'u', password: 'p', maxConnections: '1' }, streamId: 1,
    }],
  }), 'utf8');
  const legacyConfig = encodeRawConfig({
    autoDiscover: true,
    m3uUrl: `${base}/legacy/list.m3u`,
    xmltvUrl: `${base}/legacy/guide.xml`,
    xtreamUrl: `${base}/legacy-xtream`,
    xtreamUser: 'legacy-user',
    xtreamPass: 'legacy-pass',
    englishOnly: false,
    epg: false,
    probe: false,
    maxStreams: 20,
    firstRunWaitMs: 0,
  });
  const entry = (name) => pathToFileURL(path.join(process.cwd(), 'src', name)).href;
  try {
    const streams = await runJsonScript(`
      import { parseConfig } from ${JSON.stringify(entry('config.js'))};
      import { findSessionStreams } from ${JSON.stringify(entry('session-streams.js'))};
      const session = {
        shortName: 'Test GP', raceName: 'Test Grand Prix', circuit: 'Test Circuit',
        label: 'Race', type: 'Race', start: new Date(Date.now() - 3600e3), end: new Date(Date.now() + 3600e3),
      };
      const cfg = parseConfig(${JSON.stringify(legacyConfig)});
      process.stdout.write(JSON.stringify(await findSessionStreams(cfg, session, { fast: true })));
    `, { F1_HARVEST_FILE: harvestFile, F1_REFRESH_MS: '600000' });
    assert.deepEqual(requests, [], 'M3U, XMLTV, and user-Xtream endpoints must stay untouched');
    assert.deepEqual(
      streams.filter((stream) => stream.url).map((stream) => stream.url),
      [autoUrl.replace(/\.ts$/, '.m3u8')],
      'every playable URL must come from the auto-discovered fixture',
    );
  } finally {
    await new Promise((r) => fixture.close(r));
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
  }
});

// ── invalid legacy configs get auto-only guidance without source requests ──
await test('invalid config: auto-only guidance never requests legacy sources', async () => {
  const requests = [];
  const legacyFixture = http.createServer((req, res) => {
    requests.push(req.url);
    res.statusCode = 500;
    res.end('removed legacy endpoint must not be requested');
  });
  await new Promise((r) => legacyFixture.listen(0, '127.0.0.1', r));
  const legacyBase = `http://127.0.0.1:${legacyFixture.address().port}`;
  const legacyConfig = encodeRawConfig({
    autoDiscover: false,
    m3uUrl: `${legacyBase}/legacy/list.m3u?username=legacy-user&password=legacy-pass`,
    xmltvUrl: `${legacyBase}/legacy/guide.xml?username=legacy-user&password=legacy-pass`,
    xtreamUrl: `${legacyBase}/legacy-xtream?username=legacy-user&password=legacy-pass`,
    xtreamUser: 'legacy-user',
    xtreamPass: 'legacy-pass',
  });
  const harvestFile = path.join(TMP, 'harvest-invalid-legacy-config.json');
  fs.writeFileSync(harvestFile, JSON.stringify({
    version: 3, updatedAt: Date.now(), stats: {}, portals: [], hits: [],
  }), 'utf8');
  const addonBase = `http://127.0.0.1:${INVALID_CONFIG_PORT}`;
  const { child, logs } = spawnServer({
    PORT: String(INVALID_CONFIG_PORT),
    F1_AUTO_START: '0',
    F1_ANALYTICS: '0',
    F1_PROBE: '0',
    F1_REFRESH_MS: '600000',
    F1_HARVEST_FILE: harvestFile,
  });
  try {
    await waitForStatus(addonBase, (s) => typeof s.running === 'boolean', 10000);
    const response = await fetch(`${addonBase}/${legacyConfig}/manifest.json`);
    assert.equal(response.status, 400, `invalid config must keep HTTP 400: ${logs()}`);
    assert.match(response.headers.get('content-type') || '', /^application\/json/,
      'invalid config must keep its JSON response');
    assert.deepEqual(await response.json(), { error: 'Invalid config — enable auto-discovery.' });
    await wait(100);
    assert.deepEqual(requests, [], 'credential-bearing M3U, XMLTV, and Xtream URLs must stay untouched');
  } finally {
    child.kill();
    await new Promise((r) => legacyFixture.close(r));
    try { fs.unlinkSync(harvestFile); } catch { /* first run */ }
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
await test('auto discovery: single-slot portals stay serialized while rolling drains due work', async () => {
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
    const hls = /^\/live\/([^/]+)\/([^/]+)\/(\d+)\.m3u8$/.exec(u.pathname);
    if (hls) {
      liveCounts.set(hls[1], (liveCounts.get(hls[1]) || 0) + 1);
      if (hls[1] === busyAccount) {
        res.statusCode = 401;
        res.end('busy');
        return;
      }
      res.setHeader('content-type', 'application/x-mpegurl');
      res.end(`#EXTM3U\n#EXTINF:10,\n${u.pathname.replace(/\.m3u8$/, '.ts')}\n`);
      return;
    }
    const live = /^\/live\/([^/]+)\/([^/]+)\/(\d+)\.ts$/.exec(u.pathname);
    if (live) {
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
  }, abuDhabiEspnFixture(Date.now()));
  try {
    const base = `http://127.0.0.1:${DIVERSITY_PORT}`;
    const harvest = await waitForStatus(base, (s) => s.hits >= 6 && s.aliveHits >= 5, 30000);

    // Harvest still stops after the first busy/single-slot success. Rolling then
    // drains every due feed sequentially instead of stopping after one batch.
    assert.equal(liveCounts.get('alpha') || 0, 1,
      `alpha should stop after its busy response; logs: ${logs()}`);
    assert.equal(liveCounts.get('beta') || 0, 5,
      `beta should complete rolling validation sequentially; logs: ${logs()}`);
    assert.equal(harvest.aliveHits, 5,
      `continuous rolling validation should verify all five beta feeds, got ${harvest.aliveHits}`);

    const resourceConfig = encodeConfig({ pastHours: 72 });
    const cat = await (await fetch(`${base}/${resourceConfig}/catalog/movie/f1.json`)).json();
    const gp = cat.metas.find((m) => m.name === 'Abu Dhabi GP');
    const gpAll = cat.metas.find((m) => m.name === 'Abu Dhabi GP - All Sources');
    assert.ok(gp && gpAll, `expected both GP items: ${cat.metas.map((m) => m.name).join(' | ')}`);
    const plain = await (await fetch(`${base}/${resourceConfig}/stream/movie/${gp.id}.json`)).json();
    const all = await (await fetch(`${base}/${resourceConfig}/stream/movie/${gpAll.id}.json`)).json();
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
    const cfg = encodeRawConfig({
      autoDiscover: true,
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
