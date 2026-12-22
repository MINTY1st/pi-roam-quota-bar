# Quota Bar

A Pi Roam plugin (`minty.quota-bar`) that shows how much of the Claude, Google and GPT subscription quotas is left, in the title bar, to the Pi's owner only.

## What it shows

Four tracks, always apart. They are never added up, and one never stands in for another.

| Track | Read from |
|---|---|
| Claude | `claude-code.json` and `snapshot.json` |
| Google — Antigravity | `agy usage --json` (the Gemini group only) and `snapshot.json` |
| Google — Gemini App | `snapshot.json` |
| GPT / Codex | `codex app-server` (`account/rateLimits/read`) and `snapshot.json` |

The files are those `pi-quota-bar` writes in `~/.local/state/pi-quota-bar`. The folder must be `0700` and the files `0600`, all owned by the user Pi Roam runs as. `PI_QUOTA_BAR_STATE_DIR` (an absolute path) names another folder.

- An observation older than 30 minutes, or a window past its reset, shows as "waiting for an update", never as a full quota.
- `!` marks 25% or less, `!!` marks 10% or less.
- The files are read every 60 seconds while an owner has the page open. The commands run at most every 5 minutes.

## What it never does

It reads no credentials (`auth.json`, `~/.claude/.credentials.json`, cookies, Pi Roam's secrets) and passes no API keys to the commands. The page gets closed codes and numbers only: no tokens, account IDs, paths or error texts.

The numbers are what this computer observed. They are not matched to the account selected in Pi Roam.

## Development

Needs Node 26.15.1 or newer.

```bash
npm install --ignore-scripts
npm run check
npm test
npm run test:page
CHROMIUM_BIN=/path/to/chrome-headless-shell npm run test:browser
```
