import type { Engine, NotebookDocument } from "videobook-engine";
import { resolveNotebookCellArtifactId } from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import { z } from "zod";
import { autoEditStyleSummaries } from "./auto-edit/styles.js";
import { MAX_GRAPHICS_TEXT_LENGTH } from "./graphics/model.js";
import { GRAPHICS_BLOCK_SLOTS } from "./graphics/starters.js";
import { resolveNotebookArtifactReference } from "./notebook-reference-resolver.js";
import type { ToolDef } from "./tools/tool-def.js";

/**
 * Actions the chat router and the voice copilot can pick that change what is
 * on screen, not the book. They are deliberately not MCP tools: a server
 * handler cannot open a viewer, so the routed plan goes back to the app, which
 * opens the view itself.
 */
type ChatViewAction = Pick<ToolDef, "name" | "description" | "schema">;

type ChatViewResolution =
  | { ok: true; params: Record<string, unknown> }
  | { ok: false; message: string };

const SHOW_MEDIA_FULLSCREEN = "show_media_fullscreen";
const SHOW_SUBTITLES = "show_subtitles";
const SHOW_GRAPHICS = "show_graphics";
const SHOW_VIDEO_CLEANUP = "show_video_cleanup";
const SHOW_EDIT = "show_edit";
const VIDEO_MEDIA_KINDS: readonly string[] = ["video", "final"];

const VIEW_MEDIA: Readonly<Record<string, { kinds: readonly string[]; message: string }>> = {
  [SHOW_MEDIA_FULLSCREEN]: { kinds: ["image", "video", "final"], message: "fullscreen shows images and video" },
  [SHOW_SUBTITLES]: { kinds: VIDEO_MEDIA_KINDS, message: "subtitles need a video" },
  [SHOW_GRAPHICS]: { kinds: VIDEO_MEDIA_KINDS, message: "graphics go on a video" },
  [SHOW_VIDEO_CLEANUP]: { kinds: VIDEO_MEDIA_KINDS, message: "removing graphics needs a video" },
  [SHOW_EDIT]: { kinds: VIDEO_MEDIA_KINDS, message: "edit needs a video" },
};

function graphicsText(description: string) {
  return z.string().max(MAX_GRAPHICS_TEXT_LENGTH).optional().describe(description);
}

const CHAT_VIEW_ACTIONS: readonly ChatViewAction[] = [
  {
    name: SHOW_EDIT,
    description: "Open the Edit sheet for one notebook video with a preset: Crash replay adds a cold open, instant replays, a push-in and a slow-motion crash or glitch beat on the best moment, and presets learned in this book repeat a reference edit. Every section can be resized there. Changes nothing until the user renders",
    schema: {
      asset_id: z.string().min(1).describe("Artifact ID or grid address of the cell's video"),
      preset: z.string().min(1).max(80).optional().describe("Edit preset name, such as Crash replay or a preset learned in this book; omit for the video's last preset"),
    },
  },
  {
    name: SHOW_VIDEO_CLEANUP,
    description: "Open the local video OSG/title remover to detect burned-in text, review editable timed regions, and erase titles, subtitles, logos or other graphics into a cleaned copy",
    schema: { asset_id: z.string().min(1).describe("Artifact ID or grid address of the video") },
  },
  {
    name: SHOW_MEDIA_FULLSCREEN,
    description: "Show, open, view or enlarge one notebook cell's image or video in the fullscreen viewer. Changes nothing in the book",
    schema: {
      asset_id: z.string().min(1).describe("Artifact ID or grid address of the cell's image or video"),
    },
  },
  {
    name: SHOW_SUBTITLES,
    description: "Open the subtitle editor for one notebook video to add, review, correct, style, position or render TikTok-style subtitles and captions (karaoke word highlighting). Changes nothing until the user renders",
    schema: {
      asset_id: z.string().min(1).describe("Artifact ID or grid address of the cell's video"),
    },
  },
  {
    name: SHOW_GRAPHICS,
    description: "Open the on-screen graphics editor for one notebook video to add or change a headline or title, a second line, a source credit, a logo image, a QR code or a shade drawn over the picture, with a live preview. Fills in any headline, second line or credit text given; changes nothing in the video until the user renders",
    schema: {
      asset_id: z.string().min(1).describe("Artifact ID or grid address of the cell's video"),
      headline: graphicsText("Headline or title text, exactly as the user gave it"),
      secondary: graphicsText("Second line under the headline, such as a translation, exactly as the user gave it"),
      credit: graphicsText("Source credit such as TikTok/@handle, exactly as the user gave it"),
    },
  },
];

