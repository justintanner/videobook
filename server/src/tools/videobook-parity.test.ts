import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createEngine } from "videobook-engine";

import { getAllToolDefs } from "./index.js";

describe("Videobook MCP parity", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("registers unique canonical and notebook-native tools", async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-parity-"));
    const fs = createEngine({ durableWrites: false, rootDir: root, initialBookName: "parity" });
    const tools = getAllToolDefs(fs);
    const names = tools.map((definition) => definition.name);
    const bookId = fs.book.get().bookId;
    fs.close();

    const createCell = tools.find(tool => tool.name === "create_notebook_cell")!;
    const acceptsCell = (type: string) => z.object(createCell.schema).safeParse({
      book_id: bookId, notebook_id: bookId, cell: { type, slot: { row: 0, column: 0 } },
    }).success;
    expect(acceptsCell("image")).toBe(true);
    expect(acceptsCell("goal")).toBe(false);
    expect(names).not.toContain("video_goal");
    expect(names).toHaveLength(206);
    expect(new Set(names).size).toBe(206);
    expect(names).toEqual(
      expect.arrayContaining([
        "edit_video",
        "dub_video",
        "post",
        "list_posts",
        "service_status",
        "connect_service",
        "draft_post_copy",
        "caption_video",
        "list_books",
        "list_workspace_actions",
        "edit_asset_tag",
        "suggest_asset_tags",
        "backfill_asset_tags",
        "retag_asset",
        "configure_asset_tagging",
        "create_book",
        "get_book",
        "get_book_usage",
        "list_notebooks",
        "create_notebook",
        "get_notebook",
        "create_notebook_cell",
        "update_notebook_cell",
        "relayout_notebook",
        "delete_notebook",
        "run_notebook",
        "list_jobs",
        "repair_library_search_indexes",
        "cancel_job",
        "retry_job",
        "list_cell_generations",
        "chain",
        "create_entity",
        "list_entities",
        "get_entity",
        "update_entity",
        "delete_entity",
        "storage_status",
        "storage_sync",
        "list_book_actions",
        "get_history_action",
        "get_image_subject_map",
        "analyze_image_subjects",
        "edit_image_subjects",
        "list_image_edit_models",
        "analyze_video",
        "export_transcript_srt",
        "generate_image",
        "generate_video",
        "generate_audio",
        "list_generation_models",
      ]),
    );
  });
});
