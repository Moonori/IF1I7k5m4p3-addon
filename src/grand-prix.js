// Grand Prix grouping over ESPN session records.
//
// ESPN models a race weekend as one event whose competitions are the sessions
// (FP1..Race). The catalog presents one item per Grand Prix, so these helpers
// collapse the session array into groups and derive the GP-level identity.

import { sessionMeta } from './meta.js';

/**
 * Group sessions by Grand Prix event. The fallback key for records without an
 * eventId is `${shortName}|${round}`.
 *
 * `primary` is the live session with the latest start, otherwise the earliest
 * upcoming session, otherwise the session with the latest end. Groups are
 * sorted by their primary session's start.
 *
 * @param {Array<object>} sessions
 * @param {number|Date} [now]
 * @returns {Array<{eventId: string|null, shortName: string, raceName: string,
 *   circuit: string, country: string, sessions: object[], primary: object}>}
 */
export function groupSessionsByGrandPrix(sessions, now = Date.now()) {
  const at = now instanceof Date ? now.getTime() : now;
  const groups = new Map();

  for (const session of sessions) {
    const key = session.eventId != null && session.eventId !== ''
      ? `event:${session.eventId}`
      : `${session.shortName}|${session.round}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        eventId: session.eventId ?? null,
        shortName: session.shortName,
        raceName: session.raceName,
        circuit: session.circuit,
        country: session.country,
        sessions: [],
        primary: null,
      };
      groups.set(key, group);
    }
    group.sessions.push(session);
  }

  for (const group of groups.values()) {
    const live = group.sessions
      .filter((s) => s.start.getTime() <= at && s.end.getTime() >= at)
      .sort((a, b) => b.start - a.start);
    const upcoming = group.sessions
      .filter((s) => s.start.getTime() > at)
      .sort((a, b) => a.start - b.start);
    const latest = group.sessions
      .slice()
      .sort((a, b) => b.end - a.end);
    group.primary = live[0] ?? upcoming[0] ?? latest[0];
  }

  return [...groups.values()].sort((a, b) => a.primary.start - b.primary.start);
}

/**
 * Stremio ID for a Grand Prix group. All IDs start with `f1es`, like the
 * per-session IDs they sit alongside. Groups without an eventId must not be
 * given an ID, so callers skip them.
 *
 * @param {{eventId: string}} group
 * @param {boolean} [allSources]
 * @returns {string}
 */
export function grandPrixId(group, allSources = false) {
  if (group?.eventId == null || group.eventId === '') {
    throw new Error('Grand Prix group is missing an eventId');
  }
  return `f1es${group.eventId}${allSources ? '-all' : ''}`;
}

/**
 * Parse a Grand Prix ID back into its event and variant.
 *
 * @param {string} id
 * @returns {{eventId: string, allSources: boolean}|null}
 */
export function parseGrandPrixId(id) {
  const match = /^f1es(\d+)(-all)?$/.exec(String(id ?? ''));
  return match ? { eventId: match[1], allSources: Boolean(match[2]) } : null;
}

/**
 * Build the Stremio meta for a Grand Prix group. The base fields come from the
 * representative session via `sessionMeta`; only the GP-level identity is
 * overridden here. Catalog TV items keep the no-videos shape, while a full TV
 * response carries one scheduled video targeting the GP's primary session.
 *
 * @param {object} group
 * @param {'movie'|'tv'} [type]
 * @param {boolean} [allSources]
 * @param {string} [logo]
 * @param {number} [now] reserved for call-site symmetry with catalog windows
 * @param {boolean} [full]
 * @returns {object}
 */
export function grandPrixMeta(group, type = 'movie', allSources = false, logo = '', now = Date.now(), full = false) {
  const primary = group.primary;
  // sessionMeta expects the ESPN broadcast list; synthetic sessions and group
  // records used by callers may omit it.
  const baseSession = primary.broadcasts ? primary : { ...primary, broadcasts: [] };
  const meta = sessionMeta(baseSession, type, full, logo);
  const id = grandPrixId(group, allSources);
  const name = allSources ? `${group.shortName} - All Sources` : group.shortName;
  const startIso = primary.start.toISOString();
  const endIso = primary.end.toISOString();

  meta.id = id;
  meta.name = name;
  meta.description = [
    `${group.shortName} — ${group.raceName} · ${primary.label}`,
    `${group.circuit}${group.country ? `, ${group.country}` : ''}`,
    `Starts ${startIso.replace('T', ' ').slice(0, 16)} UTC`,
    `Ends ${endIso.replace('T', ' ').slice(0, 16)} UTC`,
  ].join('\n') + (allSources
    ? '\nAll auto-discovered sources, including backups and unverified feeds.'
    : '');

  if (full && type === 'tv') {
    meta.videos[0].id = `${id}:epg:${startIso}`;
    meta.videos[0].title = name;
    meta.videos[0].overview = `${group.raceName} · ${primary.label} at ${group.circuit}`
      + (group.country ? `, ${group.country}` : '');
  }

  return meta;
}
