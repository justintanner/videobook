import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestClient } from "../test-client.js";

type TextContent = Array<{ type: string; text: string }>;
type Revision = { hash: string };

describe("rewrite_script", () => {
  let client: Client;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-rewrite-script-"));
    client = await createTestClient(root);
    await client.callTool({ name: "create_project", arguments: { book_id: "scripts" } });
  });

  afterEach(async () => {
    await client?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function attempt(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const result = await client.callTool({ name, arguments: { book_id: "scripts", ...args } });
    return { isError: result.isError === true, text: (result.content as TextContent)[0]!.text };
  }

  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await attempt(name, args);
    if (result.isError) throw new Error(result.text);
    return JSON.parse(result.text) as T;
  }

  async function uploadScript(content: string): Promise<string> {
    const uploaded = await call<{ assetId: string }>("upload_file", {
      filename: "draft.md", data: Buffer.from(content).toString("base64"),
    });
    return uploaded.assetId;
  }

  async function readOriginal(assetId: string): Promise<string> {
    const [latest] = await call<Revision[]>("asset_history", { asset_id: assetId });
    const read = await attempt("read_file_at_commit", { asset_id: assetId, filename: "original.md", commit_hash: latest!.hash });
    if (read.isError) throw new Error(read.text);
    return read.text;
  }

  it("replaces the markdown with given content at once and keeps the earlier version in history", async () => {
    const assetId = await uploadScript("# First draft");
    const before = await call<Revision[]>("asset_history", { asset_id: assetId });

    expect(await call("rewrite_script", { asset_id: `@${assetId}`, content: "# Second draft\n\nTighter." }))
      .toEqual({ script_asset_id: assetId, status: "written" });

    expect(await readOriginal(assetId)).toBe("# Second draft\n\nTighter.");
    const after = await call<Revision[]>("asset_history", { asset_id: assetId });
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.map((revision) => revision.hash)).toEqual(expect.arrayContaining(before.map((revision) => revision.hash)));
  });

  it("takes exactly one of content or variant and keeps variant options off a content write", async () => {
    const assetId = await uploadScript("# Untouched");
    for (const args of [
      {},
      { content: "# Both", variant: "tldr" },
    ]) {
      expect(await attempt("rewrite_script", { asset_id: assetId, ...args }))
        .toEqual({ isError: true, text: "rewrite_script takes exactly one of content (your own markdown) or variant (a model rewrite)" });
    }
    for (const args of [{ platform: "tiktok" }, { custom_prompt: "make it shorter" }]) {
      expect(await attempt("rewrite_script", { asset_id: assetId, content: "# Options", ...args }))
        .toEqual({ isError: true, text: "platform and custom_prompt apply only to a variant rewrite" });
    }
    expect(await readOriginal(assetId)).toBe("# Untouched");
  });

  it("refuses non-script assets and model rewrites of scripts that describe_image did not create", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
    const image = await call<{ assetId: string }>("upload_file", { filename: "still.png", data: png.toString("base64") });
    const written = await attempt("rewrite_script", { asset_id: image.assetId, content: "# Not a script" });
    expect(written.isError).toBe(true);
    expect(written.text).toContain("rewrite_script requires script media");

    const assetId = await uploadScript("# Uploaded");
    const rewritten = await attempt("rewrite_script", { asset_id: assetId, variant: "full" });
    expect(rewritten.isError).toBe(true);
    expect(rewritten.text).toContain("rewrite_script variant currently supports scripts created by describe_image");
    expect(await readOriginal(assetId)).toBe("# Uploaded");
  });
});
