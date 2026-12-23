# Changelog

## [0.1.2] - 2026-12-23

### Added

- Auto-refresh Claude subscription quotas directly from Pi Roam via read-only `~/.claude/.credentials.json` and `GET https://api.anthropic.com/api/oauth/usage` (5-minute cache, backoff, latest-observation merge with `claude-code.json` / `snapshot.json`, and safe fallback on error or expiry).
- Owner-only toggle switch in the details popover/sheet (default on, persisted in SQLite) to disable Claude OAuth requests and abort any in-flight check immediately.
- Per-model weekly quota rows for Claude (Opus, Sonnet, Haiku, Fable) in English and Japanese.

## [0.1.1] - 2026-12-23

### Changed

- Organized plugin sources under `src/` by responsibility (Layout B) with no behavior changes.

## [0.1.0] - 2026-12-23

The first release.

### Added

- A title bar item, for the Pi's owner only, showing each of the four subscription quotas as a circular ring with its provider's glyph, always apart: Claude, Google — Antigravity, Google — Gemini App and GPT / Codex.
- Hover/focus tooltips per ring and full details with the 5-hour and weekly windows, progress meters, time left until reset, source and observation age: a popover on a desktop, a sheet on a phone.
- Non-color cues for low and unknown quotas (corner badges on rings, `!` / `!!` in details, dashed rings when unknown/stale, and screen-reader labels).
- Old observations and windows past their reset show as waiting for an update, never as a full quota.
- English and Japanese texts.
