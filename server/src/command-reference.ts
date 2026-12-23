import { FRONTIER } from "@apicity/cost";
import { FRONTIER_CATALOG_GAPS } from "./media/frontier-gaps.js";
import { IMAGE_VIDEO_FRONTIER_TYPES } from "./media/frontier.js";
import { listModels, modelIsHidden } from "./media/listing.js";
import type { ModelEntry } from "./media/types.js";
import type { Command } from "./tools/video-editing-command-contract.js";
import type { ToolDef } from "./tools/tool-def.js";
import { buildWorkspaceActionCatalog } from "./workspace-action-catalog.js";
import { WORKSPACE_ACTION_SURFACES } from "./workspace-action-surfaces.js";
import type { WorkspaceAction, WorkspaceActionCatalog } from "./workspace-action-contract.js";

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function escapeTable(value: string): string {
  return oneLine(value).replaceAll("|", "\\|");
}

export function renderCommandReference(
  tools: readonly ToolDef[],
  commands: readonly Command[],
): string {
  const toolLines = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tool) => `- \`${tool.name}\` — ${oneLine(tool.description)}`);
  const catalog = buildWorkspaceActionCatalog(tools, commands);
  const commandLines = [...catalog.actions]
    .sort((a, b) => a.command.localeCompare(b.command))
    .map((command) => {
      const aliases = command.aliases ?? [];
      const aliasText = aliases.length > 0 ? ` (aliases: ${aliases.map((alias) => `\`${alias}\``).join(", ")})` : "";
      const target = command.handler.kind === "tool"
        ? `; MCP: \`${command.handler.tool}\``
        : command.handler.kind === "ui" ? `; UI: \`${command.handler.action}\`` : "; preview or workspace operation";
      return `- \`${command.command}\`${aliasText} — ${oneLine(command.description)}${target}`;
    });

  return `# Command Reference

Every current MCP endpoint and discoverable action is listed once. Use the Actions button on any screen, press Ctrl+Shift+K / Cmd+Shift+K, or type a slash in chat to browse the complete catalog. Search includes aliases and descriptions. A command with missing arguments opens its form; media, notebook, entity, track and clip selectors provide targets. Image and video generation choose a provider first, then one of that provider's models. Shared fields stay in the form, and a cost review appears before generation.

Media commands \`/delete\`, \`/reverse\` and \`/trim\` target media, and media trimming uses seconds. \`/export\` (also \`/export-sequence\`) queues an export of the current sequence; \`/export @sequence-main\` remains accepted. Timeline clips are edited in the timeline editor. Use grid addresses such as \`/crop @a1\` or \`/trim @a1 0 2\`.

Image, video and audio generation runs through \`generate_image\`, \`generate_video\` and \`generate_audio\` with a model id from \`list_generation_models\`; see [generation-models.md](generation-models.md). Slash aliases match their canonical action in search. The legacy \`/skeleton\` shortcut opens a reviewed AI pose-guide request. Import owns upload transport and duplicate-byte checks; it uses a native file picker. Set \`VIDEOBOOK_DOWNLOADS_DIR\` to override the server's default Downloads directory.

Routine pointer actions return focus to chat. Editing fields, open dialogs, keyboard navigation and native playback retain focus. Closing a dialog restores its opener when appropriate; delayed work cannot take focus from a newer edit.

## MCP endpoints (${tools.length})

${toolLines.join("\n")}

## Slash actions (${catalog.actions.length}; ${commands.length} dedicated command routes)

${commandLines.join("\n")}
- \`/<project-name>\` — Switch to that project; generated dynamically for each project whose name does not conflict with a command or alias.
`;
}

function actionReview(action: WorkspaceAction): string {
  const rules = action.confirmationRules ?? [];
  if (rules.length === 0) return action.confirmation;
  const conditions = new Map<string, string[]>();
  for (const rule of rules) {
    const condition = Object.entries(rule.when).map(([name, value]) => `${name}=${value}`).join(" ");
    conditions.set(rule.confirmation, [...conditions.get(rule.confirmation) ?? [], condition]);
  }
  return [...[...conditions].map(([confirmation, list]) => `${confirmation} (${list.join(", ")})`), `otherwise ${action.confirmation}`].join("; ");
}

