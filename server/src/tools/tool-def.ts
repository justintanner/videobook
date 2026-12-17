import type { infer as zInfer, ZodObject, ZodRawShape } from "zod";
import type { ToolAudience } from "../mcp-server-info.js";

type ToolImage = {
  data: string;
  mimeType: string;
};

type ToolResult = {
  isError?: true;
  content: Array<{ type: "text"; text: string }>;
  images?: ToolImage[];
};

type ToolCallContext = {
  audience: ToolAudience;
};

type ToolHandler = (args: Record<string, unknown>, context?: ToolCallContext) => Promise<ToolResult>;

type ToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

type ToolDef = {
  name: string;
  description: string;
  schema: ZodRawShape;
  handler: ToolHandler;
  annotations?: ToolAnnotations;
  scope?: "global" | "book";
  audience?: "app";
  recordsOwnActivity?: boolean;
};

type SchemaArgs<TSchema extends ZodRawShape> = zInfer<ZodObject<TSchema>>;

type McpToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type McpToolResult = {
  isError?: true;
  content: McpToolContent[];
};

function isVisibleTo(def: ToolDef, audience: ToolAudience): boolean {
  return def.audience !== "app" || audience === "app";
}

function toMcpToolResult(result: ToolResult): McpToolResult {
  const { images, ...rest } = result;
  if (!images || images.length === 0) return rest;
  return {
    ...rest,
    content: [...rest.content, ...images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType }))],
  };
}

export { isVisibleTo, toMcpToolResult };
export type { ToolDef, ToolImage, ToolResult, SchemaArgs };
