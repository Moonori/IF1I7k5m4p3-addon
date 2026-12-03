// Small shared HTML helpers for server-rendered pages.

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function versionFooter(version) {
  return `<span class="version-indicator" translate="no">F1 Live v${esc(version)}</span>`;
}
