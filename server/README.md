# videobook

Videobook is a local-first notebook studio for generative media: images,
videos, audio, prompts, characters and scenes live as cells in an executable
graph, and every change is recorded as a revision. This package installs one
`videobook` command that runs the Videobook MCP server three ways:

- with the web UI at `http://127.0.0.1:3001/`
- headless, serving MCP and the HTTP API only
- over stdio, for agent hosts such as Claude Code

## Requirements

- Node.js 22 or newer.
- macOS (Apple Silicon or Intel), Linux (x64 or arm64), or Windows x64.
  See the platform notes.
- About 800 MB of disk. Installing downloads the ffmpeg and yt-dlp binaries
  from GitHub, and the first video render downloads Chrome Headless Shell
  (about 150 MB) into `~/.cache/videobook/remotion`.
- Native ffmpeg, ffprobe and yt-dlp builds come with the package. Every
  platform falls back to `ffmpeg`, `ffprobe` and `yt-dlp` on `PATH` when a
  bundled binary is missing.

## Install

```bash
npm install -g videobook
videobook doctor
```

npm 12 and newer skip dependency install scripts unless you approve them.
Approve the four that videobook needs, either per install or once for your
user:

```bash
npm install -g videobook --allow-scripts=ffmpeg-static,ytdlp-nodejs,@dolthub/doltlite,esbuild
npm config set allow-scripts=ffmpeg-static,ytdlp-nodejs,@dolthub/doltlite,esbuild --location=user
```

- `ffmpeg-static` downloads ffmpeg, which every media operation needs.
- `ytdlp-nodejs` downloads yt-dlp, which downloading videos from URLs needs.
  Without it, videobook uses `yt-dlp` on `PATH` or `VIDEOBOOK_YTDLP_PATH`.
- `@dolthub/doltlite` uses a prebuilt native binary on macOS
  arm64 and x64, Linux x64 and arm64, and Windows x64, and builds from source
  elsewhere. A source build needs a C/C++ toolchain and the `node-gyp` that npm
  puts on `PATH`.
- `esbuild` checks its platform binary for the Remotion renderer.

npm also reports the install script of `@ffprobe-installer/<platform>`, for
example `@ffprobe-installer/darwin-arm64`. It only marks ffprobe executable,
which videobook does itself when it starts, so it can stay unapproved. With
`--strict-allow-scripts`, approve it too.

`videobook doctor` reports anything missing and prints the fix.

## Run

```bash
videobook                      # same as videobook serve
videobook serve --open         # serve MCP and the web UI, open a browser
videobook serve --headless     # MCP and HTTP API only
videobook mcp                  # MCP over stdio for agent hosts
videobook run list_books       # call one MCP tool and print its result
videobook run create_book name=demo
videobook run upload_file book_id=<id> filename=photo.jpg --base64 data=./photo.jpg
videobook run zoom_video book_id=<id> asset_id=@a1 preview=true --file zooms=./zooms.json --out preview.jpg
videobook tools                # list tools and their parameters
videobook gc-books             # reclaim catalog storage in every book
videobook doctor               # check Node, binaries, native modules and keys
videobook config               # show where each provider key comes from
videobook config set FAL_API_KEY op://Private/FAL_API_KEY/password
videobook config set har_capture failures   # opt in to provider HAR capture
videobook har list --failures  # captured provider calls, newest first
videobook har export --out captures.tar.gz  # scrub-checked captures for apicity
videobook setup 1password --op-vault Private
videobook --version
```

Every command accepts `--port <n>` (default 3001), `--library <dir>`,
`--home <dir>` and `--log-level <silent|error|warn|info|debug>`. Tool
arguments are `key=value`; values that parse as JSON are passed as JSON.
`--file key=path` reads an argument from a file (as JSON when it parses, else
as text) and `--base64 key=path` reads it as base64; `run` reads the file
itself, so the server never opens a path a caller names. When a tool returns a
picture, `run` saves it and prints `Picture saved to <path>` on stderr;
`--out <path>` chooses the file. When
a tool queues a job, `run` waits for it to finish, up to `--timeout <s>`
(default 600), and exits 1 if the job fails. `--no-wait` returns at once,
except on a server that `run` started for itself, which stops when `run`
exits. A single tool call may run longer than five minutes: `run` and `mcp`
reach the server without the 300 s limit Node's fetch puts on response
headers. Exit codes are 0 for success, 1 for a failure and 2 for a usage error.

## Agent hosts

```bash
claude mcp add videobook -- videobook mcp
```

Other hosts take the same command, for example
`{ "command": "videobook", "args": ["mcp"] }`. stdio accepts clients that
start with the 2025-era `initialize` and clients that use MCP 2026-07-28.
While `videobook serve` runs, HTTP clients can connect to
`http://127.0.0.1:3001/mcp`, which speaks MCP 2026-07-28 only.

## One server per library

A library is owned by one videobook process at a time, recorded in
`<library>/.videobook-server.json`. A second `videobook serve` for the same
library exits and names the running URL. `videobook mcp` and `videobook run`
relay to the running server when there is one; otherwise they start one in
their own process, which `videobook mcp` keeps serving HTTP and the web UI
for as long as the agent host keeps it open. `videobook gc-books` refuses to
run while a server owns the library.

## Data and configuration

Installed data lives in `~/.videobook`:

- `books/`, the library of books
- `app-state.json`, connected X and Dropbox accounts and the HAR capture setting
- `.env`, provider keys, also editable from Settings in the web UI
- `har/`, opt-in provider HAR captures (off by default) with an `index.jsonl`

