// Shared stream ordering: detailed health, lightweight health, observed
// resolution, preferred language, then existing guide/channel tie-breakers.

import { isRecentlyRechecked, isRecentlyVerified } from './playback-health.js';

const QUALITY_PIXELS = {
  '4K': 3840 * 2160,
  FHD: 1920 * 1080,
  HD: 1280 * 720,
  SD: 640 * 480,
};

function healthRank(feed) {
  if (isRecentlyVerified(feed)) return 2;
  if (isRecentlyRechecked(feed)) return 1;
  return 0;
}

function resolutionPixels(feed) {
  const width = Number(feed?.width);
  const height = Number(feed?.height);
  if (width > 0 && height > 0) return width * height;
  return QUALITY_PIXELS[feed?.quality] ?? 0;
}

function hasEnglish(feed) {
  if (Array.isArray(feed?.languages) && feed.languages.length) {
    return feed.languages.includes('eng');
  }
  return Boolean(feed?.english);
}

export function createStreamRank(cfg = {}) {
  const preferEnglish = Boolean(cfg.strictEnglish || cfg.englishOnly);
  return (a, b) =>
    (healthRank(b) - healthRank(a))
    || (resolutionPixels(b) - resolutionPixels(a))
    || (preferEnglish ? Number(hasEnglish(b)) - Number(hasEnglish(a)) : 0)
    || ((Number(b.score) || 0) - (Number(a.score) || 0))
    || ((Number(b.priority) || 0) - (Number(a.priority) || 0))
    || a.name.localeCompare(b.name);
}
