import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import {
  EDITOR_ONLY_TOOL_NAMES,
  AUTO_APPLY_TOOL_NAMES,
  NESTED_TIMESTAMP_PARAMS,
  TIMESTAMP_PARAMS,
  applyBackgroundAudioRoute,
  applyBytedanceNamedModelRoute,
  applyDubRoute,
  applyStackedChainRoute,
  applyVideoJoinRoute,
  buildChatRoutingPrompt,
  buildChatRoutingUserMessage,
  buildRoutableTools,
  effectForTool,
  getRoutableTool,
  planDubFromQuery,
} from "./chat-router.js";
import { CHAT_VIEW_ACTIONS } from "./chat-view-actions.js";
import { closeEngineForTest, createEngineForTest } from "./engine.js";
import { getAllToolDefs } from "./tools/index.js";
import type { ToolDef } from "./tools/tool-def.js";

describe("chat routing catalog", () => {
  let root: string;
  let engine: Engine;
  let definitions: ToolDef[];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-chat-router-"));
    engine = createEngineForTest(root);
    definitions = getAllToolDefs(engine);
  });

  afterAll(async () => {
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("exposes every registered tool except chat itself and editor-only tools", () => {
    const tools = buildRoutableTools(definitions);
    const directNames = tools
      .filter((tool) => tool.name === tool.actualTool && tool.effect !== "view")
      .map((tool) => tool.name);
    const expectedNames = definitions
      .map((definition) => definition.name)
      .filter((name) => name !== "chat" && !EDITOR_ONLY_TOOL_NAMES.has(name));
    expect(getRoutableTool(tools, "caption_video")).toBeUndefined();
    expect(new Set(directNames)).toEqual(new Set(expectedNames));
    expect(tools).toHaveLength(
      expectedNames.length + CHAT_VIEW_ACTIONS.length,
    );
    expect(getRoutableTool(tools, "chat")).toBeUndefined();
    expect(getRoutableTool(tools, "chain")?.actualTool).toBe("chain");
    expect(getRoutableTool(tools, "chain")?.autoApply).toBe(false);
    expect(getRoutableTool(tools, "splice_video")?.params).toContain(
      "additional_asset_ids",
    );
    expect(getRoutableTool(tools, "splice_video")?.requiredParams).toEqual([
      "first_asset_id",
      "second_asset_id",
    ]);
  });

  it("offers app-side views beside the registered tools, with nothing to review", () => {
    const tools = buildRoutableTools(definitions);
    expect(definitions.map((definition) => definition.name))
      .not.toContain("show_media_fullscreen");
    expect(getRoutableTool(tools, "show_media_fullscreen")).toMatchObject({
      actualTool: "show_media_fullscreen",
      category: "action",
      effect: "view",
      autoApply: true,
      params: ["asset_id"],
      requiredParams: ["asset_id"],
    });
    const prompt = buildChatRoutingPrompt("my-book", tools);
    expect(prompt).toContain("- show_media_fullscreen: Show, open, view or enlarge");
    expect(prompt).toContain("- For show_media_fullscreen: use when the user asks to show, open, view, or enlarge");
    expect(getRoutableTool(tools, "show_graphics")).toMatchObject({
      effect: "view",
      autoApply: true,
      params: ["asset_id", "headline", "secondary", "credit"],
      requiredParams: ["asset_id"],
    });
    expect(prompt).toContain("- show_graphics: Open the on-screen graphics editor");
    expect(prompt).toContain("- For show_graphics: use when the user asks to add, edit, style or move on-screen graphics");
    expect(getRoutableTool(tools, "prepare_cold_open")).toBeUndefined();
    expect(getRoutableTool(tools, "timewarp_video")).toBeUndefined();
    expect(getRoutableTool(tools, "show_edit")).toBeUndefined();
  });

  it("routes a zoom on existing footage to the free local zoom_video", () => {
    const prompt = buildChatRoutingPrompt("my-book", buildRoutableTools(definitions));
    expect(prompt).toContain("- To zoom in on part of an existing video use zoom_video, which is local and free; never generate a new video for a zoom on existing footage.");
    expect(prompt).toContain("Each zooms entry is {start_seconds, end_seconds, scale, focus_x, focus_y, ramp_in_seconds, ramp_out_seconds, sound, return_sound, sound_volume}");
    expect(prompt).toMatch(/- zoom_video: [^\n]*Local and free[^\n]*\(asset_id\*, zooms\*, preview, output="in_place"\|"new", name\)/u);
    expect(NESTED_TIMESTAMP_PARAMS.zoom_video).toEqual({ zooms: ["start_seconds", "end_seconds"] });
  });

  it("includes registered destructive and administrative tools", () => {
    const tools = buildRoutableTools(definitions);
    expect(getRoutableTool(tools, "delete_notebook")?.actualTool)
      .toBe("delete_notebook");
    expect(getRoutableTool(tools, "storage_sync")?.actualTool)
      .toBe("storage_sync");
    expect(getRoutableTool(tools, "set_env_secret")?.actualTool)
      .toBe("set_env_secret");
  });

  it("limits chat downloads to the source URL while preserving direct tool range support", () => {
    const tools = buildRoutableTools(definitions);
    const download = getRoutableTool(tools, "download_video");
    const downloadDefinition = definitions.find((definition) =>
      definition.name === "download_video");
    expect(download?.params).toEqual(["url"]);
    expect(download?.description).toContain("whole source clip");
    const startTime = downloadDefinition?.schema.start_time as
      { safeParse?: (value: unknown) => { success: boolean } } | undefined;
    expect(startTime?.safeParse?.(30).success).toBe(true);
  });

  it("publishes one trim tool and one split tool with permissive timestamps", () => {
    const tools = buildRoutableTools(definitions);
    expect(getRoutableTool(tools, "trim_video")?.requiredParams).toEqual(["asset_id"]);
    expect(getRoutableTool(tools, "split_video")?.requiredParams).toEqual(["asset_id"]);
    for (const removed of ["apply_cuts", "extract_video_clip", "split_video_by_durations", "split_video_at_scenes"]) {
      expect(getRoutableTool(tools, removed)).toBeUndefined();
    }
    const trimDefinition = definitions.find((definition) => definition.name === "trim_video");
    const tail = trimDefinition?.schema.tail_seconds as
      { safeParse?: (value: unknown) => { success: boolean } } | undefined;
    const trimStart = trimDefinition?.schema.trim_start as
      { safeParse?: (value: unknown) => { success: boolean } } | undefined;
    expect(tail?.safeParse?.(2).success).toBe(true);
    expect(trimStart?.safeParse?.("0:44").success).toBe(true);
    const splitDefinition = definitions.find((definition) => definition.name === "split_video");
    expect(splitDefinition?.annotations?.destructiveHint).toBe(false);
  });

  it("publishes required parameters and enum domains to the router", () => {
    const tools = buildRoutableTools(definitions);
    const video = getRoutableTool(tools, "generate_video");
    expect(video?.requiredParams).toEqual(["model"]);
    const listing = getRoutableTool(tools, "list_generation_models");
    expect(listing?.constraints).toContainEqual('media="image"|"video"|"audio"');
    const prompt = buildChatRoutingPrompt("my-book", tools);
    expect(prompt).toContain('media="image"|"video"|"audio"');
    expect(prompt).toContain("- splice_video: ");
    expect(prompt).toMatch(/- splice_video: [^\n]*\(first_asset_id\*, second_asset_id\*, additional_asset_ids, overlap\)/u);
    expect(prompt).toMatch(/- crop_asset: [^\n]*ratio\*="16:9"\|"9:16"\|"1:1"/u);
    expect(prompt).toContain("Omit optional parameters");
    const mediaSlot = getRoutableTool(tools, "set_notebook_media_slot");
    expect(mediaSlot?.requiredParams).toContain("asset_id");
    expect(mediaSlot?.params).toContain("asset_id");
    expect(prompt).toMatch(/set_notebook_media_slot[^\n]*asset_id\*/);
  });

  it("routes generation through the generic media tools", () => {
    const tools = buildRoutableTools(definitions);
    expect(getRoutableTool(tools, "generate_video")).toMatchObject({
      actualTool: "generate_video",
      category: "generation",
      effect: "generation",
      autoApply: false,
    });
    expect(getRoutableTool(tools, "generate_video")?.params).toEqual(
      expect.arrayContaining(["model", "prompt", "refs", "mode", "options", "replace_audio_with"]),
    );
    expect(getRoutableTool(tools, "generate_image")).toMatchObject({
      actualTool: "generate_image",
      category: "generation",
      effect: "generation",
    });
    expect(getRoutableTool(tools, "generate_audio")).toMatchObject({
      actualTool: "generate_audio",
      category: "generation",
      effect: "generation",
    });
  });

  it("executes reads immediately and gates every other routed effect", () => {
    expect(effectForTool("list_assets", "action")).toBe("read");
    expect(effectForTool("plan_sequence_edit", "action")).toBe("read");
    expect(effectForTool("download_video", "action")).toBe("mutation");
    expect(effectForTool("delete_notebook", "action")).toBe("mutation");
    expect(effectForTool("generate_image", "generation")).toBe("generation");
  });

  it("auto-applies downloads and free local extraction tools", () => {
    const tools = buildRoutableTools(definitions);
    expect(getRoutableTool(tools, "download_video")).toMatchObject({ effect: "mutation", autoApply: true });
    expect(AUTO_APPLY_TOOL_NAMES.has("duplicate_asset")).toBe(true);
    expect(AUTO_APPLY_TOOL_NAMES.has("extract_audio")).toBe(true);
    expect(AUTO_APPLY_TOOL_NAMES.has("extract_frame")).toBe(true);
    expect(getRoutableTool(tools, "extract_frame")).toMatchObject({
      effect: "mutation",
      autoApply: true,
    });
    expect(getRoutableTool(tools, "extract_audio")).toMatchObject({
      effect: "mutation",
      autoApply: true,
    });
    expect(getRoutableTool(tools, "duplicate_asset")).toMatchObject({
      effect: "mutation",
      autoApply: true,
    });
    expect(getRoutableTool(tools, "trim_video")?.autoApply).toBe(false);
    expect(getRoutableTool(tools, "split_video")?.autoApply).toBe(false);
    expect(getRoutableTool(tools, "post")).toMatchObject({
      effect: "mutation",
      autoApply: false,
    });
    expect(getRoutableTool(tools, "generate_video")?.autoApply).toBe(false);
    expect(getRoutableTool(tools, "chain")?.autoApply).toBe(false);
  });

  it("routes dubbing to a reviewed dub_video that chains can use, and keeps subtitles on the subtitle tools", () => {
    const tools = buildRoutableTools(definitions);
    expect(getRoutableTool(tools, "dub_video")).toMatchObject({
      category: "action",
      effect: "mutation",
      autoApply: false,
    });
    const prompt = buildChatRoutingPrompt("my-book", tools);
    expect(prompt).toContain("- For dub_video: use when the user asks to dub a video");
    expect(prompt).toContain("to translate a video's subtitles use translate_subtitles");
    expect(prompt).toContain("Never use dub_video for a subtitle, caption or transcript request");
    expect(prompt).toContain("dub_video -> dubs, status, estimated_usd");
  });

  it("rewrites stacked extract-then-replace requests onto chain", () => {
    const routed = applyStackedChainRoute({
      query: "extract audio from b2 and use it to replace the audio on the video in c4",
      tool: "extract_audio",
      params: { asset_id: "@b2" },
      message: "Extracting audio.",
      assetContext: [],
      notebookContext: {
        id: "019fcc00-0000-7000-8000-0000000000aa",
        name: "Main",
        cells: [],
      },
    });
    expect(routed.tool).toBe("chain");
    expect(routed.substituted).toBe(true);
    expect(routed.params.steps).toEqual([
      { id: "extract", tool: "extract_audio", params: { asset_id: "@b2" } },
      {
        id: "replace",
        tool: "replace_video_audio",
        params: {
          asset_id: "@c4",
          audio_asset_id: {
            $ref: { step_id: "extract", output: "audio_asset_id" },
          },
        },
      },
    ]);
    const single = applyStackedChainRoute({
      query: "extract audio from @b2",
      tool: "extract_audio",
      params: { asset_id: "@b2" },
      message: "Extracting audio.",
      assetContext: [],
    });
    expect(single.substituted).toBe(false);
    expect(single.tool).toBe("extract_audio");
  });

  it("builds a prompt from the live catalog and conversation history", () => {
    const tools = buildRoutableTools(definitions);
    const prompt = buildChatRoutingPrompt(
      "my-book",
      tools,
      "Recent conversation:\nUser: download the clip",
    );
    expect(prompt).toContain("Current book: my-book");
    expect(prompt).toContain("Available tools (arguments in parentheses;");
    expect(prompt).toContain("- download_video:");
    expect(prompt).toContain("- delete_notebook:");
    expect(prompt).toContain("Recent conversation:");
    expect(prompt).toContain("remaining/rest/remainder");
    expect(prompt).toContain('"remove the last 2s" is tail_seconds 2');
    expect(prompt).toContain("use post with to icloud");
    expect(prompt).toContain("Use to download for a download link or a manual upload");
    expect(prompt).toContain("the user picks in place or a new cell in the review");
    expect(prompt).toContain("use suggest_cuts and preserve the editing goal in instructions");
    expect(prompt).toContain("For splice_video:");
    expect(prompt).toContain('{"id","tool","params"}');
    expect(prompt).toContain("id is required and unique");
    expect(prompt).toContain("generate_audio -> asset_id");
    expect(prompt).toContain("audio_mix -> target_asset_id, layer_asset_id");
    expect(prompt).toContain("apply_sfx -> asset_id");
    expect(prompt).toContain("chain generate_audio with audio_mix");
    expect(prompt).toContain("an exploratory read will end the turn");
    expect(prompt).toContain("additional_asset_ids");
    expect(prompt).not.toContain("plan_chat_command");
    expect(prompt).not.toContain("\n- chat:");
  });

  it("preserves an explicitly shorter sound bed when correcting a status lookup", () => {
    const route = applyBackgroundAudioRoute({
      query: "please add 2-second background ambience to @d1, no music",
      tool: "list_jobs", params: {}, message: "Checking progress.",
      assetContext: [{ asset_id: "video-1", type: "video", notebook_references: ["@d1"] }],
    });
    expect(route.tool).toBe("chain");
    expect(route.params.steps).toEqual([
      {
        id: "ambience", tool: "generate_audio",
        params: { model: "elevenlabs:sound-generation", prompt: "please add 2-second background ambience, no music", options: { duration_seconds: 2 } },
      },
      { id: "mix", tool: "audio_mix", params: { target_asset_id: "video-1", layer_asset_id: { $ref: { step_id: "ambience", output: "asset_id" } }, volume: 50 } },
    ]);
  });

  it.each([
    "check the status of adding sound effects to @d1",
    "how do I add sound effects to @d1?",
    "do not add sound effects to @d1",
    "analyze @d1 for sound effects",
    "add sound effects from @a1 to @d1",
    "add sound effects to @d1 and @d2",
    "add sound effects at 5 seconds to @d1",
    "add background music and sfx to @d1",
    "add ambience using another model to @d1",
    "add ambience to @d1 and trim it",
    "add a ding sound effect to @d1",
    "add a zoom-in sound effect to @d1",
    "add zoom out sfx to @d1",
  ])("does not reinterpret a status, analysis, ambiguous or existing-media request: %s", query => {
    const input = {
      query, tool: "list_jobs", params: {}, message: "Checking progress.",
      assetContext: [
        { asset_id: "video-1", type: "video", notebook_references: ["@d1"] },
        { asset_id: "video-2", type: "video", notebook_references: ["@d2"] },
        { asset_id: "audio-1", type: "audio", notebook_references: ["@a1"] },
      ],
    };
    expect(applyBackgroundAudioRoute(input)).toEqual({ tool: input.tool, params: input.params, message: input.message, substituted: false });
  });

  it("preserves an existing sound-design chain and its reviewed settings", () => {
    const params = { action: "run", version: 1, steps: [{ id: "cue", tool: "apply_sfx", params: { timestamp: 8 } }] };
    expect(applyBackgroundAudioRoute({
      query: "add background and sfx to @d1",
      tool: "chain", params, message: "Adding timed foley.",
      assetContext: [{ asset_id: "video-1", type: "video", notebook_references: ["@d1"] }],
    })).toEqual({ tool: "chain", params, message: "Adding timed foley.", substituted: false });
  });

  it("requests JSON in the Responses API input message", () => {
    const input = buildChatRoutingUserMessage({
      query: "download the first 30 seconds",
      assetContext: [],
      imageFiles: [],
      videoFiles: [],
      scriptContents: [],
      notebookContext: null,
    });
    expect(input).toMatch(/\bJSON\b/u);
    expect(input).toContain("download the first 30 seconds");
  });

  it("keeps routed generation prompts compact and preserves notebook roles", () => {
    const prompt = buildChatRoutingPrompt("my-book", buildRoutableTools(definitions));
    expect(prompt).toContain("For every image or video generation tool");
    expect(prompt).toContain("smart Caveman style");
    expect(prompt).toContain("drop filler, hedging, pleasantries, articles");
    expect(prompt).toContain("preserve the user's language plus exact names, technical terms, negation, numbers, units, and @addresses");
    expect(prompt).toContain("scene @a5, character @a1, fluffy kitten standing");
    expect(prompt).toContain("Preserve every consumed notebook @address");
    expect(prompt).toContain("same order");
    expect(prompt).toContain("Seedance is video, Seedream is image");
    expect(prompt).toContain("generate_image with model kie:seedream/5-lite-image-to-image");
    expect(prompt).toContain("edit-target image first");
    expect(prompt).toContain("generate_video with model kie:bytedance/seedance-2-5");
    expect(prompt).toContain("When the user names Seedance 2.6 or Seedance 2.6 Flash, use kie:bytedance/seedance-2-6 or kie:bytedance/seedance-2-6-flash");
  });
});

