# AGENTS.md

Rules for coding agents working in the Videobook repository.

## This file

- This is the one instruction file for every coding agent, including Claude Code. Put shared rules here, not in a `CLAUDE.md`: with Claude Code's default setting a `CLAUDE.md` replaces this file ([docs/development.md](docs/development.md#coding-agents)).
- Keep it to rules an agent would otherwise break. Explain how a subsystem works in [docs/architecture.md](docs/architecture.md), and delete a rule here when it stops being true.

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | Vite (port 5173) and the MCP server (port 3001) together, with 1Password credentials; `npm run dev:local` runs without them |
| `npm run lint` | ESLint over every `*.ts` and `*.tsx` file; warnings fail |
| `npm run test` | All Vitest integration tests |
| `npx vitest run <file>` | One test file; add `-t "<test name>"` to select tests by name |
| `npm run test:ci` | The suite as CI runs it: the parallel suite, then the two smooth-scene-concat files and the lazy book lifecycle file serially |
| `npm run test:e2e` | End-to-end tests (`vitest.e2e.config.ts`) |
| `npm run test:models` | Local inference checks with the visual search and video cleanup models installed |
| `npm run test:live` | Paid provider checks with exported credentials |
| `npm run check:dead-code` | Knip check for unused files, exports and dependencies |
| `npm run build` | Lint, type-check and build the web UI into `server/ui/` |
| `npm run build:server` | Compile the server into `server/dist/` |
| `npm run docs:commands` | Regenerate `docs/command-reference.md`, `docs/action-coverage.md` and `docs/generation-models.md` |
| `npx tsx server/src/cli/entry.ts <command>` | The `videobook` CLI from source: `serve [--headless]`, `mcp`, `run <tool> k=v`, `tools`, `gc-books`, `doctor`, `--version` |
| `npm run use <tool> key=value` | `videobook run` with 1Password credentials |
| `npm run release -- <version> [--dry-run] [--push]` | Publish to npm and fast-forward `stable` from `main` ([docs/development.md](docs/development.md#releases)) |

Other scripts are in `package.json`. When the client and the server both changed, build the client first: `npm run build && npm run build:server`.

## Git workflow

- Commit your own completed work: this repository opts into the Beads team-maintainer profile (`agent.profile` in `.beads/config.yaml`).
- Work on `main`. Create a branch without asking when the work needs isolation (a large refactor, a risky experiment, parallel agents in the same files), and merge it back into `main` when done.
- Work is done when `npm run lint` and `npm run test` pass and the change is committed with a descriptive message. Commit finished work before handing off.
- If lint or tests fail, fix them before committing. If you cannot, file a bead that describes the failure and hand off with the work uncommitted.
- Before every `git push`, run `npm run check:dead-code` and fix what it reports. Run it yourself: a worktree may not have the pre-push hook.
- `stable` is the release branch. Commit and push to `main`; only `npm run release` moves `stable`, by fast-forwarding it from `main`.
- Push (`git push`, `bd dolt push`) only when asked. Pushing is not part of finishing work.

## Architecture

- **Frontend (`src/`)**: React, TypeScript and Vite SPA, entered through `index.html` → `main.tsx` → `App.tsx`. `useMcpConnection()` connects to `/mcp` with `@modelcontextprotocol/client`; the protocol version is pinned in `src/videobook/mcp-client.ts`, and Vite proxies `/mcp` to the server in dev.
- **Backend (`server/src/`)**: Express MCP server on port 3001 (`PORT`). `index.ts` is a thin entry over `serve.ts` (listen, library lock, hydration, shutdown) and `app.ts` (routes, built UI from `server/ui`); `cli/` is the published `videobook` command. One process owns a library at a time (`<library>/.videobook-server.json`), so `videobook mcp` and `videobook run` relay to a running server.
- **Storage (`videobook-engine`)**: one engine root per book under `VIDEOBOOK_LIBRARY_DIR`. Per-book schedules are engine runtime settings; only application credentials such as X OAuth tokens live outside the books, at `VIDEOBOOK_APP_STATE_PATH`.
- [docs/architecture.md](docs/architecture.md) describes the notebook rounds layout, on-screen graphics, generation memory and test budgets. Read the section before changing that code, and update it in the same commit.

## Data

- Identify artifacts and cells by `artifact_id` / `cell_id` (UUIDv7) and content by `object_hash`. `label` is display text: do not parse it or look anything up by it.
- The user-facing handle of a cell is its grid address, `@a1` to `@bl8` (rows a-z, aa-az, ba-bl; columns 1-8).
- Normalize a project name with `videobook-engine/book-slug` (lowercase ASCII, single hyphens) before saving it or checking that it is unique.
- In generation prompts, name connected inputs by slot (`@image1`, `@video1`, `@audio1`, `@firstframe`, `@lastframe`; `server/src/generation-input-mentions.ts`), not by grid address, so that moving a cell never changes a prompt.
- Place new notebook cells with the helpers in `server/src/notebook-rounds-placement.ts` instead of scanning the grid.

## Server

- Read and write book data and assets through the book's scoped `Engine` from `videobook-engine`, not `node:fs`. Use `node:fs` only for scratch paths the engine returns and for application configuration, and persist finished scratch output with `engine.files.writeFromPath()` or `engine.files.ingestWorkspace()`.
- Call AI and LLM APIs through `@apicity/*` provider packages, not `fetch`. `server/src/usage-providers.ts` has the existing factories.
- Run long or asynchronous work on the `queue` singleton from `server/src/queue.ts`, not inside an MCP tool handler: `queue.enqueueAndWait()` when the tool returns the result, `queue.enqueue()` when it does not.
- Define MCP tools as `ToolDef` objects (`server/src/tools/tool-def.ts`) under `server/src/tools/` and add them to `server/src/tools/index.ts`. `bd memories "MCP tool"` lists the tests, contracts and generated docs that a new or removed tool also changes.
- Mark tools only the web app or the CLI's own commands call with `audience: "app"`; agents never see them ([docs/architecture.md](docs/architecture.md#app-only-tools)).
- Return a tool failure as `{ isError: true, content: [{ type: "text", text: "..." }] }` instead of throwing.
- `src/` may import only the browser-safe files of `server/src/graphics/`, listed as `BROWSER_SAFE_FILES` in `server/src/graphics/browser-safe.test.ts`.

## Client

- Share one `useMcpConnection()` instance through props or Context, and treat its state as read-only.
- Call MCP tools from event handlers or custom hooks, not from a `useEffect`, and guard each call with `if (state !== "ready") return`.
- Wrap tool calls in single-purpose hooks that own the tool name, the arguments and the result parsing (`useSearchTool`, not `useUtils`). Hooks report failures as state, such as `{ error, retry }`.
- Start state in the component that uses it (`useState` or `useReducer`). Lift it only when a second component needs it, and pass props for up to three levels before adding Context.
- Compute derived values during render (`useMemo` when the computation is expensive) instead of storing them, and do not copy MCP data into separate state.
- Use `useEffect` only for subscriptions and listeners, which return a cleanup function, and for imperative DOM work through refs.
- Components render JSX from props. Data fetching and business logic belong in custom hooks.
- Take every color from [docs/palette.md](docs/palette.md), in components and in design mockups alike. Add a color there before you use it.

## Code style

- Write code without comments unless asked for them.
- Use explicit, named types instead of `any`.
- Keep functions flat: return early from guard clauses and extract helpers instead of nesting. Prefer pure functions when an object adds nothing.
- Import types with `import type { Foo } from './foo'`. Write a union type or an `as const` object instead of an `enum`: the client compiles with `verbatimModuleSyntax` and `erasableSyntaxOnly`.
- Use named exports, not default exports.
- Name component files `PascalCase.tsx`, hook files `useThing.ts` and other modules `kebab-case.ts`.
- Client (`src/`): single quotes, no semicolons. Server (`server/src/`): double quotes, semicolons, and `.js` extensions on relative imports. Indent with two spaces in both.

## Testing

- Write integration tests against real dependencies, with no mocks. `server/src/tools/*.test.ts` shows the pattern.
- Pass every time budget you write (a test or hook timeout, a poll timeout, a job or chain wait, a deadline, a subprocess timeout) through `testBudget(ms)` from `server/src/test-budget.ts` instead of a bare number, so it scales with host load. Latency assertions keep fixed numbers.
- Set the worker count with `VIDEOBOOK_TEST_WORKERS`, not `--maxWorkers`, so the time factor counts the same workers.
- To shard `test:ci` on a shared host, run `vitest run --shard=i/N` with all three `--exclude` flags from `package.json`, then run its serial phase once after all shards finish.

## Secrets

- Keep secrets out of code, logs and commits. Read keys from `process.env`: `.env` is loaded with `dotenv/config`, and `.env.tpl` maps provider keys to their 1Password references.
- Environment variables are listed in [docs/configuration.md](docs/configuration.md) and [server/README.md](server/README.md#data-and-configuration).

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->
## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep durable project facts in Beads via `bd remember` rather than in per-tool memory files, which fragment across accounts; per-operator preferences belong in your harness's own memory.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.
<!-- END BEADS CODEX SETUP -->

Create an issue with `bd create "Title" --description="..." -t bug|feature|task|epic|chore -p 0-4` (0 is critical, 2 is the default, 4 is backlog). Add `--deps discovered-from:<id>` when the work came out of another issue.
