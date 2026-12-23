# Changelog

## [Unreleased]

### Changed

- The title bar shows each quota as a ring with its provider's glyph, in place of text. A ring's tooltip has that quota's numbers.
- The details show each window as a row with a bar and the time left until it resets.

## [0.1.0]

The first release.

### Added

- A title bar item, for the Pi's owner only, with what is left of four subscription quotas, always apart: Claude, Google — Antigravity, Google — Gemini App and GPT / Codex.
- Details with the 5-hour and weekly windows, their reset times, where each number comes from and how old it is: a popover on a desktop, a sheet on a phone.
- Marks for a low quota (`!` at 25% or less, `!!` at 10% or less), also in the text for screen readers.
- Old observations and windows past their reset show as waiting for an update, never as a full quota.
- English and Japanese texts.
