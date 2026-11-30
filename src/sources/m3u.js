// M3U playlist + XMLTV EPG client for playlists the user adds themselves.
// Mirrors VyseTV's m3u_parser.dart but adds XMLTV guide reading (its MatchFinder
// reads the portal's EPG; here the guide comes from the playlist's XMLTV URL).

const UA = 'VLC/3.0.20 LibVLC/3.0.20';
const CACHE_MS = 30 * 60 * 1000;

const cache = new Map(); // url -> { at, data }

async function fetchText(url, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

function attr(s, key) {
  const re = new RegExp(`${key}="([^"]*)"`, 'i');
  return re.exec(s)?.[1] ?? '';
}

export function parseM3U(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let pending = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) continue;
    if (line.startsWith('#EXTINF')) {
      const comma = line.indexOf(',');
      const attrs = comma > 0 ? line.slice(0, comma) : line;
      const name = comma > 0 ? line.slice(comma + 1).trim() : (attr(attrs, 'tvg-name') || 'Unknown');
      pending = {
        name,
        url: '',
        tvgId: attr(attrs, 'tvg-id'),
        tvgName: attr(attrs, 'tvg-name'),
        logo: attr(attrs, 'tvg-logo'),
        group: attr(attrs, 'group-title')
      };
      continue;
    }
    if (line.startsWith('#EXTGRP:')) {
      if (pending) pending.group = line.slice(8).trim();
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!/^https?:\/\//i.test(line) && !/^(rtmp|rtsp|udp|rtp|mms):\/\//i.test(line)) continue;
    if (pending) {
      pending.url = line;
      out.push(pending);
      pending = null;
    }
  }
  return out;
}

function xmltvTime(s) {
  // 20261206130000 +0000
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-]\d{4}))?/.exec(s ?? '');
  if (!m) return null;
  const [, y, mo, d, h, mi, se, tz] = m;
  const iso = tz
    ? `${y}-${mo}-${d}T${h}:${mi}:${se || '00'}${tz.slice(0, 3)}:${tz.slice(3)}`
    : `${y}-${mo}-${d}T${h}:${mi}:${se || '00'}Z`;
  const t = new Date(iso);
  return isNaN(t) ? null : t;
}

export function parseXMLTV(text) {
  const programmes = [];
  const re = /<programme\s+([^>]*)>([\s\S]*?)<\/programme>/g;
  let m;
  while ((m = re.exec(text))) {
    const head = m[1];
    const body = m[2];
    const channel = attr(head, 'channel');
    const start = xmltvTime(attr(head, 'start'));
    const stop = xmltvTime(attr(head, 'stop'));
    if (!channel || !start || !stop) continue;
    const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '');
    const desc = decodeEntities(/<desc[^>]*>([\s\S]*?)<\/desc>/i.exec(body)?.[1] ?? '');
    const lang = /<title[^>]*\slang="([^"]*)"/i.exec(body)?.[1] ?? '';
    programmes.push({ channel, start, stop, title, desc, lang: lang || null });
  }
  return programmes;
}

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

export async function getChannels(m3uUrl, xmltvUrl = '') {
  const hit = cache.get(m3uUrl);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  const text = await fetchText(m3uUrl);
  const channels = parseM3U(text);

  let epgIndex = null;
  if (xmltvUrl) {
    try {
      const xml = await fetchText(xmltvUrl);
      const programmes = parseXMLTV(xml);
      epgIndex = new Map(); // channel id → programmes
      for (const p of programmes) {
        if (!epgIndex.has(p.channel)) epgIndex.set(p.channel, []);
        epgIndex.get(p.channel).push(p);
      }
    } catch { /* guide is optional */ }
  }

  const data = { channels, epgIndex };
  cache.set(m3uUrl, { at: Date.now(), data });
  return data;
}

/** Programmes for a channel, filtered to a window. */
export function programmesFor(epgIndex, channel, from, to) {
  if (!epgIndex) return [];
  const list = epgIndex.get(channel.tvgId) ?? epgIndex.get(channel.tvgName) ?? [];
  return list.filter((p) => p.stop > from && p.start < to);
}
