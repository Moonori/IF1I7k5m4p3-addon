# Stream Duplicate Numbering Design

## Intent

The All Sources list can contain dozens of feeds for the same logical channel
(for example 57 `Sky Sports F1` rows). Every row currently shows the same bold
name, so the list is hard to scan. Number the backups so each row is
distinguishable without changing what it plays.

## Goals

- The first feed for a channel keeps its clean name: `Sky Sports F1`.
- Later feeds for the same logical channel get ` #2`, ` #3`, ` #4`, ... in the
  final sorted order.
- Group duplicates with the existing `channelKey`, so quality/language variants
  of one channel share a sequence while genuinely different channels (for
  example `F1 TV - Race Feed` and `F1 TV - Data Feed`) keep separate sequences.
- Apply the same rule to the plain and All Sources lists. The plain list picks
  one feed per channel, so it normally shows no change.
- Leave the non-playable status row unnumbered.

## Non-goals

- Do not change stream descriptions, ordering, selection, URLs, or metadata.
- Do not number catalog or meta item names.
- Do not require any client changes.

## Constraints

- `name` is the bold first line in Stremio/Nuvio, so keep it short.
- Reuse `channelKey` and `buildStream`.
- Streams stay direct portal URLs; the addon never relays video bytes.

## Approach

After `findRealSessionStreams` has sorted and picked the final feeds, map them
to streams exactly as today, then pass the result through a small pure
`numberDuplicateStreams(streams)` helper in `src/format.js`. The helper counts
occurrences by `channelKey(stream.name)` and appends ` #<n>` to `stream.name`
when the occurrence index is greater than one.

This is one post-processing step, so both modes get consistent behavior and the
helper is unit-testable without spawning the stream pipeline. Alternatives
considered:

- Adding an index parameter to `buildStream` would couple presentation to
  selection and push numbering into every caller.
- Numbering before sorting would assign numbers that do not match the displayed
  order.
- Numbering only in All Sources would leave any future plain duplicates
  ambiguous.

## Testing

- Duplicate feeds: first keeps `Sky Sports F1`, backups become
  `Sky Sports F1 #2`, `Sky Sports F1 #3`.
- Different channels keep separate sequences.
- A plain list with one feed per channel remains unnumbered.
- The status row name stays `📊 Stream Stats`.
- Full suite passes; local catalog/stream endpoints verified.

## Release

Commit locally after verification. Push and deploy only after explicit
approval.
