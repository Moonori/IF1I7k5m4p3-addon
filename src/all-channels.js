// Static catalog/meta identity for the session-independent All Channels view.

export const ALL_CHANNELS_ID = 'f1esall-channels';

/**
 * Build the single F1 Channels meta. It deliberately has no schedule or EPG
 * data: the stream handler resolves the current auto-discovered feed snapshot.
 */
export function allChannelsMeta(type = 'movie', logo = '') {
  const meta = {
    id: ALL_CHANNELS_ID,
    type,
    name: 'F1 - All Channels',
    poster: logo,
    // The shared F1 wordmark is 16:9 and must not be cropped to a 2:3 poster.
    posterShape: type === 'tv' ? 'square' : 'landscape',
    background: logo,
    logo,
    description: 'All F1 links',
    genres: ['Sport', 'Motorsport'],
  };
  if (type === 'tv') {
    meta.behaviorHints = {
      isLive: true,
      hasScheduledVideos: false,
    };
  }
  return meta;
}
