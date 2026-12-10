// Detailed playback-health checks. A feed is alive only with real media
// evidence: valid MPEG-TS packets for TS, or a playlist and a real segment for
// HLS. A 200 playlist alone is never enough.

import { parseHlsMetadata, parseTsMetadata } from './media-metadata.js';

export const VERIFIED_TTL_MS = 30 * 60 * 1000;
export const REVERIFY_AFTER_MS = 25 * 60 * 1000;
export const RECHECK_TTL_MS = 15 * 60 * 1000;

/** A feed counts as Verified Only for 30 minutes after a detailed pass. */
export function isRecentlyVerified(feed, now = Date.now()) {
  const checkedAt = Number(feed?.probedAt ?? 0);
  const age = now - checkedAt;
  return feed?.alive === true
    && checkedAt > 0
    && age >= 0
    && age <= VERIFIED_TTL_MS;
}

/** A successful lightweight pass has its own marker, never detailed eligibility. */
export function isRecentlyRechecked(feed, now = Date.now()) {
  const checkedAt = Number(feed?.recheckedAt ?? 0);
  const age = now - checkedAt;
  return feed?.alive === true
    && checkedAt > 0
    && age >= 0
    && age <= RECHECK_TTL_MS;
}

/** Busy may be legacy-normalized or retain the real HTTP probe detail. */
export function isBusyHealth(feed) {
  return feed?.detail === 'busy' || feed?.detail === 'http-401' || feed?.detail === 'http-429';
}

/** Apply one detailed result without confusing inconclusive media with death. */
export function applyDetailedResult(feed, result, now = Date.now()) {
  feed.alive = result?.state === 'alive' ? true : result?.state === 'dead' ? false : null;
  feed.probedAt = now;
  feed.detail = result?.detail ?? (result?.state === 'busy' ? 'busy' : 'unknown');
  const media = result?.media;
  if (media) {
    for (const key of ['width', 'height', 'defaultLanguage', 'resolutionSource', 'languageSource']) {
      if (media[key] !== undefined && media[key] !== null) feed[key] = media[key];
    }
    if (Array.isArray(media.languages) && media.languages.length) {
      feed.languages = [...media.languages];
      const hasKnownNonEnglish = media.languages.some((code) => code !== 'und' && code !== 'eng');
      feed.lang = media.languages.includes('eng') ? 'en' : hasKnownNonEnglish ? 'other' : 'unknown';
      feed.defaultLanguage = media.defaultLanguage ?? media.languages[0];
    }
    const hasEvidence = media.width || media.height || media.languages?.length || media.defaultLanguage;
    if (hasEvidence) feed.mediaInfoAt = now;
  }
  return feed;
}

const DEAD_RETRY_MS = 15 * 60 * 1000;
const BUSY_RETRY_MS = 5 * 60 * 1000;
const UNKNOWN_RETRY_MS = 60 * 1000;

/** The next time a feed may receive detailed validation. */
export function nextValidationAt(hit, now = Date.now()) {
  const probedAt = Number(hit?.probedAt) || 0;
  const checkedAt = Math.max(probedAt, Number(hit?.recheckedAt) || 0);
  // Refresh healthy passes before their separate 30-minute Verified Only TTL.
  if (hit?.alive === true && probedAt) return probedAt + REVERIFY_AFTER_MS;
  if (hit?.alive === false && checkedAt) return checkedAt + DEAD_RETRY_MS;
  if (isBusyHealth(hit) && checkedAt) return checkedAt + BUSY_RETRY_MS;
  if (hit?.alive === null && hit.detail && checkedAt) return checkedAt + UNKNOWN_RETRY_MS;
  return now;
}

/** Shared detailed retry policy for harvest and rolling auto-feed validation, honoring lightweight rechecks. */
export function isDueForValidation(hit, now = Date.now()) {
  return nextValidationAt(hit, now) <= now;
}

function httpResult(state, status, detail = null) {
  return { state, status, detail: detail ?? `http-${status}` };
}

function requestHeaders() {
  return {
    'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
    Accept: '*/*',
    Connection: 'close',
  };
}

function mergeHlsMetadata(base, extra) {
  return {
    width: extra.width ?? base.width,
    height: extra.height ?? base.height,
    languages: [...new Set([...base.languages, ...extra.languages])],
    defaultLanguage: extra.defaultLanguage ?? base.defaultLanguage,
    resolutionSource: extra.resolutionSource ?? base.resolutionSource,
    languageSource: extra.languageSource ?? base.languageSource,
  };
}

function withMedia(result, hlsMedia, tsMedia) {
  const media = {
    width: tsMedia.width ?? hlsMedia.width,
    height: tsMedia.height ?? hlsMedia.height,
    languages: tsMedia.languages.length ? tsMedia.languages : hlsMedia.languages,
    defaultLanguage: tsMedia.defaultLanguage ?? hlsMedia.defaultLanguage,
    resolutionSource: tsMedia.resolutionSource ?? hlsMedia.resolutionSource,
    languageSource: tsMedia.languageSource ?? hlsMedia.languageSource,
  };
  if (!media.width && !media.height && !media.languages.length) return result;
  return { ...result, media };
}

