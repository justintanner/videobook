# Development

How to run Videobook from a checkout, what the local server accepts, and how changes are checked and released. The subsystems are described in [architecture.md](architecture.md), and the rules for coding agents are in [AGENTS.md](../AGENTS.md).

Requirements:

- Node.js 22 or newer
- ffmpeg
- 1Password CLI only when loading cloud-provider credentials from `.env.tpl`

Install the application and server workspace from the repository root. The engine is pinned to an exact `videobook-engine` release on npm; a sibling engine checkout is not required.

```bash
cd ~/videobook
npm ci
```

Run locally without cloud-provider credentials:

```bash
npm run dev:local
```

Run with credentials loaded through 1Password:

```bash
npm run dev
```

The frontend is served on port 5173 and the MCP server on port 3001.

The same CLI the package ships runs from a checkout. A checkout keeps its data
in the repository (`books/`, `runtime/app-state.json`, `.env`) instead of
`~/.videobook`, unless `VIDEOBOOK_HOME` or `--home` says otherwise:

```bash
npx tsx server/src/cli/entry.ts serve --headless
npx tsx server/src/cli/entry.ts doctor
npm run build:package && node server/bin/videobook.js serve   # with the built UI
```

`npm run use <tool> key=value` runs one tool through the same CLI with
credentials from 1Password.

## Local request policy

The HTTP server binds to `127.0.0.1`. Every route, including MCP, uploads,
media files, manifests, and archive files, checks the request Host and Origin
before reading a body or accessing data. Only loopback hosts (`localhost`,
`127.0.0.1`, `[::1]`) are accepted. Browser origins may use HTTP or HTTPS on
those hosts at any local port, supporting Vite and preview servers. Foreign,
opaque (`null`), and malformed origins are rejected with HTTP 403. CORS echoes
only an accepted origin. Native clients without an Origin remain supported;
browser requests marked cross-site without an Origin are rejected as well.

The bundled Chrome extension is allowed by its exact stable origin,
`chrome-extension://cebmihgcglhadjckbebmfahaiiljhgdj`. Run
`npm run build:extension` and load `dist-extension` as an unpacked extension
in `chrome://extensions`. Existing unpacked installations must be reloaded
from that build and show this ID. The manifest public key fixes the development
ID; it is not a credential or authentication token. Other extension origins
are rejected.

This is a local single-user service: local processes and accepted local browser
origins can access all books. The request policy is not user authentication,
and book IDs and object hashes are not credentials. Remote or shared hosting
is not supported by this local policy; an authenticated deployment requires a
separate access design. Artifact file and manifest routes resolve only within
the supplied owning book, including range requests.

Media and archive responses also enforce a sandboxed Content Security Policy
and disable MIME sniffing. SVG/HTML source files can render static content but
cannot execute scripts, submit forms, access the local API, or load resources
from external origins. Images and media may use local or embedded data sources;
inline styles remain supported. This protects the trusted local origin when
an imported file is opened directly in a browser.

## Local push checks

Enable the repository's Git hooks once per clone after installing dependencies:

```bash
git config core.hooksPath .githooks
```

The pre-push hook runs `npm run check:dead-code` when the pushed changes include
TypeScript files (`.ts`, `.tsx`, `.mts`, or `.cts`). A failed check blocks the
push. Documentation-only pushes and ref deletions skip it. New refs, or refs
whose remote commit is unavailable locally, are checked against an empty tree.
The check uses the current working tree, so push from the checkout containing
the changes you intend to deliver. It runs locally without the full test suite;
CI still runs its existing Knip check.

## Coding agents

