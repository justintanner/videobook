# Architecture

How Videobook's parts work, for people and coding agents who change them. The rules agents must follow are in [AGENTS.md](../AGENTS.md); this file holds the descriptions those rules point to. When a change alters one of these subsystems, update its section in the same commit.

## Frontend, backend and storage

**Frontend (`src/`)**: React + TypeScript + Vite SPA. Entry: `index.html` → `main.tsx` → `App.tsx`. Uses `useMcpConnection()` over `@modelcontextprotocol/client` to connect to `/mcp`, with the MCP protocol version pinned in `src/videobook/mcp-client.ts`. Vite proxies `/mcp` to the server in dev.

**Backend (`server/src/`)**: Express MCP server on port 3001 (`PORT` overrides it). `server/src/index.ts` is a thin entry over `server/src/serve.ts` (`startServer`: listen, library lock, hydration, shutdown) and `server/src/app.ts` (routes and built-UI serving from `server/ui`). `server/src/cli/` is the published `videobook` command (serve, mcp, run, tools, gc-books, doctor); only one process owns a library at a time (`<library>/.videobook-server.json`), so `mcp` and `run` relay to a running server. The modern-only `createMcpHandler` endpoint rejects legacy protocol traffic. Tools are `ToolDef` objects (`server/src/tools/tool-def.ts`) defined in `server/src/tools/*.ts` and registered through `server/src/tools/index.ts`.

**Domain/storage (`videobook-engine`, pinned in `package.json` and `server/package.json`)**: one isolated UUIDv7 engine root per book, providing Dolt-native artifact, file/CAS, metadata, history, notebook, canonical-sequence, and runtime-job operations on embedded DoltLite. All managed data goes through the scoped book `Engine`, and the job queue runs on the engine's runtime tables. Project names are lowercase ASCII slugs with single hyphens, normalized with `videobook-engine/book-slug` before persistence and uniqueness checks. Artifacts and cells carry no slugs: identity is `artifact_id`/`cell_id` (UUIDv7) plus content-addressed `object_hash`, the user-facing handle is the grid address `@a1`-`@bl8` (lettered rows a-z, aa-az, ba-bl; numbered columns 1-8, so the top row reads `@a1` through `@a8`), and `label` is display-only text that is never parsed or looked up.