async function probeHls(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const fetchPlaylist = async (target) => {
      const res = await fetch(target, { headers: requestHeaders(), signal: ctrl.signal });
      if (res.status === 401 || res.status === 429) return httpResult('busy', res.status);
      if (res.status < 200 || res.status >= 300) return httpResult('dead', res.status);
      const reader = res.body?.getReader();
      if (!reader) return { state: 'unknown', status: res.status, detail: 'bad-playlist' };
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) {
          try { await reader.cancel(); } catch { /* ignore */ }
          return { state: 'unknown', status: res.status, detail: 'bad-playlist' };
        }
        chunks.push(value);
      }
      return { status: res.status, url: res.url, text: Buffer.concat(chunks).toString('utf8') };
    };

    let current = await fetchPlaylist(url);
    if (current.state) return current;
    let hlsMedia = parseHlsMetadata(current.text);

    // One bounded master -> media step. Resolve each playlist against the final
    // response URL so redirects and relative variant paths work.
    if (/^#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF)/m.test(current.text)) {
      const variant = current.text.split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith('#'));
      if (!variant) return { state: 'unknown', status: current.status, detail: 'bad-playlist' };
      current = await fetchPlaylist(new URL(variant, current.url).href);
      if (current.state) return current;
      hlsMedia = mergeHlsMetadata(hlsMedia, parseHlsMetadata(current.text));
    }

    if (!current.text.includes('#EXTM3U')) {
      return { state: 'unknown', status: current.status, detail: 'bad-playlist' };
    }
    const segments = current.text.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    if (!segments.length) return { state: 'unknown', status: current.status, detail: 'bad-playlist' };

    // Prefer the newest segment: an older one may have expired already.
    const segmentUrl = new URL(segments[segments.length - 1], current.url).href;
    const segment = await fetch(segmentUrl, { headers: requestHeaders(), signal: ctrl.signal });
    if (segment.status === 401 || segment.status === 429) {
      return httpResult('busy', segment.status);
    }
    if (segment.status < 200 || segment.status >= 300) {
      return httpResult('dead', segment.status);
    }
    const reader = segment.body?.getReader();
    if (!reader) return { state: 'unknown', status: segment.status, detail: 'bad-segment' };
    const chunks = [];
    let size = 0;
    try {
      while (size < 64 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
    } catch { /* a short segment is still useful evidence */ }
    try { await reader.cancel(); } catch { /* ignore */ }
    const buf = Buffer.concat(chunks);
    let sync = 0;
    for (let i = 0; i + 188 <= buf.length && i < 188 * 10; i += 188) {
      if (buf[i] !== 0x47) break;
      sync += 1;
    }
    const tsMedia = parseTsMetadata(buf);
    if (sync >= 3) {
      return withMedia({ state: 'alive', status: segment.status, detail: 'hls-segment-ok' }, hlsMedia, tsMedia);
    }
    return withMedia({ state: 'unknown', status: segment.status, detail: 'bad-segment' }, hlsMedia, tsMedia);
  } catch {
    return { state: 'unknown', status: null, detail: 'timeout' };
  } finally {
    clearTimeout(timer);
    try { ctrl.abort(); } catch { /* ignore */ }
  }
}

async function probeDetailedTs(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: { ...requestHeaders(), Range: 'bytes=0-65535' },
      signal: ctrl.signal,
    });
    if (res.status === 401 || res.status === 429) return httpResult('busy', res.status);
    if (res.status < 200 || res.status >= 300) return httpResult('dead', res.status);
    const reader = res.body?.getReader();
    if (!reader) return { state: 'unknown', status: res.status, detail: 'bad-ts' };
    const chunks = [];
    let size = 0;
    try {
      while (size < 64 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
    } catch { /* partial body is fine */ }
    try { await reader.cancel(); } catch { /* ignore */ }
    const buf = Buffer.concat(chunks);
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    const head = buf.subarray(0, 1024).toString('utf8');
    if (ct.includes('mpegurl') || head.includes('#EXTM3U')) {
      return { state: 'unknown', status: res.status, detail: 'hls' };
    }
    let sync = 0;
    for (let i = 0; i + 188 <= buf.length && i < 188 * 10; i += 188) {
      if (buf[i] !== 0x47) break;
      sync += 1;
    }
    const tsMedia = parseTsMetadata(buf);
    if (sync >= 3) {
      return withMedia({ state: 'alive', status: res.status, detail: 'ts-ok' }, parseHlsMetadata(''), tsMedia);
    }
    return withMedia({ state: 'unknown', status: res.status, detail: 'bad-ts' }, parseHlsMetadata(''), tsMedia);
  } catch {
    return { state: 'unknown', status: null, detail: 'timeout' };
  } finally {
    clearTimeout(timer);
    try { ctrl.abort(); } catch { /* ignore */ }
  }
}

/** The URL a feed uses for playback, and therefore for detailed validation. */
export function playbackProbeUrl(feed) {
  const url = String(feed?.url ?? feed ?? '');
  const source = String(feed?.source ?? '').toLowerCase();
  if (source === 'auto' && /\.ts(?=\?|$)/i.test(url)) {
    return url.replace(/\.ts(?=\?|$)/i, '.m3u8');
  }
  return url;
}

/** Validate actual playback, returning state, HTTP status, and a short reason. */
export async function probePlayback(url) {
  if (/\.m3u8(?:\?|$)/i.test(String(url))) return probeHls(url);
  const first = await probeDetailedTs(url);
  if (first.detail === 'hls') return probeHls(url);
  return first;
}

/** Validate a feed using the same URL the client will play. */
export async function probeFeed(feed) {
  return probePlayback(playbackProbeUrl(feed));
}
