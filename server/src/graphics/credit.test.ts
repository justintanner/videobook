import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, NotebookCell, NotebookEdge } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { creditedHandle, sourceChain, sourceCredit } from "./credit.js";

const TIKTOK = {
  origin: "download",
  source_url: "https://vm.tiktok.com/ZMabc123/",
  webpage_url: "https://www.tiktok.com/@pomkondeena/video/7432100000000000000",
  platform: "TikTok",
  uploader: "pomkondeena",
  title: "red light",
  width: 1080,
  height: 1920,
  duration: 12,
};

describe("creditedHandle", () => {
  const credit = { text: "TikTok/@pomkondeena", platform: "TikTok", handle: "pomkondeena", url: null };

  it("adds the source account after the book's handle", () => {
    expect(creditedHandle("jtbkk", credit)).toBe("jtbkk + pomkondeena");
  });

  it("keeps the handle alone without a source, for the book's own video and when the handle is empty", () => {
    expect(creditedHandle("jtbkk", null)).toBe("jtbkk");
    expect(creditedHandle("PomKonDeeNa", credit)).toBe("PomKonDeeNa");
    expect(creditedHandle("", credit)).toBe("");
  });
});

describe("sourceCredit", () => {
  let root: string;
  let engine: Engine;
  let placed = 0;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-graphics-credit-"));
    engine = createEngineForTest(root);
  });

  afterAll(async () => {
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function video(original: Record<string, unknown> | null): Promise<string> {
    const created = await engine.artifacts.create("video", "clip");
    if (!created.ok) throw new Error(created.error.message);
    if (original) {
      const written = await engine.metadata.artifacts.write(created.value.artifactId, "original", original);
      if (!written.ok) throw new Error(written.error.message);
    }
    return created.value.artifactId;
  }

  async function notebook(cells: NotebookCell[], edges: NotebookEdge[] = []): Promise<void> {
    const created = await engine.notebooks.create(`Credit ${placed}`);
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.notebooks.write({ ...created.value, cells, edges });
    if (!written.ok) throw new Error(written.error.message);
  }

  function nextSlot() {
    const slot = { row: Math.floor(placed / 8), column: placed % 8 };
    placed += 1;
    return slot;
  }

  function cell(outputArtifactId: string, inputs: Record<string, unknown> = {}): NotebookCell {
    return engine.notebooks.createCell({ type: "video", slot: nextSlot(), outputArtifactId, inputs });
  }

  it("names the TikTok uploader of a downloaded video", async () => {
    const source = await video(TIKTOK);
    expect(await sourceCredit(engine, source)).toEqual({
      text: "TikTok/@pomkondeena",
      platform: "TikTok",
      handle: "pomkondeena",
      url: TIKTOK.webpage_url,
    });
  });

  it("follows a trimmed clip and a copy made from it back to the download", async () => {
    const source = await video(TIKTOK);
    const clip = await video({ width: 1080, height: 1920, duration: 3, fps: 30, hasAudio: true });
    const copy = await video({ origin: "watermark" });
    const sourceCell = cell(source, { sourceOperation: "download_video" });
    const clipCell = cell(clip, { sourceCellId: sourceCell.id, keepRanges: [{ startSeconds: 2, endSeconds: 5 }] });
    await notebook([sourceCell, clipCell, cell(copy, { sourceOperation: "caption_video", sourceArtifactId: clip })]);
    expect((await sourceCredit(engine, clip))?.text).toBe("TikTok/@pomkondeena");
    expect((await sourceCredit(engine, copy))?.text).toBe("TikTok/@pomkondeena");
  });

  it("follows a generated video take and graphics render back through the generator video input edge", async () => {
    const source = await video(TIKTOK);
    const trimmed = await video({ origin: "trim", width: 1080, height: 1920, duration: 15, fps: 30, hasAudio: true });
    const characterCreated = await engine.artifacts.create("image", "character");
    if (!characterCreated.ok) throw new Error(characterCreated.error.message);
    const character = characterCreated.value.artifactId;
    const generated = await video({ origin: "generate_video", model: "fal:heygen/heygen-video/reference-to-video", width: 1536, height: 2688 });
    const graphics = await video({ origin: "graphics", width: 1536, height: 2688 });
    const sourceCell = cell(source, { sourceOperation: "download_video" });
    const trimCell = cell(trimmed, { sourceCellId: sourceCell.id, sourceOperation: "trim_video" });
    const characterCell = engine.notebooks.createCell({ type: "image", slot: nextSlot(), outputArtifactId: character, inputs: {} });
    const generatorCell = engine.notebooks.createCell({ type: "generate_video", slot: nextSlot(), prompt: "swap @video1 with @image1", inputs: {} });
    const takeCell = cell(generated, { producerCellId: generatorCell.id, mediaRole: "generate-video-output" });
    const graphicsCell = cell(graphics, { sourceOperation: "video_graphics", sourceArtifactId: generated });
    await notebook(
      [sourceCell, trimCell, characterCell, generatorCell, takeCell, graphicsCell],
      [
        engine.notebooks.createEdge({ source: trimCell.id, target: generatorCell.id, targetInput: "video" }),
        engine.notebooks.createEdge({ source: characterCell.id, target: generatorCell.id, targetInput: "image" }),
        engine.notebooks.createEdge({ source: generatorCell.id, target: takeCell.id, targetInput: "media" }),
        engine.notebooks.createEdge({ source: takeCell.id, target: graphicsCell.id, targetInput: "segment" }),
      ],
    );
    expect([...sourceChain(engine, graphics)]).toEqual([graphics, generated, trimmed, source]);
    expect(await sourceCredit(engine, generated)).toEqual({
      text: "TikTok/@pomkondeena",
      platform: "TikTok",
      handle: "pomkondeena",
      url: TIKTOK.webpage_url,
    });
    expect((await sourceCredit(engine, graphics))?.text).toBe("TikTok/@pomkondeena");
  });

  it("follows typed derived edges (subtitles, graphics, edit, cleanup, copy) back to the source", async () => {
    const source = await video(TIKTOK);
    const cleaned = await video({});
    const edited = await video({});
    const subtitled = await video({});
    const graphics = await video({});
    const copied = await video({});
    const sourceCell = cell(source, { sourceOperation: "download_video" });
    const cleanupCell = cell(cleaned);
    const editCell = cell(edited);
    const subtitlesCell = cell(subtitled);
    const graphicsCell = cell(graphics);
    const copyCell = cell(copied);
    await notebook(
      [sourceCell, cleanupCell, editCell, subtitlesCell, graphicsCell, copyCell],
      [
        engine.notebooks.createEdge({ source: sourceCell.id, target: cleanupCell.id, targetInput: "cleanup" }),
        engine.notebooks.createEdge({ source: cleanupCell.id, target: editCell.id, targetInput: "edit" }),
        engine.notebooks.createEdge({ source: editCell.id, target: subtitlesCell.id, targetInput: "subtitles" }),
        engine.notebooks.createEdge({ source: subtitlesCell.id, target: graphicsCell.id, targetInput: "graphics" }),
        engine.notebooks.createEdge({ source: graphicsCell.id, target: copyCell.id, targetInput: "copy" }),
      ],
    );
    expect([...sourceChain(engine, copied)]).toEqual([copied, graphics, subtitled, edited, cleaned, source]);
    expect((await sourceCredit(engine, copied))?.text).toBe("TikTok/@pomkondeena");
  });

  it("follows original.source_videos metadata when a generated take has no notebook edges", async () => {
    const source = await video(TIKTOK);
    const generated = await video({
      model: "fal:heygen/heygen-video/reference-to-video",
      source_videos: [source],
    });
    expect((await sourceCredit(engine, generated))?.handle).toBe("pomkondeena");
  });

  it("returns null for an image-only generated video", async () => {
    const imageCreated = await engine.artifacts.create("image", "still");
    if (!imageCreated.ok) throw new Error(imageCreated.error.message);
    const generated = await video({ model: "fal:heygen/heygen-video/image-to-video" });
    const imageCell = engine.notebooks.createCell({ type: "image", slot: nextSlot(), outputArtifactId: imageCreated.value.artifactId, inputs: {} });
    const generatorCell = engine.notebooks.createCell({ type: "generate_video", slot: nextSlot(), prompt: "animate @image1", inputs: {} });
    const takeCell = cell(generated, { producerCellId: generatorCell.id });
    await notebook(
      [imageCell, generatorCell, takeCell],
      [
        engine.notebooks.createEdge({ source: imageCell.id, target: generatorCell.id, targetInput: "image" }),
        engine.notebooks.createEdge({ source: generatorCell.id, target: takeCell.id, targetInput: "media" }),
      ],
    );
    expect(await sourceCredit(engine, generated)).toBeNull();
  });

  it("returns null for a generated or uploaded video and for a chain that loops", async () => {
    const generated = await video({ origin: "generate_video", model: "kie:veo-3", width: 720, height: 1280 });
    expect(await sourceCredit(engine, generated)).toBeNull();
    expect(await sourceCredit(engine, await video({ origin: "upload", filename: "phone.mov" }))).toBeNull();
    expect(await sourceCredit(engine, await video(null))).toBeNull();
    const first = await video({});
    const second = await video({});
    await notebook([cell(first, { sourceArtifactId: second }), cell(second, { source_asset_id: first })]);
    expect(await sourceCredit(engine, first)).toBeNull();
  });

  it("stops after eight steps back", async () => {
    const source = await video(TIKTOK);
    const chain = [source];
    for (let step = 0; step < 9; step += 1) chain.push(await video({}));
    await notebook(chain.slice(1).map((id, index) => cell(id, { sourceArtifactId: chain[index] })));
    expect((await sourceCredit(engine, chain[8]))?.text).toBe("TikTok/@pomkondeena");
    expect(await sourceCredit(engine, chain[9])).toBeNull();
  });

  it.each([
    ["an X status link", { webpage_url: "https://x.com/NASA/status/1850000000000000000", platform: "twitter", uploader: "NASA Space" }, "X/@NASA"],
    ["a YouTube channel handle", { webpage_url: "https://www.youtube.com/@veritasium/shorts", platform: "youtube:tab", uploader: "Veritasium" }, "YouTube/@veritasium"],
    ["a TikTok short link with the uploader", { source_url: "https://vt.tiktok.com/ZSabc/", platform: "TikTok", uploader: "@kondee" }, "TikTok/@kondee"],
    ["an Instagram reel under its account", { webpage_url: "https://www.instagram.com/thai.street/reel/C9abc/", platform: "Instagram", uploader: "Thai Street" }, "Instagram/@thai.street"],
    ["a source prefix without a link", { platform: "tt", uploader: "pomkondeena" }, "TikTok/@pomkondeena"],
  ])("reads %s", async (_name, original, text) => {
    expect((await sourceCredit(engine, await video(original)))?.text).toBe(text);
  });

  it.each([
    ["an Instagram reel without an account handle", { webpage_url: "https://www.instagram.com/reel/C9abc/", platform: "Instagram", uploader: "Thai Street" }],
    ["an unknown site", { webpage_url: "https://example.com/watch/1", platform: "generic", uploader: "someone" }],
    ["a YouTube watch link with a display name", { webpage_url: "https://www.youtube.com/watch?v=abc", platform: "youtube", uploader: "Some Channel" }],
  ])("returns null for %s", async (_name, original) => {
    expect(await sourceCredit(engine, await video(original))).toBeNull();
  });
});