describe("video join routing", () => {
  const clipIds = [
    "019fcc00-0000-7000-8000-000000000001",
    "019fcc00-0000-7000-8000-000000000002",
    "019fcc00-0000-7000-8000-000000000003",
    "019fcc00-0000-7000-8000-000000000004",
  ] as const;
  const notebookContext = {
    id: "019fcc00-0000-7000-8000-000000000010",
    name: "Main",
    cells: clipIds.map((artifactId, index) => ({
      address: `@a${index + 1}`,
      cellId: `019fcc00-0000-7000-8000-00000000002${index}`,
      type: "video",
      outputAsset: `@${artifactId}`,
    })),
  };

  it("reroutes a four-clip splice away from media_context arrays", () => {
    const routed = applyVideoJoinRoute({
      query: "splice together these 4 video clips",
      tool: "generate_video",
      params: {
        actor: "user",
        prompt: "splice together these 4 video clips",
        media_context: clipIds.map((artifact_id) => ({ artifact_id })),
      },
      message: "Generating video.",
      assetContext: [],
    });
    expect(routed.tool).toBe("splice_video");
    expect(routed.substituted).toBe(true);
    expect(routed.params).toEqual({
      first_asset_id: clipIds[0],
      second_asset_id: clipIds[1],
      additional_asset_ids: [clipIds[2], clipIds[3]],
      overlap: 0,
    });
  });

  it("uses notebook mention order for a concat request", () => {
    const routed = applyVideoJoinRoute({
      query: "concat @a1 @a2 @a3 @a4",
      tool: "generate_video",
      params: { prompt: "concat @a1 @a2 @a3 @a4" },
      message: "",
      assetContext: [],
      notebookContext,
    });
    expect(routed.tool).toBe("splice_video");
    expect(routed.params.first_asset_id).toBe(clipIds[0]);
    expect(routed.params.second_asset_id).toBe(clipIds[1]);
    expect(routed.params.additional_asset_ids).toEqual([clipIds[2], clipIds[3]]);
    expect(routed.message).toBe("Splicing videos.");
  });

  it("does not steal trim or splice-out requests", () => {
    const routed = applyVideoJoinRoute({
      query: "splice out the silence from @a1 and @a2",
      tool: "trim_video",
      params: { asset_id: clipIds[0] },
      message: "Applying cuts.",
      assetContext: [],
      notebookContext,
    });
    expect(routed.tool).toBe("trim_video");
    expect(routed.substituted).toBe(false);
  });
});

