import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "videobook-engine";
import type { Engine, NotebookCell, NotebookDocument } from "videobook-engine";
import { withBookContext } from "../book-context.js";
import { createEngineForTest } from "../engine.js";
import { FFMPEG } from "../ffmpeg.js";
import { writeRenderedVideo } from "../jobs/_render-output.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { createPost } from "../posts/post-store.js";
import { buildPostCopyPrompt, draftPostCopy, postAnalysisTarget, postCopyResponses, readPostCopyContext } from "../posts/post-copy.js";
import { joinCaptionTags, normalizePostTags, splitCaptionTags } from "../posts/post-copy-format.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";
import { VIDEO_ANALYSIS_FILE } from "../video-analysis-projection.js";

const execFileAsync = promisify(execFile);

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

type CapturedRequest = { model: string; input: Array<{ content: string }>; text: { format: { type: string; name: string } } };

function responsesBody(text: string): string {
  return JSON.stringify({
    id: "resp_post_copy", object: "response", created_at: 0, status: "completed", model: "gpt-5.6-sol",
    output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
    instructions: null, previous_response_id: null, temperature: null, top_p: null, max_output_tokens: null,
    store: false, tools: [], reasoning: null, text: { format: { type: "text" } },
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 }, error: null, incomplete_details: null, metadata: {},
  });
}

describe("caption and tag format", () => {
  it("splits a trailing hashtag line into tags and joins it back", () => {
    const parts = splitCaptionTags("Riding out the storm.\n\n#lightning #ฝนตก #rain_day");
    expect(parts).toEqual({ body: "Riding out the storm.", tags: ["lightning", "ฝนตก", "rain_day"] });
    expect(joinCaptionTags(parts.body, parts.tags)).toBe("Riding out the storm.\n\n#lightning #ฝนตก #rain_day");
  });

  it("leaves inline hashtags in the caption body", () => {
    expect(splitCaptionTags("Storm day #1 was wild")).toEqual({ body: "Storm day #1 was wild", tags: [] });
    expect(joinCaptionTags("Just text", [])).toBe("Just text");
    expect(joinCaptionTags("", ["only"])).toBe("#only");
  });

  it("normalizes, dedupes and caps tags", () => {
    expect(normalizePostTags(["#Rain day", "rain", "rainday", "#", "พายุ!"], 3)).toEqual(["Rainday", "rain", "พายุ"]);
  });
});

