import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolAudience } from "../mcp-server-info.js";
import type { WorkspaceActionCatalog } from "../workspace-action-contract.js";
import { createTestClient } from "../test-client.js";
import { scopedEngine } from "../engine.js";
import { getAllToolDefs } from "./index.js";

const APP_TOOLS = ["book_archive", "chat", "record_prompt", "remember_generation_provider", "set_analysis_model", "slash_commands"];

type TextContent = Array<{ type: string; text?: string }>;

interface CallOutcome {
  ok: boolean;
  text: string;
}

async function callOutcome(client: Client, name: string, args: Record<string, unknown>): Promise<CallOutcome> {
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as TextContent).map((item) => item.text ?? "").join("\n");
    return { ok: !result.isError, text };
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }
}

async function workspaceCatalog(client: Client, args: Record<string, unknown> = {}): Promise<WorkspaceActionCatalog> {
  const outcome = await callOutcome(client, "list_workspace_actions", { detail: "full", ...args });
  expect(outcome.ok).toBe(true);
  return JSON.parse(outcome.text) as WorkspaceActionCatalog;
}

function catalogToolNames(catalog: WorkspaceActionCatalog): string[] {
  const actionTools = catalog.actions.flatMap((action) => action.handler.kind === "tool" ? [action.handler.tool] : []);
  return [...new Set([...actionTools, ...catalog.tools.map((entry) => entry.tool)])].sort();
}

describe("app-only tool audience", () => {
  let tempDir: string;
  let client: Client | undefined;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-app-audience-"));
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  async function connect(audience: ToolAudience): Promise<Client> {
    client = await createTestClient(join(tempDir, "projects"), { audience });
    return client;
  }

  it("marks exactly the app-only tools", () => {
    const appTools = getAllToolDefs(scopedEngine)
      .filter((def) => def.audience === "app")
      .map((def) => def.name)
      .sort();
    expect(appTools).toEqual(APP_TOOLS);
  });

  it("hides app-only tools from requests without the app client header", async () => {
    const agent = await connect("agent");
    const names = (await agent.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("list_books");
    expect(names.filter((name) => APP_TOOLS.includes(name))).toEqual([]);

    const slash = await callOutcome(agent, "slash_commands", {});
    expect(slash.ok).toBe(false);
    expect(slash.text).toMatch(/not found/i);
    const archive = await callOutcome(agent, "book_archive", { op: "release" });
    expect(archive.ok).toBe(false);
    expect(archive.text).toMatch(/not found/i);
    expect((await callOutcome(agent, "list_books", {})).ok).toBe(true);
  });

  it("lists and runs app-only tools for the web app", async () => {
    const app = await connect("app");
    const names = (await app.listTools()).tools.map((tool) => tool.name);
    expect(names.filter((name) => APP_TOOLS.includes(name)).sort()).toEqual(APP_TOOLS);

    const slash = await callOutcome(app, "slash_commands", {});
    expect(slash.ok).toBe(true);
    expect(JSON.parse(slash.text)).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: expect.any(String) }),
    ]));
  });

  it("keeps app-only tools out of the workspace action catalog an agent reads", async () => {
    const agent = await connect("agent");
    const listed = (await agent.listTools()).tools.map((tool) => tool.name).sort();
    const catalog = await workspaceCatalog(agent);
    expect(catalog.tools.map((entry) => entry.tool).sort()).toEqual(listed);
    expect(catalogToolNames(catalog).filter((name) => APP_TOOLS.includes(name))).toEqual([]);
    expect(catalog.actions.map((action) => action.id)).toContain("tool.list_books");

    const requested = await workspaceCatalog(agent, { ids: APP_TOOLS.map((name) => `tool.${name}`) });
    expect(requested.actions).toEqual([]);
  });

  it("lists app-only tools in the workspace action catalog for the web app", async () => {
    const app = await connect("app");
    const catalog = await workspaceCatalog(app);
    expect(catalog.tools.map((entry) => entry.tool)).toEqual(expect.arrayContaining(APP_TOOLS));
    expect(catalog.actions.map((action) => action.id)).toContain("tool.chat");
  });
});