Book roots live under `VIDEOBOOK_LIBRARY_DIR`. Per-book schedules use engine runtime settings; only application credentials such as X OAuth tokens live at `VIDEOBOOK_APP_STATE_PATH`. The other environment variables are in [configuration.md](configuration.md) and [storage.md](storage.md#object-storage).

The client compiles with `tsconfig.app.json`, the Vite config with `tsconfig.node.json`, and the server with `server/tsconfig.json`. Library versions are in `package.json` and `server/package.json`.

## Notebook layout: rounds

The model is `server/src/notebook-rounds.ts`, with `notebook-rounds-arrange.ts` for Clean/`relayout_notebook` and `notebook-rounds-placement.ts` for every new cell.

Each generator gets a band: its input chains end at the left, its takes stack in one column per prompt version (grouped by prompt text, in run order; the generator heads its current prompt's column, earlier versions get a history tile drawn by `NotebookGridBoard` from `src/videobook/notebook-round-headers.ts`), and a take's follow-ups (renders, posts) run right of the rounds.

Derived media goes beside its source, then down the child column; unlinked cells pack after the bands; Timeline rows come last; goal notebooks keep `notebook-goal-layout.ts`. New placement code should call these helpers, not scan the grid itself.

When `video_graphics`, `caption_video`, `edit_video` or `remove_video_graphics` renders a copy, an explicit `notebook_id` selects its destination. Otherwise the request uses the active notebook if it contains the source, then the sole notebook containing it. The render returns the output cell ID and grid address. If no notebook qualifies or several qualify without an active match, the rendered asset remains in the book and the completed result carries a placement warning.

Generation-cell prompts name connected inputs by slot (`@image1`, `@video1`, `@audio1`, `@firstframe`, `@lastframe`; see `server/src/generation-input-mentions.ts`), never by grid address, so moving cells never changes a prompt.

## On-screen graphics

The code is in `server/src/graphics/`. A video's graphics are a document of up to 24 layers (text, image, QR, shade, and a solid `box` that covers burned-in text) kept in book settings (`graphics.draft.<artifactId>`, `graphics.templates.v1`, `graphics.logo.v1`). `src/` imports only its browser-safe files, which `server/src/graphics/browser-safe.test.ts` lists and checks.

An image layer with `role: "logo"` is the video's logo: `video_graphics` `set_logo` saves the book's logo (image, position, size, opacity) in `graphics.logo.v1`, a video without saved graphics starts with it on top of the default look, `apply_template` keeps it, saved templates drop it, and forgetting the image clears it.

`server/src/remotion/graphics/GraphicsOverlay.tsx` draws both the editor preview (`@remotion/player`) and the render, which the `render_graphics` job makes as Remotion `renderStill` PNGs, plus short frame sequences for slide, pop and word transitions (`server/src/graphics/timing.ts`), composited onto the video by one FFmpeg pass. A subtitle render with graphics draws `GraphicsOverlay` per frame under the captions in one encode, and a draft's frame `{ aspect, fit, focus }` reframes a render into a new cell.

The `video_graphics` tool (one `op` argument, including `apply_template` for up to 50 videos) backs the editor (`src/videobook/useGraphicsEditor.ts`, `src/components/videobook/graphics/`); chat opens the editor through the `show_graphics` view action, and `apply_watermark` and goal finishing (with a short's burned title) burn their watermark through the same renderer.

## Generation memory

Two book settings (`server/src/generation-memory.ts`, `server/src/generation-model-memory.ts`) that every notebook payload (`get_notebook`, `list_notebooks`, `create_notebook`, `ensure_notebook_workflow_scaffold`) carries back. Both read as `{}` when nothing is stored, and reads drop malformed entries.

**`generation-provider-memory`** (payload `generation_provider_memory`, `Record<string, string>`) maps a catalog model family id (the `family.id` of `list_generation_models` rows) to the provider chosen for that family, such as `{ "<family id>": "fal" }`. Family ids match `/^[a-z][a-z0-9:._-]{0,180}$/` and providers `/^[a-z][a-z0-9-]{0,40}$/`. Only `remember_generation_provider` (`family_id`, `provider`) writes it: it sets one entry, keeps the others, returns the whole map as `{ generation_provider_memory }`, and refuses a malformed family or provider. The Provider select in the cell editor, the chat generation review, the Actions sheet and the fullscreen image editor share this one map: each preselects the remembered provider while it is configured and can take the inputs, and each writes it only when the user picks a provider, never when only the model changes.

**`generation-model-memory`** (payload `generation_model_memory`, `{ image?: string; video?: string }`) holds the model id of the last image and the last video generation in the book. No tool writes it directly: `run_notebook_cell` records it after dispatching a `generate_image` or `generate_video` cell whose tool is unset or `generate_<media>` and whose model makes that media with a text-to-image or image-edit operation (image) or a text, image or reference-to-video or video-edit operation (video). A failed write only logs `generation-model-memory-write-failed`.

A generation cell or chat generation with no model (`create_notebook_cell`, the add menu, the canvas Generate items, chat routing) starts on the remembered model when it is listed, available and can take the inputs, else on another endpoint of the same family and provider, else on the default model. An explicit model always wins.

## Research books and nightly remake

Daily TikTok research (`server/src/trending/`, `server/src/tools/trending-research.ts`, `server/src/jobs/trending-*.ts`) stores schedules, sighting ledgers, verdicts and run history on a per-country control book (`tiktok-<cc>-research`) and cuts a day book (`tiktok-<cc>-YYYY-MM-DD`) at the local cutoff.

An optional per-schedule `remake` setting (`enabled`, `nightlyBudgetUsd`, `character: { bookId, artifactId, description }`, optional `ownHandle`; off by default) runs `trending_remake` (`server/src/trending/remake.ts`) once a day book's downloads settle, or on demand via `trending_research` `op=remake` (`/trending remake`). It walks the night's ranked list in rank order (delivered clips first, then runners-up, using stored judge verdicts for free to skip personless clips and downloading runners-up on demand), runs at most three single-pass OpenAI clip-understanding checks (`server/src/trending/remake-analysis.ts`), trims clips over 15 s with FFmpeg, copies the configured character image once without `describe_image`, submits at most one `fal:heygen/heygen-video/reference-to-video` request (`ultraquality`, `2k`, safety checker off, duration ≤ 15 s) with zero paid retries, burns the `povcat2` graphics overlay (`server/src/trending/remake-graphics.ts`) with creator credit inherited across generated takes (`server/src/graphics/credit.ts`), and stages a TikTok draft Post cell without publishing or exporting to iCloud. The scheduler records when the setting was enabled and spends only on the latest settled cut from the current local date, completed after that timestamp. Cuts written before completion timestamps were recorded require an on-demand remake. An on-demand older cut shares the same local night's cap and generation limit. Before each paid dispatch the worker checks the current pause and enable settings, rejects nonpositive or warned quotes, and reserves the attempt in the control book. Unsettled calls count at their estimate. The per-date generation receipt records the usage row and provider request ID independently of download retries. Before checking a candidate, the budget must cover its full 4,096-token output allowance and a 15-second HeyGen take alongside the day book’s existing usage. A response truncated at the token cap ends paid work for that night.

If acknowledgement is lost, the worker searches fal request history for up to two hours from reservation. It accepts a single request whose endpoint, full payload and submission time match the reservation within five minutes. With a request ID, the collection deadline is 48 hours from reservation. Retries back off to 15 minutes between scheduler visits, including after local errors and credential failures. The remake worker renews or restores the artifact lease and records the result before finishing the notebook. Pausing automation or disabling the schedule still allows collection. Graphics and draft creation resume when enabled. The generic provider poller leaves these tasks to the remake worker. Other free processing reuses its output artifacts and records a terminal reason after three failures. Ordinary research uses normal automatic tagging. Remake-only runner-ups and trims use cached evidence for tags, and the generated take and finished render skip tagging, analysis and transcription.

## Test budgets

Test budgets scale with host load through `server/src/test-budget.ts`. `vitest.config.ts` multiplies `testTimeout` (real-media and FFmpeg tests), `hookTimeout` (fixture setup) and the `expect.poll` timeout (probe/poll) by one factor per run and hands that factor to every worker. Any other budget (a test or hook timeout, a poll timeout, a job or chain wait, a deadline, a subprocess timeout) goes through `testBudget(ms)` instead of a bare literal. Latency assertions stay fixed.

The factor is 1 on GitHub Actions; locally it is (1-minute load average + workers) / cores, from 1 to 6. `VIDEOBOOK_TEST_TIME_SCALE` overrides it.

Workers are 2 on GitHub Actions; locally cores − 2 (at most 8), minus two for each full multiple of the core count in the 1-minute load average, never below 2. `VIDEOBOOK_TEST_WORKERS` overrides them; set it instead of `--maxWorkers` so the factor counts the same workers. When sharding `test:ci` on a shared host, run `vitest run --shard=i/N` with its two `--exclude` flags and no `--maxWorkers`, then the serial smooth-scene-concat step.