Shared project rules live in [AGENTS.md](../AGENTS.md). Claude Code supports it
natively from v2.1.277; use v2.1.281 or later for the early provider and telemetry
support fixes. See [Anthropic's AGENTS.md documentation](https://code.claude.com/docs/en/memory#agentsmd).

With the default Project instructions setting (`claude-md-or-agents-md`),
Claude reads `AGENTS.md` when no `CLAUDE.md`, `.claude/CLAUDE.md`, or
`CLAUDE.local.md` exists in the working directory or its ancestors. Personal
`~/.claude/CLAUDE.md` and managed instructions continue loading alongside it.
If you keep an ancestor or local instruction file, use `/config` to select
`claude-md-and-agents-md`. This is a user setting; project settings cannot
override it.

Check for the `AGENTS.md loaded` startup message. If the built-in AGENTS.md
plugin is disabled, enable it through `/plugin` and start a new session.
After upgrading from v2.1.276 or earlier, a second session may be needed.
Keep project instructions in `AGENTS.md` and persistent project memory in
Beads (`bd remember`).

## Quality gates

```bash
npm run lint
npm run test
npm run test:pack-install
npm run test:e2e
npm run build
npm run build:server
```

`npm test` discovers integration tests under `src/`, `server/src/`, `extension/src/`, `scripts/` and `tests/`. Use `npm run test:e2e` for `*.e2e.test.ts` browser and end-to-end checks. Both commands run offline.

When running multiple files, full-application browser tests build the current UI into a temporary directory the first time a worker needs it. Later tests on that worker reuse the bundle. Watch reruns rebuild it. A single test file uses Vite's development server to avoid the build. Each fixture connects to its own test library.

`npm run test:models` runs `*.model.test.ts` against the installed visual search model and video cleanup models (PaddleOCR and LaMa). It requires Playwright Chromium. Prepare the visual model with `npm run prepare:search-models -- --download --models visual` and install the cleanup models from the video graphics remover.

`npm run test:live` runs `*.live.test.ts` against paid providers using exported API keys. Pass a file path after `--` to select a check. The prompt rewrite uses OpenAI. Image edit runs each adapter whose provider key is present. Voice uses OpenAI or xAI, and the fallback check requires xAI.

The pack-and-install gate exports the current commit into a temporary directory, runs `npm ci`, checks that the engine comes from npm, builds and packs the `videobook` package, and checks the tarball's size and contents. It then installs the tarball globally into a temporary prefix and checks that every dependency with an install script is on the documented `--allow-scripts` list, that one Sharp copy loads, and that `videobook --version` and `videobook doctor` pass. It prints the installed footprint and the largest packages. It runs `videobook serve --headless` (health, MCP book creation/listing, the library lock, graceful shutdown), `videobook serve` (web UI shell, assets, deep links), and `videobook mcp` over stdio. Finally it repeats the install with install scripts skipped and expects `doctor` to name the `--allow-scripts` remedy, the bundled ffprobe to run, and yt-dlp to resolve from `PATH` or `VIDEOBOOK_YTDLP_PATH`. It uses an isolated data home and caches without provider credentials. `npm run test:pack-install -- --worktree` validates pending changes; `--npm12` also checks npm 12's strict install-script policy; `--artifact-dir <dir>` keeps the tested tarball. `npm run test:clean-install` is an alias.

## Releases

Releases publish through the Release workflow
(`.github/workflows/release.yml`) by npm trusted publishing, with the npm token
as the fallback while it exists. Work lands on `main`; `stable` is the release
branch and always points at the last released commit. A release runs the
gates on `main`, fast-forwards `stable` to that commit, publishes, and tags
`v<version>` on `stable`. `stable` only moves by fast-forward from `main`, and
the release refuses to start if it has diverged. A GitHub ruleset keeps `main`
and `stable` from being deleted.

Set the version in `server/package.json`, rename the changelog's Unreleased
section to that version, and commit on `main`. Then:

```bash
npm run release -- 0.1.0 --dry-run   # every gate, then npm publish --dry-run
npm run release -- 0.1.0             # publish the tested tarball with the token, verify it, fast-forward stable, tag locally
npm run release -- 0.1.0 --push      # publish through the workflow (or the token), push stable, the tag and main, create the GitHub release
```

On the Gas City box, the `mol-videobook-release` formula
(`.beads/formulas/`, served through this repository's `pack.toml` as the
`videobook-release` import) runs the whole release: it writes the version and
changelog commit in a fresh clone, waits for green CI on `main`, then runs
`npm run release -- <version> --push`:

```bash
gc sling videobook/core.control-dispatcher mol-videobook-release --formula --var version=0.4.1
```

The release script runs lint, the dead-code check, the type checks, the full
suite, and the pack-and-install gate on the machine. With `--push`, when the
GitHub environment `npm-publish` exists, it then pushes `stable`, dispatches
the Release workflow on `stable` in mode `preflight` and, when that passes, in
mode `publish` with the release commit and version, and waits for each run.
The workflow packs the tarball, runs the pack-and-install gate with npm 12,
uploads it as an artifact, and publishes that tarball. The script checks the
registry's `dist.integrity` against the artifact's sha512, installs the
release back from npm, tags `v<version>`, pushes the tag and `main`, and
creates the GitHub release with the artifact attached. The workflow's own
inputs, guards and modes are pinned by `tests/v2/release-workflow.test.ts`: the
file's SHA-256, and behind it a validator that allowlists the workflow's job,
step and action-input keys, pins the concurrency group and the three action
commits, rejects any npm, pnpm or yarn publish or stage call outside the one
publish step, and runs the OIDC step against a local fake registry.

A lane can change `release.yml` and that pinned hash in one commit with no
second reader, so the release is where a second reader looks. Before the
script pushes `stable`, the `mol-videobook-release` formula compares
`release.yml` between `origin/stable` and the release commit. When they differ,
also when `origin/stable` has no such file yet, the release stops, the lane
mails the mayor the diff stat and both hashes, and the release continues only
when its bead carries the mayor's note
`release.yml change read: <new sha256>`.

The script never dispatches anything while the environment is missing: a run
that names a missing environment makes GitHub create it without protection,
and only the repository owner creates it. Without the environment (HTTP 404),
without `--push`, or when a completed preflight run fails at the step
`Require an npm trusted publisher`, the script publishes exactly the tarball
its own gates tested with the npm token, the credential Apicity and the engine
use, `op://apicity/NPM_TOKEN/password`. That step fails only when the step
before it, `Verify registry package and OIDC token exchange`, reports that
npm's OIDC exchange answered 401, 403 or 404: npm has no trusted publisher for
the workflow. The OIDC step tries each registry, GitHub and npm request up to
five times while it gets 5xx, 429 or a network error; an error that outlasts
the retries fails that step, and the script stops there instead of falling
back. A cancelled preflight, a failure at any other step, a timeout, or a
GitHub read error also stops without falling back to the token. Before calling
`npm publish`, the token path writes
`.artifacts/release-<version>/token-published` with the tarball's sha512 so a
rerun never uploads twice. It reads the token into a temporary npmrc and
deletes it afterwards; the token never goes into `.env` or GitHub. It then
checks the registry's integrity against that tarball. One
`release: publish path:` line says which path it took and why. The token is
checked before the gates, except when the environment exists and
`release.yml` is already on `stable`: then a refused token is reported and
the release depends on the workflow.

On the workflow path `stable` is pushed before the publish, and on the token
path `npm publish` happens before any push, so once a publish starts a release
only goes forward. Before uploading, only `E404` from `npm view` means the
version is unpublished; any other registry error stops without uploading. After
an upload, `npm view` errors other than `E404` are treated as "not visible yet"
while polling until the 30-minute deadline. A rerun of the same command
finishes a version npm already shows (from `token-published`, the tested
tarball, or the workflow artifact, downloaded again if the clone lost it),
waits up to 30 minutes without re-publishing when a local `token-published`
record, a downloaded workflow artifact, or a completed publish-mode run that
reached the publish step (any publish-step conclusion other than `skipped`, or
none, including a run cancelled during the publish step or failed in a post-job
step) already exists, and otherwise resumes without the gates and dispatches
the same commit again. It never uploads a version npm already shows, never
dispatches while another run for the same commit is active, never bumps the
version, and never resets `stable`. If a published version does not appear on
npm within 30 minutes, it is likely held or staged on npm: do not upload or
dispatch again. The Release check workflow reruns the gates and the npm 12
smoke for every pushed `v*` tag.

A release published through the workflow carries an npm provenance
attestation, which npm creates for every trusted publish; a release published
with the token carries none. `server/package.json` names the GitHub
repository, which trusted publishing requires.

## Engine

For the engine:

```bash
cd ~/videobook-engine
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

## Reference material

Detailed inherited MCP command documentation remains in
`docs/command-reference.md`.

Extract a sanitized, metadata-only Videocity development corpus with:

```bash
npm run extract:videocity-benchmark -- \
  --source-root ~/videocity \
  --project multiculty \
  --output /path/to/new-output-directory
```

The extractor copies no media and marks unreviewed rights and relevance data as
ineligible for the release benchmark.

The application requirements for the searchable audio-notebook MVP are in [mvp-prd.md](mvp-prd.md).

## Repositories

- `~/videobook` — React frontend, MCP server, providers, and job workers
- `~/videobook-engine` — public `videobook-engine` package and storage API
- `~/videocity` and `~/videocity-engine` — unchanged predecessor repositories
