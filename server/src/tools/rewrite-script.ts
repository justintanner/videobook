import { analysisRoute } from "../chat-models.js";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import { queue } from "../queue.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { requireArtifactKind } from "./_shared.js";

type RewriteVariant = "full" | "tldr";
type RewritePlatform = "ig" | "tiktok" | "youtube";

const CUSTOM_PROMPT_MAX = 500;

type OriginalMeta = {
  origin?: string;
  sourceAssetId?: string;
};

type RewriteArgs = {
  asset_id: string;
  content?: string;
  variant?: RewriteVariant;
  platform?: RewritePlatform;
  custom_prompt?: string;
  book_id: string;
};

type VariantRewrite = {
  assetId: string;
  variant: RewriteVariant;
  platform?: RewritePlatform;
  customPrompt?: string;
  bookId: string;
};

function error(text: string): ToolResult {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

type RewriteMode =
  | { kind: "content"; content: string }
  | { kind: "variant"; variant: RewriteVariant }
  | { kind: "invalid"; message: string };

function rewriteMode(args: RewriteArgs): RewriteMode {
  if ((args.content === undefined) === (args.variant === undefined)) {
    return { kind: "invalid", message: "rewrite_script takes exactly one of content (your own markdown) or variant (a model rewrite)" };
  }
  if (args.variant !== undefined) return { kind: "variant", variant: args.variant };
  if (args.platform !== undefined || args.custom_prompt !== undefined) {
    return { kind: "invalid", message: "platform and custom_prompt apply only to a variant rewrite" };
  }
  return { kind: "content", content: args.content ?? "" };
}

async function writeContent(engine: Engine, assetId: string, content: string): Promise<ToolResult> {
  const written = await engine.files.write(assetId, "original.md", content);
  if (!written.ok) return error(written.error.message);
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ script_asset_id: assetId, status: "written" }),
    }],
  };
}

async function enqueueVariant(engine: Engine, request: VariantRewrite): Promise<ToolResult> {
  const { assetId, variant, platform, customPrompt, bookId } = request;
  const originalResult = await engine.metadata.artifacts.read<OriginalMeta>(assetId, "original");
  if (!originalResult.ok) {
    return error(`Script ${assetId} has no native original metadata — cannot determine origin`);
  }
  const { origin, sourceAssetId } = originalResult.value;
  if (origin !== "describe_image" || !sourceAssetId) {
    return error(
      `rewrite_script variant currently supports scripts created by describe_image. Got origin=${origin ?? "unknown"}`,
    );
  }

  if (!process.env[analysisRoute().credential]) {
    return error(`${analysisRoute().credential} is not set`);
  }

  const scriptManifest = await engine.files.manifest(assetId);
  if (!scriptManifest.ok) {
    return error(scriptManifest.error.message);
  }

  const jobId = `rewrite-script-${variant}-${assetId}-${Date.now()}`;
  await queue.enqueue(jobId, {
    type: "rewrite_script",
    assetId,
    sourceAssetId,
    bookId,
    tldr: variant === "tldr",
    platform: platform ?? null,
    customPrompt: customPrompt ?? null,
  } as unknown as Record<string, unknown>);

  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({
        source_asset_id: sourceAssetId,
        script_asset_id: assetId,
        job_id: jobId,
        status: "enqueued",
        variant,
        ...(platform ? { platform } : {}),
        ...(customPrompt ? { custom_prompt: customPrompt } : {}),
      }),
    }],
  };
}

export function rewriteScriptDef(engine: Engine): ToolDef {
  return {
    name: "rewrite_script",
    description:
      "Rewrite a script asset's markdown in place. Pass content to replace original.md with your own markdown (immediate, no model call), or variant for a model rewrite that does not re-read the source image: full (reproduction prompt and breakdown) or tldr (one or two sentences), with an optional platform preset and custom_prompt instruction; a variant rewrite is asynchronous. Earlier versions stay in history.",
    schema: {
      asset_id: z.string().describe("Script artifact id"),
      content: z.string().optional()
        .describe("New markdown for the script; replaces original.md immediately. Give content or variant, not both"),
      variant: z.enum(["full", "tldr"]).optional()
        .describe("Model rewrite style. Give content or variant, not both"),
      platform: z.enum(["ig", "tiktok", "youtube"]).optional()
        .describe("Variant only: platform preset that tunes authentic-capture cues for the target feed"),
      custom_prompt: z.string().max(CUSTOM_PROMPT_MAX).optional()
        .describe("Variant only: transformation instruction, e.g. 'replace the pig with a man in a blue suit'"),
      book_id: z.string().describe("Book id"),
    },
    handler: async (input) => {
      const args = input as RewriteArgs;
      const mode = rewriteMode(args);
      if (mode.kind === "invalid") return error(mode.message);

      const assetId = args.asset_id.replace(/^@/u, "");
      const kindGate = await requireArtifactKind(engine, assetId, ["script"], "rewrite_script");
      if (kindGate) return kindGate;

      if (mode.kind === "content") return writeContent(engine, assetId, mode.content);
      return enqueueVariant(engine, {
        assetId,
        variant: mode.variant,
        platform: args.platform,
        customPrompt: args.custom_prompt,
        bookId: args.book_id,
      });
    },
  };
}
