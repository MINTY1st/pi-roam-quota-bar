# Quota Bar

A [Pi Roam](https://github.com/earendil-works/pi) plugin that shows how much of your Claude, Google and GPT subscription quotas is left, in the title bar. Only the Pi's owner sees it.

Each quota is a ring in the title bar: the arc is what is left, and the glyph in the middle says whose quota it is. Point at a ring, or move the focus to it, for that quota's numbers.

Select a ring for the details of all four: the 5-hour and weekly windows (for Claude also the weekly windows of single models), how long until each resets, where the number comes from and how old it is. They open in a popover on a desktop. On a phone the four rings are one button, which opens them in a sheet. The texts are in English and Japanese.

## Preview

| Desktop (Dark) | Desktop (Light) | Phone (Dark) |
|---|---|---|
| ![Desktop dark mode with four circular quota rings and detail popover](docs/screenshots/desktop-dark-details.png) | ![Desktop light mode with four circular quota rings and detail popover](docs/screenshots/desktop-light-details.png) | ![Phone dark mode with compact four-ring button and detail sheet](docs/screenshots/phone-dark-details.png) |

## Four tracks, always apart

The quotas are never added up, and one never stands in for another. In particular, Antigravity and Gemini App are both Google's but have separate quotas, so they are separate tracks.

| Track | Glyph | Read from |
|---|---|---|
| Claude | Asterisk | Claude's usage API with Claude Code's sign-in (Claude OAuth), `claude-code.json` and `snapshot.json` |
| Google — Antigravity | A | `agy usage --json` (its Gemini group only) and `snapshot.json` |
| Google — Gemini App | Four-pointed star | `snapshot.json` |
| GPT / Codex | Hexagon | `codex app-server` (`account/rateLimits/read`) and `snapshot.json` |

`claude-code.json` and `snapshot.json` are the state files of [`pi-quota-bar`](https://www.npmjs.com/package/@minty1st/pi-quota-bar). Where a track has more than one source, the newest observation counts. When Claude's usage can't be fetched, its files go on counting.

- A ring shows the lower of a track's windows. A dot marks 25% or less, `!` marks 10% or less; the details write them as `!` and `!!`.
- A dashed ring with no arc means that nothing is known, and the details say why: for example, the command isn't installed or isn't signed in.
- An observation older than 30 minutes, or a window past its reset, shows as "waiting for an update" with a dimmed ring, never as a full quota.

## Requirements

- Pi Roam 1.10 or newer (tested with 1.11.0), which needs Node 26.15.1 or newer.
- Any of these sources, on the computer Pi Roam runs on and as the same user. A track without a source keeps its dashed ring; the others work.

| Track | Needs |
|---|---|
| Claude | Claude Code, signed in with a subscription, with its credentials in `~/.claude/.credentials.json`; or `pi-quota-bar` |
| Google — Gemini App | [`pi-quota-bar`](https://www.npmjs.com/package/@minty1st/pi-quota-bar) running in Pi, with that provider set up |
| Google — Antigravity | The `agy` command, signed in; or `pi-quota-bar` |
| GPT / Codex | The `codex` command, signed in; or `pi-quota-bar` |

The commands must be on the `PATH` of the Pi Roam server.

## Install

On the running Pi:

```sh
pi-roam plugin install npm:@minty1st/pi-roam-quota-bar
```

Or from git:

```sh
pi-roam plugin install git:github.com/MINTY1st/pi-roam-quota-bar
```

Pi Roam shows what it found and asks before it installs. You can also use **Add plugin** on the Plugins page. The plugin's name in Pi Roam is `minty.quota-bar`.

To update it, or to remove it:

```sh
pi-roam plugin update npm:@minty1st/pi-roam-quota-bar
pi-roam plugin remove npm:@minty1st/pi-roam-quota-bar
```

## Configuration

**Claude OAuth auto-refresh**, a switch in the details, says whether the plugin fetches Claude's usage with Claude Code's credentials. It is on by default. Turned off, a running request ends at once, the credentials are no longer read, and Claude's track uses the state files only. Pi Roam stores the setting, so it holds for all of the owner's devices and after a restart.

The folder of the state files is an environment variable of the Pi Roam server:

| Variable | Default | Meaning |
|---|---|---|
| `PI_QUOTA_BAR_STATE_DIR` | `~/.local/state/pi-quota-bar` | The folder of the state files, as an absolute path |

`XDG_STATE_HOME` is not followed. If `pi-quota-bar` keeps its files there, name the folder with `PI_QUOTA_BAR_STATE_DIR`.

## Privacy and security

- **Owner only.** The server gives the quotas to the Pi's owners alone; for anyone else it refuses, and the page shows nothing.
- **One credential, read only.** While Claude OAuth auto-refresh is on, the plugin reads the access token in `~/.claude/.credentials.json`. It never writes that file and never renews the token: once it has expired, nothing is sent until Claude Code renews it. The file must be `0600` and at most 64 KiB, nobody else may write to `~/.claude`, both must be owned by the user Pi Roam runs as, and links are refused. The plugin never opens `auth.json`, cookies or Pi Roam's secrets. `agy` and `codex` use their own sign-ins.
- **Closed data.** The page gets fixed codes, numbers and booleans only. Tokens, account IDs, paths and error texts have no field to travel in.
- **State files** are only read, never written. The folder must be `0700` and the files `0600`, owned by the user Pi Roam runs as; links are not followed, and files over a size limit are refused.
- **Commands** run without a shell, with fixed arguments, a time limit and an output limit. They get a short list of environment variables (such as `PATH`, `HOME` and the proxy settings), so no API key of the server's reaches them.
- **Network.** The plugin makes one request of its own, `GET https://api.anthropic.com/api/oauth/usage`, only while Claude OAuth auto-refresh is on. The token goes to that address alone: redirects are refused. It has a time limit and an answer size limit. The plugin sends no telemetry. `agy` and `codex` ask their own services.
- **Only while needed.** The files are read every 60 seconds; Claude's usage is fetched and each command runs at most every 5 minutes after an answer, only while an owner has the page open. After a failure each is tried again after 1 to 10 minutes. Turning the switch on fetches at once.

## Limitations

- The numbers are what this computer observed. They are not matched to the account selected in Pi Roam, and use on another device shows only once a source reports it.
- Gemini App is only as fresh as `pi-quota-bar`'s files, and so is Claude while its usage can't be fetched: when Pi isn't running, they turn to "waiting for an update" after 30 minutes.
- Only the 5-hour and weekly windows of a plan are shown, and for Claude the weekly ones of Opus, Sonnet, Haiku and Fable. Credits and spend limits are not.
- Claude Code's credentials are read from the default folder only: `CLAUDE_CONFIG_DIR` is not followed, nor is the macOS Keychain read.
- Antigravity's limits for models other than Gemini are not shown.
- `codex` runs with its default home folder: `CODEX_HOME` is not passed on.
- Claude's usage API is not a documented public API. It, the output of `agy usage --json`, the Codex App Server and the state files may change with their versions. A track whose source can't be read says so, and the others go on.
- Tested on Linux. macOS and Windows are not verified, and file permissions are not checked on Windows.

## Development

Needs Node 26.15.1 or newer. The tests are written for Linux.

```sh
npm ci --ignore-scripts
npm run check      # types, Biome and Pi Roam's plugin check
npm test           # server tests, with stand-ins for agy and codex
npm run test:page  # page tests
```

The tests use no real account. The browser test is separate and needs a Chromium:

```sh
CHROMIUM_BIN=/path/to/chrome-headless-shell npm run test:browser
```

## Publishing

An owner-pushed `vX.Y.Z` tag starts [the publishing workflow](https://github.com/MINTY1st/pi-roam-quota-bar/blob/main/.github/workflows/publish.yml). The tagged commit must be in `main`, and the tag, `package.json`, `package-lock.json` and `plugin.json` must have the same version. The checks run without publishing credentials; a separate job publishes the verified tarball with provenance, and a third one creates the GitHub Release.

npm can't publish the first version of a package through Trusted Publishing, so publish that one by hand. Then, in the package's **Settings → Trusted Publisher**, select GitHub Actions, enter this repository and the workflow filename `publish.yml`, and leave the environment name empty. Don't push a release tag before that. No npm token or GitHub secret is needed.

## Trademarks

Claude is a trademark of Anthropic. Gemini and Antigravity are trademarks of Google. OpenAI, GPT and Codex are trademarks of OpenAI. The names only identify the services whose quota is shown. This project is not affiliated with, sponsored by or endorsed by Anthropic, Google or OpenAI.

## License

[MIT](LICENSE)
