import { z } from "zod";
import { getOAuthFlowStatus, startOAuthFlow } from "../x/oauth-flow.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

function textResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function toolError(error: unknown): ToolResult {
  return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
}

export function connectServiceDef(): ToolDef {
  return {
    name: "connect_service",
    description: "Start connecting an X account and return the authorize_url to open; poll service_status until connected. Credentials stay in application state, outside books.",
    scope: "global",
    schema: {
      service: z.enum(["x"]),
      app_origin: z.string().optional().describe("Origin of the Videobook page starting the connection. Omit for a local callback."),
    },
    handler: async (args) => {
      const origin = typeof args.app_origin === "string" ? args.app_origin : undefined;
      try { return textResult(await startOAuthFlow(origin)); }
      catch (error) { return toolError(error); }
    },
  };
}

export function serviceStatusDef(): ToolDef {
  return {
    name: "service_status",
    description: "Read X account status without exposing credentials, including the account, its subscription tier and post_max_characters.",
    scope: "global",
    schema: {
      service: z.enum(["x"]),
      refresh_account: z.boolean().optional().describe("Re-read the username and subscription tier instead of the cached copy"),
    },
    handler: async (args) => {
      try { return textResult(await getOAuthFlowStatus(undefined, { refreshAccount: args.refresh_account === true })); }
      catch (error) { return toolError(error); }
    },
  };
}
