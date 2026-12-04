// Shared Stremio meta builder for ESPN session records. The session catalogs,
// old session IDs, and the Grand Prix layer all build on this field set.

export function sessionMeta(s, type = 'tv', full = false, logo = '') {
  const startIso = s.start.toISOString();
  const endIso = s.end.toISOString();
  const meta = {
    id: s.id,
    type,
    name: `${s.shortName} — ${s.label}`,
    poster: logo,
    // The wordmark is 16:9, so ask clients not to crop it to a 2:3 poster.
    posterShape: type === 'tv' ? 'square' : 'landscape',
    background: logo,
    logo,
    description:
      `${s.raceName} · ${s.label}\n`
      + `${s.circuit}${s.country ? `, ${s.country}` : ''}\n`
      + `Starts ${startIso.replace('T', ' ').slice(0, 16)} UTC\n`
      + `Ends ${endIso.replace('T', ' ').slice(0, 16)} UTC`
      + (s.broadcasts.length ? `\nBroadcasters (US listing): ${s.broadcasts.join(', ')}` : ''),
    releaseInfo: String(s.start.getUTCFullYear()),
    runtime: `${Math.max(1, Math.round((s.end - s.start) / 3600e3))}h`,
    genres: ['Sport', 'Motorsport'],
  };
  if (type === 'tv') {
    meta.behaviorHints = {
      // A TV item is a live channel even when the listed programme is
      // upcoming or has ended. Stremio must not treat it as a VOD programme.
      isLive: true,
      hasScheduledVideos: true,
    };
    if (full) {
      meta.videos = [{
        id: `${s.id}:epg:${startIso}`,
        title: `${s.shortName} — ${s.label}`,
        released: startIso,
        overview: `${s.raceName} ${s.label} at ${s.circuit}`,
        startTime: startIso,
        endTime: endIso,
        runtime: `${Math.max(1, Math.round((s.end - s.start) / 60e3))} min`,
      }];
    }
  }
  return meta;
}