export function renderWorkspaceActionCoverage(catalog: WorkspaceActionCatalog): string {
  const rows = [...catalog.actions].sort((left, right) => left.id.localeCompare(right.id)).map((action) => {
    const target = action.target.argument ? `${action.target.kind}${action.target.multiple ? " selection" : ""}: ${action.target.argument}` : action.target.kind;
    const handler = action.handler.kind === "tool" ? action.handler.tool : action.handler.kind === "ui" ? action.handler.action : action.handler.command;
    return `| \`${action.id}\` | \`${action.command}\` | ${action.aliases.join(", ")} | ${action.scope} | ${escapeTable(target)} | \`${handler}\` | ${action.surfaces.join(", ")} | ${action.focus} | ${escapeTable(actionReview(action))} |`;
  });
  const surfaces = Object.entries(WORKSPACE_ACTION_SURFACES).map(([name, entry]) => `| ${name} | [${entry.component}](../${entry.component}) | ${entry.trigger} |`);
  const workflows = catalog.tools.filter((entry) => entry.exposure === "workflow").map((entry) => `| \`${entry.tool}\` | \`${entry.actionId}\` | ${escapeTable(entry.reason)} |`);
  return `# Workspace action coverage

Generated by \`npm run docs:commands\` from the registered tools, command definitions and surface contracts. ${catalog.tools.length} active endpoints map to ${catalog.actions.length} visible actions or their owning workflows. Unknown endpoints, handlers, aliases and missing declared surfaces fail the catalog contract.

The browser regression suite checks catalog equality, complete slash traversal, typed form discovery, named target selection, menu and slash parity, review and cancellation, real media mutations and focus. Provider generation, posting and OS clipboard integration require separate execution validation; opening a form never starts a paid job or publishes content.

## Surface entry points

| Surface | Component | Entry point |
| --- | --- | --- |
${surfaces.join("\n")}

## Actions

Review is what the action sheet asks before Run action. A tool billed per operation is reviewed by its arguments: the first listed condition the form matches applies, and any other call gets the review after "otherwise".

| Stable ID | Command | Aliases | Scope | Target | Handler | Surfaces | Focus | Review |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}

## Transport and workflow ownership

| Endpoint | Visible owner | Reason |
| --- | --- | --- |
${workflows.join("\n")}
`;
}

function visibility(entry: ModelEntry): string {
  if (entry.retired) return `retired ${entry.retired.on} by ${entry.retired.by}; use \`${entry.retired.replacement}\``;
  return modelIsHidden(entry) ? "hidden" : "visible";
}

