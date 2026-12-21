import { describe, expect, it } from "vitest";
import { applyBoardEdits, boardEditSchema } from "./board-patch.js";
import type { BoardDocument } from "./model.js";
import { demoBoard } from "./test-analysis.js";

function board(): BoardDocument {
  return demoBoard({ width: 360, height: 640 }, 24);
}

describe("applyBoardEdits", () => {
  it("sets shot fields in order, removes a field set to null and leaves the input untouched", () => {
    const input = board();
    const result = applyBoardEdits(input, [
      { op: "set_shot", shot: "s001", fields: { camera: "static", notes: "hold on the face" } },
      { op: "set_shot", shot: "s001", fields: { notes: null, framing: "close" } },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.shots[0]).toMatchObject({ id: "s001", camera: "static", framing: "close" });
    expect(result.document.shots[0]).not.toHaveProperty("notes");
    expect(input.shots[0]!.camera).toBe("slow push");
  });

  it("sets a source and adds, replaces and removes devices", () => {
    const result = applyBoardEdits(board(), [
      { op: "set_source", shot: "s002", source: { kind: "video", segments: [{ at: 3, artifactId: "clip", inSeconds: 1.5 }] } },
      { op: "add_device", shot: "s003", device: { kind: "stamp", line: 1 } },
      { op: "add_device", shot: "s003", device: { kind: "tag" }, index: 0 },
      { op: "replace_device", shot: "s003", index: 2, device: { kind: "meter" } },
      { op: "remove_device", shot: "s003", index: 1 },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.shots[1]!.source).toEqual({ kind: "video", segments: [{ at: 3, artifactId: "clip", inSeconds: 1.5 }] });
    expect(result.document.shots[2]!.devices).toEqual([{ kind: "tag" }, { kind: "meter" }]);
  });

  it("refuses an unknown shot, a changed id, a missing device and a value the board schema rejects", () => {
    expect(applyBoardEdits(board(), [{ op: "set_shot", shot: "s009", fields: { camera: "static" } }]))
      .toEqual({ ok: false, message: "edit 0: there is no shot s009" });
    expect(applyBoardEdits(board(), [{ op: "set_shot", shot: "s001", fields: { id: "s000" } }]))
      .toEqual({ ok: false, message: "edit 0: set_shot cannot change id; use set_source for a source" });
    expect(applyBoardEdits(board(), [{ op: "remove_device", shot: "s001", index: 0 }]))
      .toEqual({ ok: false, message: "edit 0: shot s001 has 0 device(s), so there is no device 0" });

    const negative = applyBoardEdits(board(), [{ op: "set_shot", shot: "s002", fields: { t0: -1 } }]);
    expect(negative.ok).toBe(false);
    expect(!negative.ok && negative.message).toContain("shots[1].t0");
    const badSource = applyBoardEdits(board(), [{ op: "set_source", shot: "s002", source: { kind: "image" } }]);
    expect(badSource.ok).toBe(false);
    expect(!badSource.ok && badSource.message).toContain("artifactId");
  });

  it("parses edits by op and rejects unknown keys", () => {
    expect(boardEditSchema.safeParse({ op: "remove_device", shot: "s001", index: 0 }).success).toBe(true);
    expect(boardEditSchema.safeParse({ op: "remove_device", shot: "s001", index: 0, extra: 1 }).success).toBe(false);
    expect(boardEditSchema.safeParse({ op: "rename_shot", shot: "s001" }).success).toBe(false);
  });
});
