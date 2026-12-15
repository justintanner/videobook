import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestClient } from "../test-client.js";

type TextContent = Array<{ type: string; text: string }>;
type Entity = { id: string; type: string; name: string; prompt?: string; description?: string; data: Record<string, unknown> };

describe("reusable entity tools", () => {
  let client: Client;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-entity-tools-"));
    client = await createTestClient(root);
    await client.callTool({ name: "create_project", arguments: { book_id: "entities" } });
  });

  afterEach(async () => {
    await client?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name, arguments: { book_id: "entities", ...args } });
    const text = (result.content as TextContent)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as T;
  }

  it("creates, lists, reads, updates and deletes every kind through one set of tools", async () => {
    const created = await Promise.all((["prompt", "scene", "character"] as const).map((kind) =>
      call<Entity>("create_entity", { kind, name: `${kind} one`, prompt: `${kind} prompt` })));
    expect(created.map((entity) => entity.type)).toEqual(["prompt", "scene", "character"]);

    expect((await call<Entity[]>("list_entities", {})).map((entity) => entity.name).sort())
      .toEqual(["character one", "prompt one", "scene one"]);
    expect((await call<Entity[]>("list_entities", { kind: "scene" })).map((entity) => entity.id))
      .toEqual([created[1]!.id]);

    for (const entity of created) {
      const read = await call<Entity>("get_entity", { entity_id: entity.id });
      expect(read).toMatchObject({ id: entity.id, type: entity.type, prompt: `${entity.type} prompt` });
      await call("update_entity", { entity: { ...read, prompt: `${entity.type} revised`, description: "kept" } });
      expect(await call<Entity>("get_entity", { entity_id: entity.id }))
        .toMatchObject({ id: entity.id, type: entity.type, prompt: `${entity.type} revised`, description: "kept" });
    }

    await call("delete_entity", { entity_id: created[0]!.id });
    expect((await call<Entity[]>("list_entities", {})).map((entity) => entity.type).sort())
      .toEqual(["character", "scene"]);
    await expect(call("get_entity", { entity_id: created[0]!.id })).rejects.toThrow();
  });

  async function upload(filename: string, bytes: Buffer): Promise<string> {
    return (await call<{ assetId: string }>("upload_file", { filename, data: bytes.toString("base64") })).assetId;
  }

  it("keeps a character's reference images in the given order and edits them through update_entity", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
    const front = await upload("front.png", png);
    const side = await upload("side.png", png);
    const notebook = await call<{ id: string }>("create_notebook", { name: "Characters" });
    await call("create_notebook_cell", {
      notebook_id: notebook.id,
      cell: { type: "image", slot: { row: 0, column: 0 }, output_artifact_id: side },
    });

    const character = await call<Entity>("create_entity", {
      kind: "character", name: "Luna", prompt: "calm lunar gardener", image_asset_ids: ["@a1", front],
    });
    expect(character).toMatchObject({ type: "character", name: "Luna", data: { images: [side, front] } });

    await call("update_entity", { entity: { ...character, data: { images: [front, side], age: 32 } } });
    expect((await call<Entity>("get_entity", { entity_id: character.id })).data).toEqual({ images: [front, side], age: 32 });
  });

  it("refuses reference images for other kinds, and duplicates, missing assets or non-images for a character", async () => {
    const front = await upload("front.png", await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } },
    }).png().toBuffer());
    const notes = await upload("notes.md", Buffer.from("# Notes"));

    await expect(call("create_entity", { kind: "prompt", name: "Lens", image_asset_ids: [front] }))
      .rejects.toThrow("image_asset_ids is only valid for kind character");
    await expect(call("create_entity", { kind: "character", name: "Twice", image_asset_ids: [front, `@${front}`] }))
      .rejects.toThrow("listed more than once");
    await expect(call("create_entity", { kind: "character", name: "Notes", image_asset_ids: [notes] }))
      .rejects.toThrow("is a script asset, not an image");
    await expect(call("create_entity", { kind: "character", name: "Missing", image_asset_ids: ["@h8"] }))
      .rejects.toThrow("was not found");
    expect(await call<Entity[]>("list_entities", {})).toEqual([]);
    expect(await call<Entity>("create_entity", { kind: "prompt", name: "Lens", data: { lens: "35mm" }, image_asset_ids: [] }))
      .toMatchObject({ type: "prompt", data: { lens: "35mm" } });
  });

  it("rejects unknown kinds", async () => {
    await expect(call("create_entity", { kind: "location", name: "Nowhere" })).rejects.toThrow(/Input validation error/u);
  });
});
