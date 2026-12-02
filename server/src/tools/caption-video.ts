import { readGraphicsDraft } from "../graphics/drafts.js";
import { GraphicsServiceError } from "../graphics/errors.js";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import { CAPTION_COMPONENTS } from "../captions/analysis.js";
import type { CaptionEdit } from "../captions/edits.js";
import {
  CAPTION_ASPECTS,
  CAPTION_BACKGROUNDS,
  CAPTION_MOTIONS,
  CAPTION_PRESETS,
  MAX_CAPTION_TRANSLATIONS,
  ORIGINAL_CAPTION_LANGUAGE,
} from "../captions/model.js";
import { latestCaptionRender, requestCaptionRender } from "../captions/render.js";
import type { CaptionReadModel, CaptionResolution } from "../captions/service.js";
import { CaptionServiceError, prepareCaptions, readCaptions, updateCaptions } from "../captions/service.js";
import type { RenderOutput } from "../render-requests.js";
import { RENDER_NOTEBOOK_DESCRIPTION, RENDER_OUTPUTS } from "../render-requests.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { advertisedAs } from "./tool-json-schema.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";

const aspect = z.enum(CAPTION_ASPECTS);
const position = z.number().min(0).max(1).nullable();

const styleSchema = z.object({
  preset: z.enum(CAPTION_PRESETS),
  motion: z.enum(CAPTION_MOTIONS),
  fontScale: z.number(),
  textColor: z.string(),
  highlightColor: z.string(),
  outlineColor: z.string(),
  outlineWidth: z.number(),
  shadow: z.boolean(),
  background: z.enum(CAPTION_BACKGROUNDS),
  uppercase: z.boolean(),
  snapToOnsets: z.boolean(),
  energySizing: z.boolean(),
  avoidFaces: z.boolean(),
  avoidText: z.boolean(),
  offsetMs: z.number().int(),
}).partial().strict();

const editSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_word_text"), word_id: z.string(), text: z.string() }),
  z.object({ op: z.literal("set_word_timing"), word_id: z.string(), start: z.number(), end: z.number() }),
  z.object({ op: z.literal("hide_word"), word_id: z.string(), hidden: z.boolean() }),
  z.object({ op: z.literal("insert_word"), after_word_id: z.string(), text: z.string(), start: z.number(), end: z.number() }),
  z.object({ op: z.literal("reset_word"), word_id: z.string() }),
  z.object({ op: z.literal("split_phrase"), word_id: z.string() }),
  z.object({ op: z.literal("merge_phrase"), phrase_id: z.string() }),
  z.object({ op: z.literal("set_phrase_position"), phrase_id: z.string(), aspect: aspect.optional(), y: position }),
  z.object({ op: z.literal("set_position"), aspect: aspect.optional(), y: position }),
  z.object({ op: z.literal("set_style"), style: styleSchema }),
  z.object({ op: z.literal("set_aspect"), aspect }),
  z.object({
    op: z.literal("set_translations"),
    translations: z.array(z.object({
      language: z.string().describe("ISO 639-1 code of the translated line, such as en"),
      color: z.string().optional().describe("#RRGGBB color of the line"),
      scale: z.number().optional().describe("Size relative to karaoke subtitles at the same size setting, 0.4 to 1 (default 0.6)"),
    })).max(MAX_CAPTION_TRANSLATIONS),
  }),
  z.object({
    op: z.literal("set_phrase_translation"),
    phrase_id: z.string(),
    language: z.string(),
    text: z.string().nullable().describe("The line to show under this phrase; an empty string shows none, null goes back to the machine translation"),
  }),
]);

const schema = {
  book_id: z.string().describe("Book id"),
  asset_id: z.string().min(1).describe("Video artifact UUID or notebook address such as @a1"),
  notebook_id: z.string().uuid().optional().describe(RENDER_NOTEBOOK_DESCRIPTION),
  op: z.enum(["get", "prepare", "update", "render"]).optional()
    .describe("get (default) reads the draft and preparation status without starting work; prepare starts missing transcription, vocal timing, face/text placement, translation or translated lines (transcription, placement and translation are paid); update saves edits against expected_revision; render queues the subtitles of exactly that revision as a background job and returns at once, and refuses while translated lines are missing"),
  language: z.string().regex(/^(original|[a-z]{2})$/u).optional()
    .describe("original (default) for the spoken language with real word timings, or an ISO 639-1 code for translated subtitles with estimated timing"),
  detail: z.enum(["summary", "full"]).optional().describe("summary (default) omits the document, regions and loudness envelope"),
  regions: z.boolean().optional().describe("prepare: also detect faces and on-screen text so subtitles avoid them (default true)"),
  force: z.array(z.enum(CAPTION_COMPONENTS)).optional().describe("prepare: re-run these components even when cached results exist; lines translates every translated line again"),
  expected_revision: z.string().optional().describe("update and render: the draft revision from get that these edits apply to or that was reviewed"),
  source_hash: z.string().optional().describe("render: source.media_hash from the get that was reviewed"),
  request_id: z.string().uuid().optional().describe("render: stable request UUID; reuse it when retrying the same render"),
  with_graphics: z.boolean().optional().describe("render: include the saved graphics draft in the same encode, below subtitles"),
  graphics_revision: z.string().optional().describe("render with_graphics: reviewed graphics revision from get"),
  output: z.enum(RENDER_OUTPUTS).optional()
    .describe("render: new (default) writes a subtitled copy into a new video cell beside the source (after its round when the source is a generated take), a version of the earlier copy when one exists; replace burns the subtitles into the source video itself, keeping its earlier version in history"),
  edits: z.array(editSchema).max(500).optional()
    .describe("update: edit operations applied in order (word text/timing, hide/insert/reset words, split/merge phrases, positions 0..1 of the frame height, style, aspect, translated lines under each phrase and their hand-written text)"),
  document: advertisedAs(z.unknown(), {
    type: "object",
    description: "update: a full replacement of the document returned by get with detail full; keep its source, bindings and language",
  }).optional(),
  resolve: z.enum(["reseed", "realign", "keep_timings", "discard"]).optional()
    .describe("update: reseed applies newer analysis keeping corrections; after the video changed, realign maps corrections onto it, keep_timings rebinds unchanged timings, discard drops the draft"),
};