export function renderGenerationModels(): string {
  const models = listModels({ includeHidden: true });
  const rows = models.map((model) => {
    const refs = model.slots.map((slot) => `${slot.role} ${slot.min}-${slot.max ?? "n"}`).join(", ") || "none";
    const modes = model.modes.length > 1 ? model.modes.map((mode) => mode.id).join(", ") : "";
    return `| \`${escapeTable(model.id)}\` | ${escapeTable(model.title)} | ${model.media} | ${model.entry.operations.join(", ")} | ${escapeTable(refs)} | ${modes} | ${visibility(model.entry)} |`;
  });
  const gaps = Object.entries(FRONTIER_CATALOG_GAPS).map(([endpoint, reason]) =>
    `| ${escapeTable(endpoint)} | ${escapeTable(reason)} |`).join("\n");
  const boards = IMAGE_VIDEO_FRONTIER_TYPES.map((type) => FRONTIER[type]);
  const unmapped = [...new Set(boards.flatMap((snapshot) =>
    snapshot.entries.filter((entry) => entry.endpoints.length === 0).map((entry) => entry.model)))];
  const captured = [...new Set(boards.map((snapshot) => snapshot.capturedOn))].sort().join(", ");
  return `# Generation Models

Generated by \`npm run docs:commands\` from the media catalog (\`server/src/media/catalog.ts\`). Call \`generate_image\`, \`generate_video\` or \`generate_audio\` with one of these model ids; \`list_generation_models\` returns the same list with every option, enum, range and default read from the apicity schemas.

Image and video pickers rank exact catalog endpoints using the committed top-10 snapshots in @apicity/cost (captured ${captured}), originally sourced from Artificial Analysis. No leaderboard is fetched at runtime. Rankings are per operation: t2i, i2i, t2v, i2v, v2v, and r2v (derived from the text/image-to-video boards). Each ranked option shows rank, Elo, and a bundled price label; prices are indicative ranges, not a quote for the selected settings.

Configured frontier models appear first; other models retain their existing order in a separate group. Providers without credentials are marked unavailable. Saved selections and defaults stay unchanged. Catalog variants on a frontier board are included even if previously hidden; non-frontier hidden variants remain hidden. A model version or lite variant never inherits another endpoint's score.

A retired model stays in this table so that books which name it still open, but no picker offers it, and a new generation or estimate with it is refused with a message that names who retired it, when, and the model that replaces it.

Video generation defaults to a 9:16 aspect. Edit, lip sync, upscale and motion-control models leave aspect unset, so a provider that follows an omitted aspect keeps the source framing, including a 16:9 source. An explicit setting or a remembered notebook aspect still wins. Explicit reframe models still default to 9:16.

Kling 4 supports text, frames, references and video editing; it appears in the unranked group. Multi-shot requests use the sum of shot durations for billing. HeyGen Video text-to-video, image-to-video and reference-to-video use their exact frontier rankings. HeyGen Video endpoint IDs start with \`fal:heygen/heygen-video/\`.

HeyGen Avatar 3 and 4 digital twins are text-to-video with a stock avatar (Abigail Office Front) and voice (Ivy); the prompt is the spoken script. Avatar 5 uses the SDK defaults Abigail Sofa Front and Warm Pro Narrator. Avatar 4 image-to-video animates an image with the script and defaults to Ivy. Connected audio overrides speech synthesis. Video Agent v2 and v3 accept a production prompt. HeyGen lipsync, translation, filler-word removal, HeyGen Voice TTS and Ideogram vector endpoints are outside this catalog addition.

Kie Kling 4.0 reference-to-video and keyframe-to-video, PixVerse V6 Max text-to-video and image-to-video, OmniHuman 2.0 and the Kie Grok Imagine Video 1.5 preview are on no top-10 board, so they appear in the unranked group. Kling 4.0 prompts name connected media as Kling 4.0 documents them: \`@image_1\` and \`@video_1\` for references, \`@first_frame\`, \`@keyframe_1\` and \`@last_frame\` for frames; with no media connected, both endpoints generate from the prompt alone. PixVerse V6 Max image-to-video follows the image's aspect ratio. OmniHuman 2.0 renders as long as its driving audio. The Kie Grok Imagine Video 1.5 preview has two modes. Frames takes a reference image plus optional first and last frames; Loop takes a loop image (\`loop_url\`, \`@loop\`) that the clip starts and ends on, and the loop image is also the reference when no reference image is connected. Both modes take up to four keyframe images (\`@keyframe1\`-\`@keyframe4\`), sent as timed \`keyframes\`: \`keyframe_1_seconds\`-\`keyframe_4_seconds\` place each one, unset keyframes are spaced evenly across the clip, and every keyframe must fall inside the clip at least 1/3 s from the next.

Kie Kling 4.0 Flash, MiniMax H3 Image, KIE Image Upscale and KIE Video Upscale are on no top-10 board either. Kling 4.0 Flash renders 720p clips of 3-20 s: its keyframe endpoint takes at most a first frame (\`@first_frame\`), and its reference videos may total at most 20 s. MiniMax H3 Image edits name connected images \`<Picture 1>\`, \`<Picture 2>\` and so on, and size every image by resolution tier and aspect ratio. Kie Gemini Omni 1.2 Flash serves text, frames, reference images and a video edit from one model with resolution pinned to 1080p by default; an edit sends no duration and follows its source video's length.

WaveSpeed serves images as well as video. Its GPT Image 2.6 Sunburst and Flare edits take a Mask (\`mask_image\`) or a Markup image (\`markup_image\`), never both, and WaveSpeed's GPT Image 2.6 entries offer PNG, JPEG or WebP output only. The WaveSpeed Gemini Omni 1.2 Flash edit ranks second for video editing. Its source video's length sets its duration and price. SkyReels V4 makes no sound in fast mode. MachGen GPT Image 2.6 takes a quality from low to max (default high), which with the size sets the output tokens MachGen bills.

Nunchux (\`NUNCHUX_API_KEY\`) serves Nano Banana 2.1 text-to-image and edits of up to 14 images, Wan 3.0 text, frames and references, Wan 2.7 and HappyHorse 1.0 video edits, Seedance 2.6, 2.5 and 2.0 text, frames and references, and MiniMax H3 text, frames and references. A Nano Banana edit sends its images inline, so it takes images from this book and refuses a URL. Frames and reference media never mix in one request. An edit follows its source video's length unless a duration is set, and is priced on that length. MiniMax H3 takes an aspect ratio for text-to-video only; frames and references keep their source shape.

Alibaba (\`DASHSCOPE_API_KEY\`) serves Wan 3.0, Wan 3.0 Prime and HappyHorse 1.0 Video Edit through DashScope International async video synthesis alongside Qwen Image 2.0 Pro and Qwen Image Edit Plus. OpenAI (\`OPENAI_API_KEY\`) serves GPT Image 2.6 Sunburst and Flare, GPT Image 2.5 Sunburst and Flare and GPT Image 2 directly for text-to-image and multipart edits of up to 16 book images plus an optional Mask or Markup image. Google (\`GOOGLE_API_KEY\` for Nano Banana 3 and 2.1; \`GOOGLE_SERVICE_ACCOUNT_JSON\` for Gemini Omni 1.2 Flash and 1.1 Flash Preview, with \`GOOGLE_CLOUD_PROJECT\` or the service account's \`project_id\`) serves synchronous Vertex AI image and video generation with inline book media. Flow2API (\`FLOW2API_API_KEY\` and \`FLOW2API_BASE_URL\`) serves synchronous Google Flow Nano Banana 3, 2.1, 2 Lite, Pro, Gemini Omni 1.2 Flash and Veo 3.1 Fast, Quality and Lite generations with inline book media, including Gemini Omni 1.2 Flash video edits of one book clip with up to 3 reference images (the edit keeps the clip's length); when both variables are set, Flow2API becomes the default provider for image, video and image-edit generations.

Top-10 coverage policy: every registry endpoint must map exactly to a catalog entry or appear in the known gaps below. Models with no provider endpoint in the registry: ${unmapped.join(", ")}. Catalog gaps do not imply provider API support is missing; adding those endpoints is separate work.

| Known endpoint gap | Reason |
| --- | --- |
${gaps}

- Models: ${models.length}

| Model | Title | Media | Operations | Refs | Modes | Picker |
| --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}
`;
}
