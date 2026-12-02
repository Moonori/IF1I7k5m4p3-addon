// Log/diagnostic redaction.
//
// Addon URLs are `/<base64url config>/manifest.json`. That config can carry
// portal credentials (xtreamUser, xtreamPass, m3uUrl, xmltvUrl), so the
// request trace and /debug must never echo the segment. Tokens in query
// strings are redacted for the same reason.

const TOP_LEVEL = new Set([
  '', 'configure', 'manifest.json', 'status', 'debug', 'analytics',
  'analytics.json', 'logo.png', 'logo-wide.png', 'favicon.ico', 'robots.txt',
  'catalog', 'meta', 'stream', 'admin',
]);

const TOKEN_PARAM = /([?&](?:token|access_token|api_key|apikey|auth|key|secret)=)[^&#]*/gi;

/** Replace a config-carrying path segment and any credential-bearing query value. */
export function redactPath(raw) {
  const input = String(raw ?? '');
  const q = input.indexOf('?');
  const pathname = q === -1 ? input : input.slice(0, q);
  const search = q === -1 ? '' : input.slice(q);

  const parts = pathname.split('/');
  // `/` + segment + at least one more segment. Only opaque, long segments are
  // config; route words such as /catalog/movie/f1 stay readable.
  if (parts.length > 2) {
    const seg = parts[1];
    if (seg && !TOP_LEVEL.has(seg) && /^[A-Za-z0-9_-]{20,}$/.test(seg)) {
      parts[1] = '<config:redacted>';
    }
  }

  const safeSearch = search.replace(TOKEN_PARAM, '$1<redacted>');
  return parts.join('/') + safeSearch;
}