describe("draft_post_copy with the selected analysis model", () => {
  let root: string;
  let engine: Engine;
  let notebook: NotebookDocument;
  let source: NotebookCell;
  let artifactId: string;
  const servers: Server[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "post-copy-"));
    engine = createEngine({ rootDir: root, initialBookName: "post-copy", durableWrites: false });
    await engine.ready;
    notebook = value(await engine.notebooks.create("Clips"));
    const artifact = value(await engine.artifacts.create("video", "Umbrella ride"));
    artifactId = artifact.artifactId;
    value(await engine.files.write(artifactId, "original.mp4", Buffer.from("clip bytes")));
    const idea = engine.notebooks.createCell({ type: "prompt", prompt: "A man rides a scooter in heavy rain holding a pink umbrella", slot: { row: 0, column: 0 } });
    source = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 1 }, outputArtifactId: artifactId, label: "Umbrella ride" });
    notebook = { ...notebook, cells: [idea, source], edges: [engine.notebooks.createEdge({ source: idea.id, target: source.id, targetInput: "media" })] };
    value(await engine.notebooks.write(notebook));
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
    engine.close();
    await rm(root, { recursive: true, force: true });
  });

  async function responsesServer(reply: string, captured: CapturedRequest[]): Promise<string> {
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => {
        captured.push(JSON.parse(body) as CapturedRequest);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(responsesBody(reply));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server has no port");
    return `http://127.0.0.1:${address.port}`;
  }

  it("reports a clip that still needs analysis", async () => {
    const post = await createPost(engine, { notebookId: notebook.id, sourceCellId: source.id, platform: "tiktok" });
    expect(post.definition).toMatchObject({ platform: "tiktok", delivery: "icloud" });
    expect(await postAnalysisTarget(engine, post)).toEqual({ assetId: artifactId, analyzable: true, analyzed: false });
  });

  it("drafts Thai copy for the Post's platform from the clip analysis", async () => {
    value(await engine.files.write(artifactId, VIDEO_ANALYSIS_FILE, Buffer.from(JSON.stringify({
      summary: "A man rides a scooter through heavy rain under a pink umbrella.",
      mood: "defiant", setting: "city street", subjects: ["rider", "pink umbrella"], actions: ["riding"],
      tags: ["rain", "umbrella"], scenes: [{ timestamp: 0, description: "Rider enters frame", tags: [] }], textOnScreen: [],
    }))));
    const post = await createPost(engine, { notebookId: notebook.id, sourceCellId: source.id, platform: "tiktok" });
    expect(await postAnalysisTarget(engine, post)).toEqual({ assetId: artifactId, analyzable: true, analyzed: true });

    const captured: CapturedRequest[] = [];
    const baseURL = await responsesServer(JSON.stringify({ caption: "ฝ่าพายุไปกับร่มสีชมพู", tags: ["#ฝนตก", "lightning", "ฝนตก", "rain", "storm", "city", "extra"] }), captured);
    const context = await readPostCopyContext(engine, post);
    const draft = await draftPostCopy(postCopyResponses("local-test-key", { baseURL, retries: 0 }), context, { platform: "tiktok", language: "th", instruction: "mention the storm" });

    expect(draft).toEqual({ caption: "ฝ่าพายุไปกับร่มสีชมพู", tags: ["fyp", "bkk", "ฝนตก", "lightning", "rain"], platform: "tiktok", language: "th", model: "gpt-5.6-sol", analyzed: true });
    expect(captured).toHaveLength(1);
    expect(captured[0].model).toBe("gpt-5.6-sol");
    expect(captured[0].text.format).toMatchObject({ type: "json_schema", name: "post_copy" });
    const prompt = captured[0].input[0].content;
    expect(prompt).toContain("posted on TikTok");
    expect(prompt).toContain("in Thai");
    expect(prompt).toContain("heavy rain under a pink umbrella");
    expect(prompt).toContain("INSTRUCTION FROM THE CREATOR: mention the storm");
    expect(prompt).toContain("A man rides a scooter in heavy rain holding a pink umbrella");
    expect(prompt).toContain("under 2200 characters");
    expect(prompt).toContain("one or two words plus one or two emoji");
    expect(prompt).toContain("describes this clip");
    expect(prompt).not.toContain("Mr Bean");
  });

  it("asks for a title of this clip and does not copy another video's caption", () => {
    const prompt = buildPostCopyPrompt({
      label: "Rain clip",
      analysis: {
        summary: "A rider under a pink umbrella.",
        mood: "defiant",
        setting: "city street",
        subjects: ["rider"],
        actions: ["riding"],
        tags: ["rain"],
        scenes: ["Rider enters"],
        textOnScreen: [],
      },
      transcript: null,
      prompts: ["scooter in rain"],
    }, { platform: "tiktok", language: "th" });
    expect(prompt).toContain("pink umbrella");
    expect(prompt).toContain("one or two words plus one or two emoji");
    expect(prompt).toContain("The title describes this clip");
    expect(prompt).not.toContain("Mr Bean");
  });

  it("rewrites the current draft and rejects an empty caption", async () => {
    const post = await createPost(engine, { notebookId: notebook.id, sourceCellId: source.id, platform: "x" });
    expect(post.definition.delivery).toBeUndefined();
    const captured: CapturedRequest[] = [];
    const baseURL = await responsesServer(JSON.stringify({ caption: "  ", tags: [] }), captured);
    const context = await readPostCopyContext(engine, post);
    expect(context.analysis).toBeNull();

    await expect(draftPostCopy(postCopyResponses("local-test-key", { baseURL, retries: 0 }), context, { platform: "x", language: "en", caption: "Old caption", tags: ["old"] }))
      .rejects.toThrow("Sol 5.6 returned an empty caption.");
    const prompt = captured[0].input[0].content;
    expect(prompt).toContain("CURRENT DRAFT");
    expect(prompt).toContain("Caption: Old caption");
    expect(prompt).toContain("Tags: #old");
    expect(prompt).toContain("VIDEO ANALYSIS: none available");
    expect(prompt).toContain("under 280 characters");
  });

  it("uses the active non-OpenAI analysis model from book context", async () => {
    const post = await createPost(engine, { notebookId: notebook.id, sourceCellId: source.id, platform: "x" });
    const captured: CapturedRequest[] = [];
    const baseURL = await responsesServer(JSON.stringify({ caption: "Storm run ⛈️", tags: ["rain"] }), captured);
    const restore = configureProviderEndpoints({ xaiBaseURL: baseURL });
    const previousKey = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "offline-xai-key";
    try {
      const context = await readPostCopyContext(engine, post);
      const draft = await withBookContext({ bookId: engine.book.get().bookId, engine, analysisModel: "xai:grok-4.7" }, () =>
        draftPostCopy(postCopyResponses(), context, { platform: "x", language: "en" }));
      expect(draft).toMatchObject({ caption: "Storm run ⛈️", tags: ["rain"], model: "grok-4.7" });
      expect(captured[0]?.model).toBe("grok-4.7");
    } finally {
      restore();
      if (previousKey === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previousKey;
    }
  });
});

type ModelPart = { type: string; text?: string; image_url?: string };
type ModelRequest = { input: Array<{ content: string | ModelPart[] }>; text: { format: { name: string } } };

