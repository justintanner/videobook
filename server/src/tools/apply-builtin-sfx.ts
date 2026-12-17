import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import { probeVideo } from "../ffmpeg.js";
import { queue } from "../queue.js";
import { BUILTIN_SOUND_IDS } from "../sound-effects/catalog.js";
import type { BuiltinSfxCue } from "../sound-effects/mix.js";
import { findApplySfxSourceFile } from "./apply-sfx.js";
import { copyForEdit, discardEditCopy, editCopyFields, type EditCopy, type EditOutput } from "./edit-copy.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

const JOB_TIMEOUT_MS = 1_800_000;
const LATE_CUE_SECONDS = 0.05;

const cueSchema = z.object({
  sound: z.enum(BUILTIN_SOUND_IDS).describe("Built-in sound"),
  timestamp: z.number().min(0).describe("Seconds into the video where the sound starts"),
  volume: z.number().min(0).max(100).default(70).describe("Sound volume percent"),
});

const cuesSchema = z.array(cueSchema).min(1).max(16);

type SfxArgs = {
  asset_id: string;
  book_id: string;
  sfx: unknown;
  output?: EditOutput;
  name?: string;
};

type SfxSource = {
  assetId: string;
  assetDir: string;
  videoPath: string;
};

type SfxPlan = {
  cues: BuiltinSfxCue[];
  dropped: number;
};

type PreparedSfx = {
  source: SfxSource;
  plan: SfxPlan;
};

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sfxSource(engine: Engine, assetId: string): Promise<SfxSource> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = findApplySfxSourceFile(manifest.value.files);
  if (!file) throw new Error(`No video file found in asset ${assetId}`);
  return { assetId, assetDir: manifest.value.path, videoPath: join(manifest.value.path, file.name) };
}

async function sfxPlan(source: SfxSource, requested: unknown): Promise<SfxPlan> {
  const parsed = cuesSchema.safeParse(requested);
  if (!parsed.success) throw new Error(parsed.error.message);
  const probe = await probeVideo(source.videoPath);
  const duration = probe.videoDuration > 0 ? probe.videoDuration : probe.duration;
  const kept = parsed.data.filter((cue) => cue.timestamp < duration - LATE_CUE_SECONDS);
  if (kept.length === 0) {
    throw new Error(`All sound cues start within ${LATE_CUE_SECONDS} seconds of the end or beyond the ${duration.toFixed(2)} second video.`);
  }
  return {
    cues: kept.map((cue) => ({ sound: cue.sound, startSeconds: cue.timestamp, gain: cue.volume / 100 })),
    dropped: parsed.data.length - kept.length,
  };
}

async function mixInto(engine: Engine, args: SfxArgs, target: SfxSource, plan: SfxPlan, copy: EditCopy | null): Promise<ToolResult> {
  const cleared = await engine.jobs.failures.clear(target.assetId);
  if (!cleared.ok) throw new Error(cleared.error.message);
  const jobId = `apply-builtin-sfx-${target.assetId}-${Date.now()}`;
  await queue.enqueueAndWait(jobId, {
    type: "apply_builtin_sfx",
    videoPath: target.videoPath,
    assetId: target.assetId,
    assetDir: target.assetDir,
    bookId: args.book_id,
    cues: plan.cues,
  }, JOB_TIMEOUT_MS);
  return {
    content: [{
      type: "text",
      text: JSON.stringify({ asset_id: target.assetId, ...editCopyFields(copy), job_id: jobId, status: "completed", applied: plan.cues.length, dropped: plan.dropped }),
    }],
  };
}

async function mixIntoCopy(engine: Engine, args: SfxArgs, source: SfxSource, plan: SfxPlan): Promise<ToolResult> {
  const copy = await copyForEdit(engine, { assetId: source.assetId, bookId: args.book_id, name: args.name, suffix: "with sounds" });
  try {
    return await mixInto(engine, args, await sfxSource(engine, copy.assetId), plan, copy);
  } catch (error) {
    await discardEditCopy(engine, copy);
    throw error;
  }
}

async function prepareSfx(engine: Engine, args: SfxArgs): Promise<PreparedSfx> {
  const source = await sfxSource(engine, String(args.asset_id).replace(/^@/u, ""));
  return { source, plan: await sfxPlan(source, args.sfx) };
}

async function applyBuiltinSfx(engine: Engine, args: SfxArgs): Promise<ToolResult> {
  const prepared = await prepareSfx(engine, args).catch((error: unknown) => messageOf(error));
  if (typeof prepared === "string") return errorResult(prepared);
  try {
    if (args.output === "new") return await mixIntoCopy(engine, args, prepared.source, prepared.plan);
    return await mixInto(engine, args, prepared.source, prepared.plan, null);
  } catch (error) {
    return errorResult(`Apply built-in SFX failed: ${messageOf(error)}`);
  }
}

export function applyBuiltinSfxDef(engine: Engine): ToolDef {
  return {
    name: "apply_builtin_sfx",
    description: `Mix local, free sound effects into a video, in place or on a copy with output new: ${BUILTIN_SOUND_IDS.join(", ")}. For other sounds, use apply_sfx to generate them.`,
    schema: {
      asset_id: z.string().describe("Video asset ID"),
      book_id: z.string().describe("Book id"),
      sfx: cuesSchema.describe("Sound placements"),
      output: z.enum(["in_place", "new"]).optional().describe("in_place rewrites the video (default); new keeps it and mixes into a copy placed beside it"),
      name: z.string().min(1).optional().describe("Label for the copy when output is new"),
    },
    handler: (args) => applyBuiltinSfx(engine, args as SfxArgs),
  };
}