`VIDEOBOOK_HOME` or `--home` moves all four. `VIDEOBOOK_LIBRARY_DIR`,
`VIDEOBOOK_APP_STATE_PATH` and `VIDEOBOOK_ENV_PATH` move one each; `--home`
overrides any of them inherited from your shell. Set `VIDEOBOOK_HOME` and
`VIDEOBOOK_ENV_PATH` in the environment, not in `.env`, because they decide
which `.env` is read.

Caches live in `~/.cache/videobook`. Other settings: `PORT`,
`VIDEOBOOK_FFMPEG_PATH`, `VIDEOBOOK_FFPROBE_PATH`, `VIDEOBOOK_YTDLP_PATH`,
`VIDEOBOOK_RESEARCH_PROXY` (one more try through an `http://` proxy for research
picks TikTok refuses with status code 10231 and for links you add that a site
answers with a bot check),
`VIDEOBOOK_REMOTION_CACHE_DIR`, `VIDEOBOOK_DOWNLOADS_DIR` and
`VIDEOBOOK_LOG_LEVEL`.

## Provider keys

The keys are `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `KIE_API_KEY`, `XAI_API_KEY`, `XAI_MANAGEMENT_API_KEY`, `FAL_API_KEY`,
`FAL_ADMIN_API_KEY`,
`DASHSCOPE_API_KEY`, `ELEVENLABS_API_KEY`,
`MACHGEN_API_KEY`, `WAVESPEED_API_KEY`, `NUNCHUX_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`,
`GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_CLOUD_PROJECT`, `FLOW2API_API_KEY`,
`FLOW2API_BASE_URL`, `X_CLIENT_ID` and `X_CLIENT_SECRET`, `DROPBOX_CLIENT_ID` and
`DROPBOX_CLIENT_SECRET`, and the `B2_*` storage settings. The server starts
without any of them; tools that need one report which.

For **Connect X**, register `http://127.0.0.1:8765/callback` in the X app for local use. The authenticated site at vb.superlzy.com uses `https://vb.superlzy.com/api/x/callback`. Set `VIDEOBOOK_X_CALLBACK_ORIGIN` to specify a different trusted HTTPS origin and register its `/api/x/callback` URL in the X app.

Under **Settings → Chat & analysis** you can select the provider and model for each task separately. Chat applies to this browser. Analysis applies to future work in all projects on this server. For Gemini 4 Neon, Google AI Studio uses `GEMINI_API_KEY` and Vertex AI uses `GOOGLE_API_KEY`. Eligible subscriptions include monthly API credits for [OpenAI](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions), [Google AI Studio](https://aistudio.google.com/docs/google-ai-plans#claim-api-credits), and [Anthropic](https://support.anthropic.com/en/articles/11090124-monthly-api-credits-for-max-ultra-and-team-plans). Flow2API is a media generation service on a usage plan.

**Settings → API credits** links to your OpenAI and Google AI Studio balances. To check the xAI team's prepaid balance on refresh, add a [management key](https://docs.grok.com/developers/management-api-guide) with billing read access under **xAI balance access**. This key is optional for chat and generation.

A key can come from four places. The first one that has it wins:

1. The environment of the videobook process.
2. A value in `.env`, set with `videobook config set <KEY> <value>` or from
   Settings in the web UI.
3. A 1Password secret reference in `.env`, such as
   `op://Private/FAL_API_KEY/password`.
4. A 1Password vault: every item named like an environment variable fills
   that variable, whether or not videobook lists it as a key.

`videobook config` lists every key with its source and masks secret values.
`config get`, `config set` and `config unset` work on one key and edit
`.env` atomically. `config set` refuses a key that your shell already
exports, because the exported value would win.

### 1Password

References and vaults need the [1Password CLI](https://developer.1password.com/docs/cli/)
(`op`). When a server starts, videobook resolves every `op://` value in the
environment and `.env`, and every key the vault has, in one `op inject` run.
`videobook run` and `videobook mcp` skip this when they relay to a running
server.

```bash
videobook setup 1password --op-vault Private      # use op's own sign-in
videobook setup 1password --op-vault Apicity --op-token env:OP_SERVICE_ACCOUNT_TOKEN
videobook doctor                                  # shows which keys came from 1Password
videobook setup 1password --remove
```

`setup 1password` saves `VIDEOBOOK_OP_VAULT` and `VIDEOBOOK_OP_SERVICE_TOKEN`
in `.env`, then lists the vault to report which keys it holds; `--no-verify`
skips the listing. A vault item supplies a key when its title is the key name,
and the value is read from its `password` field, for example
`op://Apicity/OPENAI_API_KEY/password`.

The token setting takes `env:VAR`, `$VAR` or a literal service-account
token. Prefer `env:VAR`, which keeps the token out of the file. When
`OP_SERVICE_ACCOUNT_TOKEN` is exported, setup records
`env:OP_SERVICE_ACCOUNT_TOKEN`. Without a token, `op` uses its own sign-in.
The token reaches `op` only through its environment, never its arguments.

A reference that does not resolve is left unset, so it is never sent to a
provider as a key. The server and `videobook doctor` report it. Keys that
come from 1Password are read-only in Settings.

## Platform notes

- macOS on Apple Silicon is the primary platform.
- macOS on Intel is supported.
- Linux x64 and arm64 are supported.
- Windows x64 is supported. Windows has no SIGTERM, so stopping
  `videobook serve` from another process ends it without a clean shutdown,
  and the next start replaces the lock file it leaves. The Release check
  workflow runs the pack-and-install smoke on Windows for every release tag.

## Security

Videobook is a local, single-user service. It listens on `127.0.0.1` only and
accepts requests from loopback hosts and origins. It has no user
authentication, so do not expose it to other machines or share it between
users.

## License

MIT