const RENDER_ANALYSIS = {
  summary: "A rider in a green shirt waits at a red light on a busy city street.",
  scenes: [{ timestamp: 0, description: "Rider waits at the light", tags: ["traffic"] }],
  tags: ["traffic", "red light"],
  editorialTags: [],
  mood: "patient",
  subjects: ["rider"],
  subjectPlacement: "center",
  actions: ["waiting"],
  setting: "city street",
  textOnScreen: ["ไฟแดงก็จก"],
  burnedInSubtitles: null,
  onScreenGraphic: null,
  recommendedSubtitlePosition: "bottom",
  recommendedOsgPosition: "top-right",
};

function modelReply(request: ModelRequest): string {
  if (request.text.format.name === "video_analysis") return JSON.stringify(RENDER_ANALYSIS);
  return JSON.stringify({ caption: "ไฟแดงก็จก 🚦", tags: ["fyp", "bkk", "traffic", "redlight"] });
}

function promptText(request: ModelRequest | undefined): string {
  const content = request?.input[0]?.content;
  return typeof content === "string" ? content : "";
}

function imageParts(request: ModelRequest | undefined): ModelPart[] {
  const content = request?.input[0]?.content;
  return Array.isArray(content) ? content.filter((part) => part.type === "input_image") : [];
}

describe("draft_post_copy for a rendered copy", () => {
  let tempDir: string;
  let client: Client;
  let engine: Engine;
  let model: Server;
  let restoreEndpoints: () => void = () => undefined;
  const captured: ModelRequest[] = [];

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-post-copy-render-"));
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    model = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelRequest;
        captured.push(body);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(responsesBody(modelReply(body)));
      });
    });
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    process.env.OPENAI_API_KEY = "offline-openai-key";
    restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}` });
  }, testBudget(60_000));

  afterAll(async () => {
    restoreEndpoints();
    delete process.env.OPENAI_API_KEY;
    await new Promise<void>((resolve) => {
      model.closeAllConnections();
      model.close(() => resolve());
    });
    await client?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  }, testBudget(60_000));

  async function renderedCopy(): Promise<{ notebookId: string; cellId: string; artifactId: string }> {
    const clip = join(tempDir, "graphics.mp4");
    await execFileAsync(FFMPEG, [
      "-y", "-f", "lavfi", "-i", "color=c=teal:s=360x640:r=24:d=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", clip,
    ]);
    const source = value(await engine.artifacts.create("video", "Red light"));
    const artifact = value(await engine.artifacts.create("video", "Red light — Graphics"));
    await writeRenderedVideo(engine, artifact.artifactId, clip, { artifactId: source.artifactId, durationSeconds: 3, fps: 24 }, new AbortController().signal);
    const notebook = value(await engine.notebooks.create("Clips"));
    const cell = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 0 }, outputArtifactId: artifact.artifactId, label: "Red light — Graphics" });
    value(await engine.notebooks.write({ ...notebook, cells: [cell] }));
    return { notebookId: notebook.id, cellId: cell.id, artifactId: artifact.artifactId };
  }

  it("analyzes a render that never went through video processing, then rewrites its copy", async () => {
    const rendered = await renderedCopy();
    const before = value(await engine.files.manifest(rendered.artifactId)).files.map((file) => file.name);
    expect(before.filter((name) => name.startsWith("original_frames/"))).toEqual([]);
    const post = await createPost(engine, { notebookId: rendered.notebookId, sourceCellId: rendered.cellId, platform: "tiktok" });

    const result = await client.callTool({
      name: "draft_post_copy",
      arguments: {
        book_id: engine.book.get().bookId,
        post_cell_id: post.id,
        language: "th",
        platform: "tiktok",
        instruction: "add tags",
        caption: "ไฟแดงก็จก 🚦⚪",
        tags: ["fyp", "bkk"],
      },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;

    expect(result.isError === true, text).toBe(false);
    expect(JSON.parse(text)).toMatchObject({ caption: "ไฟแดงก็จก 🚦", tags: ["fyp", "bkk", "traffic", "redlight"], analyzed: true });
    const analysisRequest = captured.find((request) => request.text.format.name === "video_analysis");
    expect(imageParts(analysisRequest).length).toBeGreaterThan(0);
    expect(imageParts(analysisRequest).every((part) => part.image_url?.startsWith("data:image/jpeg;base64,"))).toBe(true);
    const copyPrompt = promptText(captured.find((request) => request.text.format.name === "post_copy"));
    expect(copyPrompt).toContain(RENDER_ANALYSIS.summary);
    expect(copyPrompt).toContain("INSTRUCTION FROM THE CREATOR: add tags");
    const after = value(await engine.files.manifest(rendered.artifactId)).files.map((file) => file.name);
    expect(after.filter((name) => name.startsWith("original_frames/")).length).toBe(imageParts(analysisRequest).length);
  }, testBudget(60_000));
});