function resolveCellMedia(
  engine: Engine,
  notebook: NotebookDocument | null,
  reference: string,
  kinds: readonly string[],
  kindMessage: string,
): ChatViewResolution {
  if (!notebook) return { ok: false, message: "Open a notebook first" };
  const resolved = resolveNotebookArtifactReference({ engine, documents: [notebook], reference });
  if ("code" in resolved) return { ok: false, message: resolved.message };
  const cell = notebook.cells.find((candidate) => resolved.cellId
    ? candidate.id === resolved.cellId
    : resolveNotebookCellArtifactId(notebook, candidate) === resolved.artifactId);
  if (!cell) return { ok: false, message: `No cell in this notebook holds ${resolved.mention}` };
  const artifact = engine.artifacts.get(resolved.artifactId);
  if (!artifact.ok) return { ok: false, message: artifact.error.message };
  if (!kinds.includes(artifact.value.kind)) {
    return { ok: false, message: `${notebookGridTag(cell.slot)} holds ${artifact.value.kind}; ${kindMessage}` };
  }
  return { ok: true, params: { asset_id: resolved.artifactId, cell_id: cell.id } };
}

/** Validate a routed view action and pin it to the cell the app should open. */
function resolveChatViewAction(
  engine: Engine,
  notebook: NotebookDocument | null,
  tool: string,
  params: Record<string, unknown>,
): ChatViewResolution {
  const action = CHAT_VIEW_ACTIONS.find((candidate) => candidate.name === tool);
  if (!action) return { ok: false, message: `Unknown view action: ${tool}` };
  const parsed = z.object(action.schema).safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: `Invalid parameters for ${tool}: ${z.prettifyError(parsed.error)}` };
  }
  const media = VIEW_MEDIA[tool]!;
  const resolved = resolveCellMedia(engine, notebook, String(parsed.data.asset_id), media.kinds, media.message);
  if (!resolved.ok) return resolved;
  if (tool === SHOW_GRAPHICS) return { ok: true, params: { ...resolved.params, ...graphicsTextParams(parsed.data) } };
  if (tool === SHOW_EDIT) return withEditPreset(engine, resolved.params, parsed.data.preset);
  return resolved;
}

function withEditPreset(engine: Engine, params: Record<string, unknown>, preset: unknown): ChatViewResolution {
  if (typeof preset !== "string" || !preset.trim()) return { ok: true, params };
  const wanted = preset.trim().toLocaleLowerCase();
  const presets = autoEditStyleSummaries(engine);
  const match = presets.find((style) => style.id === preset.trim() || style.name.toLocaleLowerCase() === wanted);
  if (!match) {
    return { ok: false, message: `No edit preset named ${preset.trim()}. Presets: ${presets.map((style) => style.name).join(", ")}` };
  }
  return { ok: true, params: { ...params, style_id: match.id } };
}

function graphicsTextParams(data: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(GRAPHICS_BLOCK_SLOTS.flatMap((field) => {
    const value = data[field];
    return typeof value === "string" && value.trim() ? [[field, value.trim()]] : [];
  }));
}

export { CHAT_VIEW_ACTIONS, resolveChatViewAction };