describe("ByteDance named-model routing", () => {
  const actorAssets = [
    { tag: "@e2", type: "image", asset_id: "img-e2", notebook_references: ["e2"] },
    { tag: "@e1", type: "video", asset_id: "vid-e1", notebook_references: ["e1"] },
    { tag: "@d1", type: "image", asset_id: "img-d1", notebook_references: ["d1"] },
    { tag: "@d2", type: "image", asset_id: "img-d2", notebook_references: ["d2"] },
    { tag: "@d3", type: "image", asset_id: "img-d3", notebook_references: ["d3"] },
  ];

  it("routes a seedance-named image actor replacement to Seedream i2i with the edit target first", () => {
    const routed = applyBytedanceNamedModelRoute({
      query: "replace the three actors in @e2 with @d1 @d2 @d3 using seedance",
      tool: "generate_video",
      params: {
        model: "kie:bytedance/seedance-2-5",
        prompt: "replace the three actors",
        refs: { video: ["@e2"], image: ["@d1", "@d2", "@d3"] },
      },
      message: "Generating video.",
      assetContext: actorAssets,
    });
    expect(routed.tool).toBe("generate_image");
    expect(routed.params).toEqual({
      model: "kie:seedream/5-lite-image-to-image",
      prompt: "replace the three actors",
      refs: { image: ["@e2", "@d1", "@d2", "@d3"] },
    });
    expect(routed.substituted).toBe(true);
    expect(routed.message).toContain("Seedream");
    expect(routed.message).toContain("Seedance is video");
  });

  it("routes a video-target seedance replacement to Seedance 2.0 r2v", () => {
    const routed = applyBytedanceNamedModelRoute({
      query: "replace the three actors in @e1 with @d1 @d2 @d3 using seedance",
      tool: "generate_image",
      params: {
        prompt: "replace the three actors",
        refs: { image: ["@e1", "@d1", "@d2", "@d3"] },
      },
      message: "Generating image.",
      assetContext: actorAssets,
    });
    expect(routed.tool).toBe("generate_video");
    expect(routed.params).toEqual({
      model: "kie:bytedance/seedance-2-5",
      prompt: "replace the three actors",
      refs: { video: ["@e1"], image: ["@d1", "@d2", "@d3"] },
      mode: "r2v",
    });
    expect(routed.substituted).toBe(false);
  });

  it.each([
    ["using seedance 2.6", undefined, "kie:bytedance/seedance-2-6", "r2v"],
    ["using Seedance 2.6 Flash", "kie:bytedance/seedance-2-5", "kie:bytedance/seedance-2-6-flash", "r2v"],
    ["using seedance-2.6 on fal", "fal:bytedance/seedance-2.6/reference-to-video", "fal:bytedance/seedance-2.6/reference-to-video", "r2v"],
    ["using Seedance 2.6 on MachGen", "machgen:Seedance-2.6", "machgen:Seedance-2.6", "r2v"],
    ["using Seedance 2.6 on WaveSpeed", "wavespeed:bytedance/seedance-2.6/video-edit", "wavespeed:bytedance/seedance-2.6/video-edit", undefined],
    ["using Seedance 2.6", "kie:bytedance/seedance-2-6-made-up", "kie:bytedance/seedance-2-6", "r2v"],
    ["using seedance", "kie:bytedance/seedance-2-6", "kie:bytedance/seedance-2-5", "r2v"],
  ])("keeps a Seedance 2.6 the user names and 2.5 for plain Seedance: %s", (ask, routedModel, model, mode) => {
    const routed = applyBytedanceNamedModelRoute({
      query: `replace the actor in @e1 with @d1 ${ask}`,
      tool: "generate_video",
      params: { prompt: "replace the actor", mode: "v2v", ...(routedModel ? { model: routedModel } : {}) },
      message: "Generating video.",
      assetContext: actorAssets,
    });
    expect(routed.params).toEqual({
      model,
      prompt: "replace the actor",
      refs: { video: ["@e1"], image: ["@d1"] },
      ...(mode ? { mode } : {}),
    });
  });

  it("maps Seedance 5.0 edit on an image target to Seedream", () => {
    const routed = applyBytedanceNamedModelRoute({
      query: "edit @e2 with Seedance 5.0 edit using @d1",
      tool: "generate_image",
      params: { prompt: "edit the actors" },
      message: "Generating image.",
      assetContext: actorAssets,
    });
    expect(routed.tool).toBe("generate_image");
    expect(routed.params.model).toBe("kie:seedream/5-lite-image-to-image");
    expect(routed.params.refs).toEqual({ image: ["@e2", "@d1"] });
  });
});

