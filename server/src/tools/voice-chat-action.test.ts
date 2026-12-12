import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { BookManager } from "../book-manager.js";
import { withBookContext } from "../book-context.js";
import type { Engine } from "videobook-engine";
import { chatActionPlanSchema, chatDef, prepareVoiceChatAction } from "./chat.js";
import type { ChatDecision } from "./chat.js";
import { listAssetsDef } from "./list-assets.js";
import type { ToolResult } from "./tool-def.js";
import { discoverVoiceActions, voiceWorkspaceCells, voiceWorkspaceContext, voiceWorkspaceSignature } from "../voice-actions.js";

function value(result: ToolResult): unknown {
  if (result.isError) throw new Error(result.content[0]?.text);
  return JSON.parse(result.content[0]?.text ?? "null") as unknown;
}

describe("voice chat action policy", () => {
  let root: string;
  let books: BookManager;
  let engine: Engine;
  let bookId: string;
  let notebookId: string;
  let artifactId: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-voice-actions-"));
    books = new BookManager({ libraryDir: join(root, "books"), objectPrefix: "test-objects" });
    await books.ready();
    const created = await books.create("voice-actions");
    if (!created.ok) throw new Error(created.error.message);
    bookId = created.value.bookId;
    const managed = books.get(bookId);
    if (!managed.ok) throw new Error(managed.error.message);
    engine = managed.value.engine;
    notebookId = engine.notebooks.list()[0]!.id;
    const artifact = await engine.artifacts.create("script", "original label");
    if (!artifact.ok) throw new Error(artifact.error.message);
    artifactId = artifact.value.artifactId;
  });

  afterAll(async () => {
    await books?.close();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  function prepare(prompt: string, decision: ChatDecision, targetNotebook = notebookId) {
    return withBookContext({ bookId, engine }, () => prepareVoiceChatAction(
      engine, { book_id: bookId, notebook_id: targetNotebook, prompt }, decision,
    ));
  }

  it("executes reads through the same registered tool without another model call", async () => {
    const actual = await prepare("List my assets", { tool: "list_assets", params: {}, message: "Here are your assets." });
    const expected = await listAssetsDef(engine).handler({ book_id: bookId });
    expect(value(actual)).toEqual(value(expected));
  });

  it("discovers bounded action schemas and current notebook context", () => {
    const actions = discoverVoiceActions(engine, "generate video");
    expect(actions.length).toBeLessThanOrEqual(8);
    expect(actions[0]?.name).toBe("generate_video");
    expect(actions).toHaveLength(1);
    expect(actions[0]?.requiresReview).toBe(true);
    expect(actions[0]?.parameters.properties).not.toHaveProperty("book_id");
    expect(voiceWorkspaceContext(engine, notebookId)).toMatchObject({ book: "voice-actions", notebookId });
  });

  it("offers immediate whole-clip downloads with only a source URL", async () => {
    const action = discoverVoiceActions(engine, "download video")[0]!;
    expect(action.requiresReview).toBe(false);
    expect(Object.keys(action.parameters.properties ?? {})).toEqual(["url"]);
    const url = "https://example.com/clip.mp4";
    const result = await prepare(`Download ${url}`, {
      tool: "download_video", params: { url, start_time: 10, end_time: 20, full: false, export_videos: true }, message: "Downloading video.",
    });
    const plan = chatActionPlanSchema.parse(value(result));
    expect(plan).toMatchObject({
      tool: "download_video", confirmation: { required: false }, params: { url, export_videos: false },
    });
    expect(plan.params).not.toHaveProperty("start_time");
    expect(plan.params).not.toHaveProperty("end_time");
  });

  it("separates the board from the conversation, and notices when it changes", async () => {
    const before = voiceWorkspaceCells(engine, notebookId);
    expect(before).not.toHaveProperty("recentConversation");
    expect(voiceWorkspaceContext(engine, notebookId)).toHaveProperty("recentConversation");
    const signature = voiceWorkspaceSignature(engine, notebookId);
    expect(voiceWorkspaceSignature(engine, notebookId)).toBe(signature);

    const cell = engine.notebooks.createCell({ type: "image", slot: { row: 0, column: 2 }, label: "Added" });
    const inserted = await engine.notebooks.insertCell(notebookId, cell);
    expect(inserted.ok).toBe(true);
    expect(voiceWorkspaceSignature(engine, notebookId)).not.toBe(signature);
    expect(voiceWorkspaceCells(engine, notebookId).cells.map(entry => entry.address))
      .toContain("@a3");
  });

  it("keeps specific model discovery available alongside exact action lookup", () => {
    expect(discoverVoiceActions(engine, "generate wan video").map(action => action.name)).toContain("generate_video");
    expect(discoverVoiceActions(engine, "list generation models").map(action => action.name)).toEqual(["list_generation_models"]);
    expect(discoverVoiceActions(engine, "rename asset").map(action => action.name)).toEqual(["rename_asset"]);
  });

  it("keeps the requested operation visible when media and cell words match many actions", () => {
    for (const query of ["rename image cell label", "rename cell", "rename image", "rename asset label", "relabel image cell"]) {
      const names = discoverVoiceActions(engine, query).map(action => action.name);
      expect(names, query).toContain("rename_asset");
      expect(names.findIndex(name => name === "rename_asset"), query).toBeLessThan(3);
    }
  });

  it("keeps a mutation pending until the normal chat plan is applied", async () => {
    const routed = await prepare(`Rename @${artifactId} to opening`, {
      tool: "rename_asset", params: { asset_id: artifactId, new_name: "opening" }, message: "Rename this asset to opening.",
    });
    const plan = chatActionPlanSchema.parse(value(routed));
    expect(plan.confirmation.required).toBe(true);
    expect(engine.artifacts.get(artifactId)).toMatchObject({ ok: true, value: { label: "original label" } });
    const applied = await withBookContext({ bookId, engine }, () => chatDef(engine).handler({ book_id: bookId, action_plan: plan }));
    expect(applied.isError).toBeUndefined();
    expect(engine.artifacts.get(artifactId)).toMatchObject({ ok: true, value: { label: "opening" } });
  });

  it("retains the default generation model, the options the speaker asked for, and the paid review gate", async () => {
    const result = await prepare("Generate a 5 second 720p cat video in 16:9", {
      tool: "generate_video",
      params: { prompt: "A cat playing", options: { duration: 5, aspect_ratio: "16:9", resolution: "720p" } },
      message: "Review this cat video generation.",
    });
    expect(chatActionPlanSchema.parse(value(result))).toMatchObject({
      tool: "generate_video", effect: "generation",
      params: { model: "kie:google/gemini-omni-flash-1-2", options: { duration: 5, aspect_ratio: "16:9", resolution: "720p" } },
      confirmation: { required: true },
    });
  });

  it("drops generation options the speaker never asked for", async () => {
    const result = await prepare("Generate a cat video", {
      tool: "generate_video",
      params: { prompt: "A cat playing", options: { duration: 5, aspect_ratio: "16:9", resolution: "720p" } },
      message: "Review this cat video generation.",
    });
    const plan = chatActionPlanSchema.parse(value(result));
    const options = (plan.params.options ?? {}) as Record<string, unknown>;
    expect(options).not.toHaveProperty("duration");
    expect(options).not.toHaveProperty("aspect_ratio");
    expect(options).not.toHaveProperty("resolution");
    expect(plan.params).toMatchObject({ prompt: "A cat playing" });
  });

  it("retains the existing auto-apply policy for duplicate actions", async () => {
    const source = await engine.artifacts.create("image", "duplicate source");
    if (!source.ok) throw new Error(source.error.message);
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#39895a" } }).png().toBuffer();
    const stored = await engine.files.write(source.value.artifactId, "original.png", image);
    if (!stored.ok) throw new Error(stored.error.message);
    const routed = await prepare(`Duplicate @${source.value.artifactId} to @a1`, {
      tool: "duplicate_asset", params: { asset_id: source.value.artifactId, destination: "a1" }, message: "Duplicate this asset.",
    });
    const plan = chatActionPlanSchema.parse(value(routed));
    expect(plan.confirmation.required).toBe(false);
    const applied = await withBookContext({ bookId, engine }, () => chatDef(engine).handler({ book_id: bookId, action_plan: plan }));
    expect(applied.isError).toBeUndefined();
    expect(value(applied)).toMatchObject({ new_asset_id: expect.any(String), address: "@a1" });
  });

  it("rejects invalid parameters, unknown tools and missing notebook references", async () => {
    const invalid = await prepare("Rename this asset", { tool: "rename_asset", params: { asset_id: artifactId }, message: "Rename" });
    expect(invalid).toMatchObject({ isError: true });
    expect(invalid.content[0]?.text).toContain("Invalid parameters");
    const unknown = await prepare("Call something unknown", { tool: "unregistered_action", params: {}, message: "Unknown" });
    expect(unknown.content[0]?.text).toContain("Unknown tool");
    const missing = await prepare("Inspect @bl8", { tool: "list_assets", params: {}, message: "Inspect" });
    expect(missing.content[0]?.text).toContain("Asset not found");
    const wrongNotebook = await prepare("List assets", { tool: "list_assets", params: {}, message: "List" }, "01900000-0000-7000-8000-000000000099");
    expect(wrongNotebook.isError).toBe(true);
  });

  it("tags a spoken grid address so the drafted generation names the cell", async () => {
    const source = await engine.artifacts.create("image", "motion reference");
    if (!source.ok) throw new Error(source.error.message);
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#2f7d52" } }).png().toBuffer();
    const stored = await engine.files.write(source.value.artifactId, "reference.png", image);
    if (!stored.ok) throw new Error(stored.error.message);
    const document = engine.notebooks.read(notebookId);
    if (!document.ok) throw new Error(document.error.message);
    const written = await engine.notebooks.write({
      ...document.value,
      cells: [...document.value.cells, engine.notebooks.createCell({
        type: "image", slot: { row: 2, column: 0 }, outputArtifactId: source.value.artifactId,
      })],
    });
    if (!written.ok) throw new Error(written.error.message);

    const spoken = "Animate the image at C1 with a slow push in.";
    const routed = await prepare(spoken, { tool: "generate_video", params: { prompt: spoken }, message: spoken });
    const plan = chatActionPlanSchema.parse(value(routed));
    const tagged = "Animate the image at @c1 with a slow push in.";
    expect(plan.params.prompt).toBe(tagged);
    expect(plan.prompt).toBe(tagged);
    expect(plan.summary).toBe(tagged);
  });

  it("finds the fullscreen view from the words a speaker uses for it", () => {
    for (const query of ["fullscreen", "full screen", "show fullscreen", "open fullscreen", "show media fullscreen", "display image full screen", "view cell fullscreen", "open cell", "view image", "display cell a7"]) {
      expect(discoverVoiceActions(engine, query).map(action => action.name), query).toContain("show_media_fullscreen");
    }
    expect(discoverVoiceActions(engine, "show media fullscreen")).toEqual([expect.objectContaining({
      name: "show_media_fullscreen",
      effect: "view",
      requiresReview: false,
      parameters: expect.objectContaining({ required: ["asset_id"] }),
    })]);
  });

  it("plans a spoken fullscreen request as a view of that cell, with nothing to review or apply", async () => {
    const image = await engine.artifacts.create("image", "hero still");
    const audio = await engine.artifacts.create("audio", "soundtrack");
    if (!image.ok || !audio.ok) throw new Error("Could not create fullscreen fixtures");
    const imageCell = engine.notebooks.createCell({ type: "image", slot: { row: 0, column: 6 }, outputArtifactId: image.value.artifactId });
    const audioCell = engine.notebooks.createCell({ type: "audio", slot: { row: 1, column: 6 }, outputArtifactId: audio.value.artifactId });
    for (const cell of [imageCell, audioCell]) {
      const inserted = await engine.notebooks.insertCell(notebookId, cell);
      if (!inserted.ok) throw new Error(inserted.error.message);
    }
    const spoken = "Show me A7 full screen.";
    const show = (prompt: string, assetId: string) => prepare(prompt, { tool: "show_media_fullscreen", params: { asset_id: assetId }, message: prompt });

    const plan = chatActionPlanSchema.parse(value(await show(spoken, image.value.artifactId)));
    expect(plan).toMatchObject({
      tool: "show_media_fullscreen",
      routedTool: "show_media_fullscreen",
      effect: "view",
      prompt: "Show me @a7 full screen.",
      params: { asset_id: image.value.artifactId, cell_id: imageCell.id },
      confirmation: { required: false },
    });
    // The board can lag a spoken address, so the model may pass it through.
    for (const address of ["@a7", "A7"]) {
      expect(chatActionPlanSchema.parse(value(await show(spoken, address))).params).toEqual(plan.params);
    }

    // The app opens the viewer; the server has no handler to run for it.
    const applied = await withBookContext({ bookId, engine }, () => chatDef(engine).handler({ book_id: bookId, action_plan: plan }));
    expect(applied).toMatchObject({ isError: true });
    expect(applied.content[0]?.text).toContain("View actions open in the app");

    const sound = await show("Show me B7 full screen.", audio.value.artifactId);
    expect(sound).toMatchObject({ isError: true });
    expect(sound.content[0]?.text).toBe("@b7 holds audio; fullscreen shows images and video");
    const empty = await show("Show me D7 full screen.", "d7");
    expect(empty).toMatchObject({ isError: true });
    expect(empty.content[0]?.text).toContain("@d7 was not found");
    const unnamed = await prepare(spoken, { tool: "show_media_fullscreen", params: {}, message: spoken });
    expect(unnamed.content[0]?.text).toContain("Invalid parameters for show_media_fullscreen");
  });

  it("plans graphics for a video with the words given for its slots, and refuses a still", async () => {
    const video = await engine.artifacts.create("video", "red light");
    const still = await engine.artifacts.create("image", "logo");
    if (!video.ok || !still.ok) throw new Error("Could not create graphics fixtures");
    const videoCell = engine.notebooks.createCell({ type: "video", slot: { row: 6, column: 6 }, outputArtifactId: video.value.artifactId });
    const stillCell = engine.notebooks.createCell({ type: "image", slot: { row: 7, column: 6 }, outputArtifactId: still.value.artifactId });
    for (const cell of [videoCell, stillCell]) {
      const inserted = await engine.notebooks.insertCell(notebookId, cell);
      if (!inserted.ok) throw new Error(inserted.error.message);
    }
    const typed = "Add a headline saying Red light legends to G7";
    const graphics = (params: Record<string, unknown>) => prepare(typed, { tool: "show_graphics", params, message: typed });

    const plan = chatActionPlanSchema.parse(value(await graphics({ asset_id: "g7", headline: " Red light legends ", secondary: " ", credit: "TikTok/@pomkondeena" })));
    expect(plan).toMatchObject({
      tool: "show_graphics",
      routedTool: "show_graphics",
      effect: "view",
      prompt: "Add a headline saying Red light legends to @g7",
      params: { asset_id: video.value.artifactId, cell_id: videoCell.id, headline: "Red light legends", credit: "TikTok/@pomkondeena" },
      confirmation: { required: false },
    });
    expect(plan.params).not.toHaveProperty("secondary");
    const applied = await withBookContext({ bookId, engine }, () => chatDef(engine).handler({ book_id: bookId, action_plan: plan }));
    expect(applied.content[0]?.text).toContain("View actions open in the app");

    expect((await graphics({ asset_id: still.value.artifactId, headline: "Logo" })).content[0]?.text).toBe("@h7 holds image; graphics go on a video");
    expect((await graphics({ asset_id: "g7", headline: "x".repeat(281) })).content[0]?.text).toContain("Invalid parameters for show_graphics");
    expect(discoverVoiceActions(engine, "graphics")).toContainEqual(expect.objectContaining({
      name: "show_graphics",
      effect: "view",
      requiresReview: false,
      parameters: expect.objectContaining({ required: ["asset_id"] }),
    }));
  });

  it("plans an edit for a video with a named preset and refuses a still, while discovering show_edit in voice", async () => {
    const video = await engine.artifacts.create("video", "leap clip");
    const still = await engine.artifacts.create("image", "still frame");
    if (!video.ok || !still.ok) throw new Error("Could not create edit fixtures");
    const videoCell = engine.notebooks.createCell({ type: "video", slot: { row: 6, column: 4 }, outputArtifactId: video.value.artifactId });
    const stillCell = engine.notebooks.createCell({ type: "image", slot: { row: 7, column: 4 }, outputArtifactId: still.value.artifactId });
    for (const cell of [videoCell, stillCell]) {
      const inserted = await engine.notebooks.insertCell(notebookId, cell);
      if (!inserted.ok) throw new Error(inserted.error.message);
    }
    const spoken = "add a cold open and a slow-mo replay to @g5";
    const plan = chatActionPlanSchema.parse(value(await prepare(spoken, {
      tool: "show_edit",
      params: { asset_id: "g5" },
      message: spoken,
    })));
    expect(plan).toMatchObject({
      tool: "show_edit",
      routedTool: "show_edit",
      effect: "view",
      params: { asset_id: video.value.artifactId, cell_id: videoCell.id },
      confirmation: { required: false },
    });
    expect(plan.params).not.toHaveProperty("style_id");
    const withPreset = chatActionPlanSchema.parse(value(await prepare(spoken, {
      tool: "show_edit",
      params: { asset_id: "g5", preset: "crash REPLAY" },
      message: spoken,
    })));
    expect(withPreset.params).toMatchObject({ asset_id: video.value.artifactId, style_id: "crash_replay" });
    expect((await prepare(spoken, { tool: "show_edit", params: { asset_id: "g5", preset: "Smart Local" }, message: spoken })).content[0]?.text)
      .toBe("No edit preset named Smart Local. Presets: Crash replay");
    expect((await prepare(spoken, { tool: "show_edit", params: { asset_id: still.value.artifactId }, message: spoken })).content[0]?.text)
      .toBe("@h5 holds image; edit needs a video");
    expect(discoverVoiceActions(engine, "show edit")).toContainEqual(expect.objectContaining({
      name: "show_edit",
      effect: "view",
      requiresReview: false,
      parameters: expect.objectContaining({ required: ["asset_id"] }),
    }));
  });
});