type CaptionVideoArgs = {
  book_id: string;
  asset_id: string;
  notebook_id?: string;
  op?: "get" | "prepare" | "update" | "render";
  source_hash?: string;
  request_id?: string;
  output?: RenderOutput;
  with_graphics?: boolean;
  graphics_revision?: string;
  language?: string;
  detail?: "summary" | "full";
  regions?: boolean;
  force?: Array<typeof CAPTION_COMPONENTS[number]>;
  expected_revision?: string;
  edits?: CaptionEdit[];
  document?: unknown;
  resolve?: CaptionResolution;
};

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function failure(error: unknown): ToolResult {
  if (error instanceof GraphicsServiceError) return { isError: true, content: [{ type: "text", text: JSON.stringify({ status: error.code === "conflict" ? "invalid" : error.code, message: error.message }) }] };
  if (error instanceof CaptionServiceError) {
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ status: error.code, message: error.message, revision: error.revision }) }] };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ status: "error", message }) }] };
}

async function update(engine: Engine, args: CaptionVideoArgs, artifactId: string, language: string) {
  if (!args.expected_revision) throw new CaptionServiceError("invalid", "update needs expected_revision from get.");
  const inputs = [args.edits !== undefined, args.document !== undefined, args.resolve !== undefined].filter(Boolean).length;
  if (inputs !== 1) throw new CaptionServiceError("invalid", "update takes exactly one of edits, document or resolve.");
  const result = await updateCaptions(engine, args.book_id, artifactId, language, {
    expectedRevision: args.expected_revision,
    ...(args.edits ? { edits: args.edits } : {}),
    ...(args.document !== undefined ? { document: args.document } : {}),
    ...(args.resolve ? { resolve: args.resolve } : {}),
  });
  return {
    asset_id: artifactId,
    language,
    status: "saved",
    revision: result.revision,
    saved: result.saved,
    reseed: result.reseed,
    ...(args.detail === "full" ? { document: result.document } : {}),
  };
}

async function render(engine: Engine, args: CaptionVideoArgs, artifactId: string, language: string) {
  if (!args.expected_revision || !args.source_hash || !args.request_id) {
    throw new CaptionServiceError("invalid", "render needs expected_revision, source_hash and request_id from the reviewed get.");
  }
  const status = await requestCaptionRender(engine, args.book_id, artifactId, language, {
    requestId: args.request_id,
    expectedRevision: args.expected_revision,
    sourceHash: args.source_hash,
    notebookId: args.notebook_id ?? null,
    output: args.output ?? "new",
    withGraphics: args.with_graphics,
    graphicsRevision: args.graphics_revision,
  });
  return {
    asset_id: artifactId,
    language,
    job_id: status.job_id,
    status: status.status,
    output_artifact_id: status.output_asset_id,
    render: status,
  };
}

function withRender(engine: Engine, model: CaptionReadModel) {
  return { ...model, graphics_revision: readGraphicsDraft(engine, model.asset_id)?.revision ?? null, render: latestCaptionRender(engine, model.asset_id, model.language) };
}

export function captionVideoDef(engine: Engine): ToolDef {
  return {
    name: "caption_video",
    description:
      "Subtitles for a video in the TikTok style: read the editable draft and its preparation status, prepare word-timed transcription with vocal timing and face/text placement, save word, timing, phrase, position and style edits against the draft revision, or render the reviewed revision in the background into a new subtitled copy or into the source video in place. Up to two translated lines can sit under each phrase without highlighting (set_translations, e.g. Thai karaoke with English below); prepare translates them, translations in get lists missing lines, and set_phrase_translation writes one by hand. Copies use the selected notebook, or the active or sole notebook containing the source. When placement is unresolved, the completed render returns the asset with a warning.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    schema,
    handler: async (input) => {
      const args = input as unknown as CaptionVideoArgs;
      try {
        const artifactId = resolveVideoAssetReference(engine, args.asset_id, args.notebook_id);
        const language = args.language ?? ORIGINAL_CAPTION_LANGUAGE;
        const detail = args.detail ?? "summary";
        const op = args.op ?? "get";
        if (op === "get") return json(withRender(engine, await readCaptions(engine, artifactId, language, detail)));
        if (op === "prepare") {
          return json(withRender(engine, await prepareCaptions(engine, args.book_id, artifactId, language, { regions: args.regions ?? true, force: args.force ?? [], detail })));
        }
        if (op === "render") return json(await render(engine, args, artifactId, language));
        return json(await update(engine, args, artifactId, language));
      } catch (error) {
        return failure(error);
      }
    },
  };
}