describe("dub routing", () => {
  const assetContext = [
    { asset_id: "video-a1", type: "video", notebook_references: ["@a1"] },
    { asset_id: "video-b2", type: "video", notebook_references: ["@b2"] },
    { asset_id: "video-a3", type: "video", notebook_references: ["@a3"] },
    { asset_id: "image-c1", type: "image", notebook_references: ["@c1"] },
  ];

  function plan(query: string) {
    return planDubFromQuery({ query, assetContext, notebookContext: null });
  }

  it("plans a reviewable dub of the one mentioned video with resolved languages", () => {
    expect(plan("dub @a1 into Thai")).toEqual({
      tool: "dub_video",
      params: { asset_id: "video-a1", language: ["Thai (Thailand)"] },
      message: "Dubbing into Thai (Thailand).",
      substituted: true,
    });
    expect(plan("translate @a1 to Spanish and Japanese")?.params).toEqual({
      asset_id: "video-a1",
      language: ["Spanish", "Japanese"],
    });
    expect(plan("make a Japanese version of @b2")?.params).toEqual({
      asset_id: "video-b2",
      language: ["Japanese"],
    });
    expect(plan("dub @a1 from English into Spanish")?.params.language).toEqual(["Spanish"]);
    expect(plan("dub @a1 into Chinese (Mandarin, Simplified) and thai")?.params.language)
      .toEqual(["Chinese (Mandarin, Simplified)", "Thai (Thailand)"]);
  });

  it("reads lip sync and quality from the request", () => {
    expect(plan("re-voice @a3 in German without touching the lips")?.params).toEqual({
      asset_id: "video-a3",
      language: ["German"],
      lip_sync: false,
    });
    expect(plan("dub @a1 into Korean, voice only")?.params.lip_sync).toBe(false);
    expect(plan("dub @a1 into French with the best lip sync")?.params).toEqual({
      asset_id: "video-a1",
      language: ["French"],
      quality: "precision",
    });
    expect(plan("dub @a1 into French")?.params).not.toHaveProperty("quality");
  });

  it.each([
    "translate @a1's subtitles to Thai",
    "add Thai captions to @a1",
    "translate the transcript of @a1 into Japanese",
    "how do I dub @a1 into Thai?",
    "dub @a1",
    "make a Spanish version of @c1",
    "dub @a1 and @b2 into Thai",
    "dub @a1 into Klingon",
    "dub @a1 into Swahili",
    "trim @a1 to the Thai section",
  ])("leaves subtitle, ambiguous and non-dub requests to the router: %s", (query) => {
    expect(plan(query)).toBeNull();
  });

  it("fills the lip sync and quality a routed dub left out, keeping what the model chose", () => {
    expect(applyDubRoute({
      query: "translate this video into thai and japanese, voice only",
      tool: "dub_video",
      params: { asset_id: "video-a1", language: "thai and japanese" },
      message: "",
      assetContext,
    })).toEqual({
      tool: "dub_video",
      params: { asset_id: "video-a1", language: "thai and japanese", lip_sync: false },
      message: "Dubbing video.",
      substituted: false,
    });
    expect(applyDubRoute({
      query: "dub it into thai with the best lip sync",
      tool: "dub_video",
      params: { asset_id: "video-a1", language: ["thai"], quality: "speed" },
      message: "Dubbing into Thai.",
      assetContext,
    })).toMatchObject({
      params: { asset_id: "video-a1", language: ["thai"], quality: "speed" },
      message: "Dubbing into Thai.",
    });
    const subtitles = {
      query: "translate @a1's subtitles to Thai",
      tool: "translate_subtitles",
      params: { asset_id: "video-a1", language: "th" },
      message: "Translating subtitles.",
      assetContext,
    };
    expect(applyDubRoute(subtitles)).toEqual({
      tool: subtitles.tool,
      params: subtitles.params,
      message: subtitles.message,
      substituted: false,
    });
  });
});

describe("chat timestamp parameters", () => {
  it("defines top-level timestamp fields", () => {
    expect(TIMESTAMP_PARAMS.trim_video).toEqual([
      "trim_start",
      "trim_end",
      "cut_start",
      "cut_end",
    ]);
    expect(TIMESTAMP_PARAMS).not.toHaveProperty("download_video");
    expect(TIMESTAMP_PARAMS.change_video_speed).toEqual(["start_seconds", "end_seconds"]);
  });

  it("defines nested timestamp fields", () => {
    expect(NESTED_TIMESTAMP_PARAMS.sync_video_to_audio).toEqual({
      anchors: ["video_seconds", "audio_seconds"],
    });
  });
});
