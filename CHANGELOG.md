# Changelog

## [0.9.1] - 2026-12-10

### Fixed
- Auto candidate mapping now preserves observed resolution, audio language, and metadata provenance through to stream descriptions and ranking.

## [0.9.0] - 2026-12-10

### Added
- Detailed probes now capture actual H.264 resolution and MPEG-TS audio language, including adaptation-field PES handling and unknown-audio mapping, with HLS metadata and channel labels as fallbacks.
- Stream descriptions show observed `WIDTH×HEIGHT` and audio language, with ordering by recent detailed verification, recent lightweight verification, resolution, then English preference.
- Deterministic PAT/PMT/PES and live-feed regression coverage for actual resolution and unknown-language detection.

### Changed
- The addon ID is now `community.f1live`.
- Remaining ESPN-dependent tests use deterministic schedule fixtures rather than a live 72-hour session window.

## [0.8.0] - 2026-12-09

### Added
- Detailed playback passes now become eligible for refresh after 25 minutes, before their unchanged 30-minute Verified Only validity expires.
- Rolling validation continuously drains currently due batches and sleeps until the next eligibility timestamp.
- A shared five-minute account-wide busy cooldown covers harvest, rolling validation, and lightweight rechecks while retaining queued work.
- `/status.validation` exposes aggregate probe timings, result counts, rolling state, due-feed counts, and scheduler queue depth without account credentials.

### Changed
- Lightweight timeouts and other transport failures are treated as inconclusive instead of confirmed dead; explicit HTTP and media failures retain their existing handling.
- The auto-only contract test uses a deterministic ESPN schedule fixture rather than depending on a live 72-hour session window.

## [0.7.2] - 2026-12-08

### Changed
- Manifests now advertise TV catalogs only. Direct movie URLs remain available for previously generated links but are not advertised.
- Documentation now uses neutral search-engine and link-discovery wording.

### Added
- Content and DMCA guidance directing notices to the relevant stream hosts and clarifying user responsibility for sources, provider terms, and local law.

## [0.7.1] - 2026-12-08

### Added
- **F1 Channels** catalog for movie and TV, with one session-independent **F1 - All Channels** item containing the complete GP All Sources URL set.
- Strict rolling TS/HLS playback validation with 30-minute detailed verification, lightweight rechecks, retry backoff, health markers, and shared per-account scheduling.

### Changed
- Plain GP is limited to recently detailed-verified feeds; GP - All Sources retains non-dead backups and unverified feeds.
- Auto and Xtream playback URLs are validated as HLS, with detailed `✅` and lightweight `✔️` markers.

### Removed
- **F1 Live & Upcoming** and its per-session catalog generation. Legacy `f1-live` catalog URLs return an empty list.
- User-supplied M3U/XMLTV and user-owned Xtream backends, their configuration keys, and their health-validation cache.

### Migration
- Install using a generated configured manifest with auto-discovery enabled. Existing auto-discovery configurations continue to work; legacy user-source keys are ignored and never fetched.
- User-source-only configurations with `autoDiscover:false` are no longer valid. Enable auto-discovery to generate a working install.
