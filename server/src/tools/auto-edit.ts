import { RENDER_NOTEBOOK_DESCRIPTION } from "../render-requests.js";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import {
  AutoEditServiceError,
  readAutoEditGet,
  requestAutoEditAnalysis,
  requestAutoEditRender,
} from "../auto-edit/drafts.js";
import { requestAutoEditLearn } from "../auto-edit/learn-request.js";
import { segmentPlanSchema } from "../auto-edit/plan.js";
import {
  autoEditAnchorsSchema,
  autoEditCuesSchema,
  autoEditSectionsSchema,
} from "../auto-edit/style.js";
import { AutoEditStyleError } from "../auto-edit/styles.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { advertisedAs } from "./tool-json-schema.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";

const AUTO_EDIT_OPS = ["get", "analyze", "render", "learn"] as const;

const schema = {
  book_id: z.string().uuid().describe("Book id"),
  asset_id: z.string().min(1).describe("Source video artifact UUID or notebook address such as @a1; for learn, the reference edit to learn from"),
  notebook_id: z.string().uuid().optional().describe(RENDER_NOTEBOOK_DESCRIPTION),
  op: z.enum(AUTO_EDIT_OPS).optional().describe("get (default) reads the draft, the plan and the presets; analyze finds the hook, moment and subject with AI; render queues a local render; learn measures the reference edit (asset_id) against its raw source (source_id) locally and returns its segments and a preset"),
  force: z.boolean().optional().describe("analyze: re-run analysis even when a cached result already exists"),
  anchors: advertisedAs(autoEditAnchorsSchema, {
    type: "object",
    description: "render: hook, moment, focus, keep and cuts in source seconds; give anchors or plan, not both",
  }).optional(),
  sections: advertisedAs(autoEditSectionsSchema, {
    type: "object",
    description: "render: section switches (coldOpen, replays, pushIn, crash, sounds) and skip, the preset beat ids to leave out, such as replay-2 for the punch-in",
  }).optional(),
  plan: advertisedAs(segmentPlanSchema, {
    type: "object",
    description: "render: explicit segment plan to render instead of building from anchors",
  }).optional(),
  cues: advertisedAs(autoEditCuesSchema, {
    type: "array",
    description: "render: optional built-in sound cues for an explicit plan (up to 16)",
  }).optional(),
  source_hash: z.string().min(1).optional().describe("render: source_hash returned by get"),
  source_id: z.string().min(1).optional().describe("learn: the raw source video the reference edit was cut from (artifact UUID or @address)"),
  style_name: z.string().min(1).max(80).optional().describe("learn: save the learned preset in this book under this name"),
  style_id: z.string().min(1).optional().describe("get/render: the preset to apply, an id from get's styles (crash_replay or a preset learned in this book); get defaults to the video's last preset"),
  request_id: z.string().uuid().optional().describe("render: stable request UUID for idempotent retries"),
};

const inputSchema = z.object(schema);

function jsonResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function errorResult(error: unknown): ToolResult {
  if (error instanceof AutoEditServiceError || error instanceof AutoEditStyleError) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ status: error.code, message: error.message }) }],
    };
  }
  return {
    isError: true,
    content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
  };
}

const EDIT_VIDEO_TOOL = "edit_video";

export function autoEditDef(engine: Engine): ToolDef {
  return {
    name: EDIT_VIDEO_TOOL,
    description: "Edit a video with a preset (Crash replay: cold open, replays, push-in and slow-motion crash; or a preset learned in this book): read the draft and presets, find the hook and best moment with AI analysis (paid), render the edit locally into a new copy for free, or learn a preset from a reference edit and its raw source locally. Copies use the selected notebook, or the active or sole notebook containing the source. When placement is unresolved, the completed render returns the asset with a warning.",
    annotations: { destructiveHint: false, readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    schema,
    handler: async (rawInput) => {
      try {
        const args = inputSchema.parse(rawInput);
        const sourceArtifactId = resolveVideoAssetReference(engine, args.asset_id, args.notebook_id);
        const op = args.op ?? "get";
        if (op === "get") {
          return jsonResult(await readAutoEditGet(engine, sourceArtifactId, args.style_id));
        }
        if (op === "learn") {
          if (!args.source_id) {
            throw new Error("source_id is required for edit_video learn.");
          }
          return jsonResult(await requestAutoEditLearn(engine, {
            bookId: args.book_id,
            referenceArtifactId: sourceArtifactId,
            sourceArtifactId: resolveVideoAssetReference(engine, args.source_id, args.notebook_id),
            styleName: args.style_name,
          }));
        }
        if (op === "analyze") {
          return jsonResult(await requestAutoEditAnalysis(engine, args.book_id, sourceArtifactId, args.force === true));
        }
        if (!args.source_hash) {
          throw new Error("source_hash is required for edit_video render.");
        }
        if (!args.request_id) {
          throw new Error("request_id is required for edit_video render.");
        }
        const queued = await requestAutoEditRender(engine, {
          bookId: args.book_id,
          sourceArtifactId,
          notebookId: args.notebook_id ?? null,
          sourceHash: args.source_hash,
          requestId: args.request_id,
          styleId: args.style_id,
          anchors: args.anchors,
          sections: args.sections,
          plan: args.plan,
          cues: args.cues,
        });
        return jsonResult(queued);
      } catch (error) {
        return errorResult(error);
      }
    },
  };
}
