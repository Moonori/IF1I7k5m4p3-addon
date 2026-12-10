# Probe-Observed Media Metadata Design

## Intent

Sort streams by recent detailed verification, recent lightweight verification, actual resolution, and preferred language. Replace misleading channel-name quality/language labels with information observed during the existing detailed playback probe whenever that evidence is available.

## Goals

- Read H.264 SPS width/height and MPEG-TS ISO-639 audio languages from the segment already fetched by the detailed probe.
- Read HLS `RESOLUTION` and audio `LANGUAGE` metadata as a fallback.
- Preserve existing channel-name/EPG labels only as a final fallback, never inventing a resolution or language.
- Sort by detailed health, lightweight health, resolution, then English preference, with existing EPG/priority/name tie-breakers.
- Display exact observed `WIDTH×HEIGHT` when known and observed audio language when known.

## Non-goals

- No H.265/HEVC SPS parser in this change; HEVC uses HLS metadata or existing labels.
- No speech recognition or claim that an audio track's declared language is necessarily the spoken language.
- No FFmpeg/ffprobe process, new dependency, transcoding, or extra playback request.
- No change to the 30-minute Verified Only TTL, 25-minute refresh eligibility, probe concurrency, catalog IDs, or source selection rules.
- No commit, push, or deployment without explicit user approval.

## Constraints

- Node.js 18+, ES modules, standard-library tests.
- Treat playlists, TS packets, PES, and SPS as untrusted input: bounded reads, bounded section lengths, safe bit offsets, and no unbounded loops.
- Preserve media evidence across harvests and do not erase it on dead, busy, unknown, or lightweight results.
- Execute inline without subagents.

## Approaches

1. **Probe-observed metadata (chosen).** H.264 SPS and TS PMT first, HLS metadata second, channel labels last. This best matches what the probe actually played.
2. **HLS-only metadata.** Simpler but remains provider-declared and can be wrong.
3. **External media analysis.** ffprobe/FFmpeg supports more codecs but adds process, CPU, and deployment costs.

## Metadata model

A successful or partially successful detailed result may include:

```js
media: {
  width: 1920,
  height: 1080,
  languages: ['eng'],
  defaultLanguage: 'eng',
  resolutionSource: 'ts-h264' | 'hls' | null,
  languageSource: 'ts-pmt' | 'hls' | null,
}
```

`applyDetailedResult` merges present fields into the hit and records `mediaInfoAt`. Missing fields and failed results leave older evidence intact. The hit's existing `lang` becomes `en` when an English audio track is observed and `other` when all observed tracks are non-English; otherwise it remains unchanged.

Harvest's previous-health map preserves `width`, `height`, `languages`, `defaultLanguage`, `mediaInfoAt`, `resolutionSource`, `languageSource`, and `lang`.

## HLS parsing

- Parse attribute lists without splitting quoted values.
- Use the largest advertised `RESOLUTION` as HLS fallback evidence.
- Normalize common ISO-639-1/639-2 codes and region variants (`en`, `en-US`, `eng`, `pt-BR`) to three-letter codes.
- Prefer an audio group marked `DEFAULT=YES`; otherwise use the first declared audio language.
- Keep all observed audio languages for English preference.

## MPEG-TS/H.264 parsing

- Iterate aligned 188-byte packets.
- Resolve the PMT PID from the PAT, then read stream types, PIDs, and ISO-639 descriptors from a bounded single-packet PMT section.
- Reassemble bounded video PES data, find an H.264 SPS NAL unit, remove emulation-prevention bytes, and parse Exp-Golomb values.
- Support baseline and high-profile SPS forms, scaling-list skipping, frame cropping, and interlaced height adjustment.
- Invalid or unsupported structures return no evidence rather than a wrong value.

The HLS segment read grows from 16 KiB to 64 KiB to make PAT/PMT and SPS discovery more likely while remaining bounded.

## Ranking and presentation

`createStreamRank(cfg)` returns a comparator used by both plain and All Sources selection:

1. Recent detailed pass (`isRecentlyVerified`)
2. Recent lightweight pass (`isRecentlyRechecked`)
3. Resolution: observed pixels descending, with existing quality-tag ranking only as fallback
4. English first when `strictEnglish` or `englishOnly` is enabled; observed English tracks take precedence over labels
5. Existing EPG score, channel priority, and localized name

`buildStream` displays exact `WIDTH×HEIGHT` when known, otherwise the existing quality label. It displays observed audio language when known, otherwise the existing language label.

## Verification

- HLS master resolution/audio parsing and language normalization tests.
- Synthetic PAT/PMT/PES/H.264 SPS test proving 1920×1080 and `eng` extraction, including emulation-prevention bytes and cropping.
- Malformed/truncated input returns no evidence without throwing.
- Probe result and harvest merge tests prove metadata persistence and non-English handling.
- Comparator tests prove detailed > lightweight > resolution > preferred language, including an English high-resolution feed losing to a higher-resolution non-English feed and winning at equal resolution.
- Existing 102-test suite, syntax checks, `git diff --check`, and a local runtime smoke check are required before completion.
