import {
  createMcpHandler,
  McpServer,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import type { Engine } from "videobook-engine";
import type { BookManager } from "./book-manager.js";
import { registerAllTools } from "./tools/index.js";
import { bookManager, scopedEngine as defaultFs } from "./engine.js";
import { allowsHttpRequest } from "./http-access.js";
import { MCP_PROTOCOL_VERSION, SERVER_VERSION, requestAudience, type ToolAudience } from "./mcp-server-info.js";

export { MCP_PROTOCOL_VERSION, SERVER_VERSION, serverInstructions } from "./mcp-server-info.js";

interface CreateServerOptions {
  instructions?: string;
  audience?: ToolAudience;
}

export function createServer(
  engine: Engine = defaultFs,
  books: BookManager = bookManager,
  options: CreateServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: "videobook",
    version: SERVER_VERSION,
  }, {
    supportedProtocolVersions: [MCP_PROTOCOL_VERSION],
    ...(options.instructions ? { instructions: options.instructions } : {}),
  });

  registerAllTools(server, engine, books, options.audience);

  return server;
}

export function createHttpHandler(
  engine: Engine | (() => Engine) = defaultFs,
  books: BookManager = bookManager,
): McpHttpHandler {
  const resolveEngine = typeof engine === "function" ? engine : () => engine;
  const handler = createMcpHandler((context) => createServer(resolveEngine(), books, {
    audience: requestAudience(context.requestInfo),
  }), {
    legacy: "reject",
  });
  return {
    ...handler,
    async fetch(request, options) {
      const urlHost = new URL(request.url).host;
      if (!allowsHttpRequest(urlHost, null, null) || !allowsHttpRequest(
        request.headers.get("host") ?? urlHost,
        request.headers.get("origin"),
        request.headers.get("sec-fetch-site"),
      )) {
        return Response.json({ error: "HTTP request origin or host is not allowed" }, { status: 403 });
      }
      return handler.fetch(request, options);
    },
  };
}
