import type { infer as zInfer, ZodObject, ZodRawShape } from "zod";
import type { ToolAudience } from "../mcp-server-info.js";

type ToolResult = {
  isError?: true;
  content: Array<{ type: "text"; text: string }>;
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

function isVisibleTo(def: ToolDef, audience: ToolAudience): boolean {
  return def.audience !== "app" || audience === "app";
}

export { isVisibleTo };
export type { ToolDef, ToolResult, SchemaArgs };
