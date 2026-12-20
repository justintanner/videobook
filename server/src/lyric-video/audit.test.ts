import { describe, expect, it } from "vitest";
import type { BoardAudit, BoardGateName, BoardSourceInfo } from "./audit.js";
import { auditBoard, boardSourceIds } from "./audit.js";
import type { BoardDocument, BoardShot } from "./model.js";
import { demoAnalysis } from "./test-analysis.js";

const SONG_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const VIDEO_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60";
const IMAGE_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61";
const AUDIO_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a62";

const SOURCES = new Map<string, BoardSourceInfo>([
  [VIDEO_ID, { kind: "video", duration: 10 }],
  [IMAGE_ID, { kind: "image" }],
  [AUDIO_ID, { kind: "audio", duration: 8 }],
]);

type Defect = (shots: BoardShot[]) => void;

function correctedBoard(): BoardDocument {
  return {
    version: 1,
    songArtifactId: SONG_ID,
    fps: 24,
    size: { width: 640, height: 360 },
    look: { accent: "#D97757" },
    shots: [
      {
        id: "s001", t0: 0, t1: 3, section: "intro", lines: [0], framing: "MS",
        type: [{ line: 0, mode: "coverline", text: "Hello slop world." }],
        devices: [{ kind: "callout", line: 0, params: { word: "world", rows: ["a greeting"] } }],
        source: { kind: "video", segments: [{ at: 0, artifactId: VIDEO_ID, inSeconds: 2 }] },
      },
      {
        id: "s002", t0: 3, t1: 6, section: "verse1", lines: [1],
        type: [{ line: 1, mode: "masthead" }],
        devices: [{ kind: "counter", params: { rows: ["TEXT"] } }, { kind: "cam.punch", params: { amp: 0.02 } }],
        source: { kind: "image", artifactId: IMAGE_ID },
      },
      { id: "s003", t0: 6, t1: 8, section: "chorus", lines: [], type: [], devices: [], source: { kind: "none" } },
    ],
  };
}

function shot(shots: BoardShot[], id: string): BoardShot {
  return shots.find((s) => s.id === id)!;
}

const DEFECTS: Record<BoardGateName, { defect: Defect; shots: string[] }> = {
  tile: { defect: (shots) => { shot(shots, "s002").t0 = 3.5; }, shots: ["s001", "s002"] },
  cuts: { defect: (shots) => { shot(shots, "s002").t1 = 6.05; shot(shots, "s003").t0 = 6.05; }, shots: ["s003"] },
  words_typed: { defect: (shots) => { shot(shots, "s002").type = []; }, shots: ["s002"] },
  graphics: { defect: (shots) => { shot(shots, "s001").devices = []; }, shots: ["s001"] },
  todo: { defect: (shots) => { shot(shots, "s003").notes = "TODO: pick the closing picture"; }, shots: ["s003"] },
  sources: {
    defect: (shots) => { shot(shots, "s001").source = { kind: "video", segments: [{ at: 0, artifactId: VIDEO_ID, inSeconds: 8 }] }; },
    shots: ["s001"],
  },
};

function audit(board: BoardDocument, banned: string[] = []): BoardAudit {
  return auditBoard(board, demoAnalysis(), { resolveSource: (id) => SOURCES.get(id) ?? null, banned });
}

function failing(result: BoardAudit): Record<string, string[]> {
  return Object.fromEntries(result.gates.filter((g) => !g.ok).map((g) => [g.gate, g.shots]));
}

function withShots(change: Defect): BoardDocument {
  const board = correctedBoard();
  change(board.shots);
  return board;
}

describe("auditBoard", () => {
  it("passes the corrected board with no warnings", () => {
    const result = audit(correctedBoard());
    expect(result).toMatchObject({ ok: true, warnings: [] });
    expect(result.gates.map((g) => g.gate)).toEqual(["tile", "cuts", "words_typed", "graphics", "todo", "sources"]);
  });

  it.each(Object.entries(DEFECTS))("fails only the %s gate and names its shots when that defect is alone", (name, { defect, shots }) => {
    const result = audit(withShots(defect));
    expect(result.ok).toBe(false);
    expect(failing(result)).toEqual({ [name]: shots });
    const gate = result.gates.find((g) => g.gate === name)!;
    expect(gate.issues.every((i) => i.problem.length > 0 && i.fix.length > 0 && !i.fix.includes("\n"))).toBe(true);
  });

  it("fails exactly the six gates for a board with all six defects", () => {
    const result = audit(withShots((shots) => Object.values(DEFECTS).forEach(({ defect }) => defect(shots))));
    expect(failing(result)).toEqual(Object.fromEntries(Object.entries(DEFECTS).map(([name, { shots }]) => [name, shots])));
  });

  it("explains what is wrong and how to fix it", () => {
    const result = audit(withShots((shots) => Object.values(DEFECTS).forEach(({ defect }) => defect(shots))));
    const issues = Object.fromEntries(result.gates.map((g) => [g.gate, g.issues[0]]));
    expect(issues.tile).toMatchObject({ problem: "gap from 3.000 to 3.500 between s001 and s002", fix: "end s001 at 3.500 or start s002 at 3.000" });
    expect(issues.cuts).toMatchObject({ problem: "s003 cuts in at 6.050, 0.050 s off the beat grid", fix: "move the cut to the beat at 6.000: set s003 t0 and s002 t1 to 6.000" });
    expect(issues.words_typed?.problem).toContain("line 1: 3 sung word(s) start in s002");
    expect(issues.graphics).toMatchObject({ problem: 'line 0 ("Hello slop world.") has no explaining graphic' });
    expect(issues.todo).toMatchObject({ problem: "s003.notes still holds a TODO marker" });
    expect(issues.sources).toMatchObject({
      problem: "s001 segment 0 needs 3.000 s from 8.000, past the end of its 10.000 s video",
      fix: "set inSeconds to at most 7.000",
    });
  });

  it("reports duplicate ids, order, the song's edges and empty shots", () => {
    const result = audit(withShots((shots) => {
      shots.reverse();
      shot(shots, "s003").t1 = 7.5;
      shot(shots, "s001").t0 = 0.5;
      shot(shots, "s001").t1 = 0.5;
      shot(shots, "s002").id = "s003";
    }));
    const problems = result.gates.find((g) => g.gate === "tile")!.issues.map((i) => i.problem);
    expect(problems).toEqual(expect.arrayContaining([
      "two shots have the id s003",
      "the shots are not in time order",
      "s001 starts at 0.500, not at 0",
      "s003 ends at 7.500, not at the song's end 8.000",
      "s001 is empty or reversed (0.500 to 0.500)",
    ]));
    expect(audit({ ...correctedBoard(), shots: [] }).gates.find((g) => g.gate === "tile")!.issues[0]!.problem).toBe("the board has no shots");
  });

  it("checks every source against the artifact it names", () => {
    const result = audit(withShots((shots) => {
      shot(shots, "s001").source = {
        kind: "video",
        segments: [{ at: 0.5, artifactId: VIDEO_ID, inSeconds: 0 }, { at: 1.5, artifactId: AUDIO_ID, inSeconds: 0 }, { at: 1.0, artifactId: VIDEO_ID, inSeconds: 0 }],
      };
      shot(shots, "s002").source = { kind: "image", artifactId: VIDEO_ID };
      delete shot(shots, "s003").source;
    }));
    expect(result.gates.find((g) => g.gate === "sources")!.issues.map((i) => i.problem)).toEqual([
      "s001 source starts at 0.500, not at the shot's start 0.000",
      "s001 segment 1 at 1.500 does not ascend inside the shot (0.000 to 3.000)",
      `s002 names a video asset as its image`,
      "s003 has no source",
    ]);
    const missing = audit(withShots((shots) => {
      shot(shots, "s001").source = { kind: "video", segments: [{ at: 0, artifactId: IMAGE_ID, inSeconds: 0 }, { at: 1, artifactId: "gone", inSeconds: 0 }, { at: 2, artifactId: VIDEO_ID, inSeconds: 9.5 }] };
    }));
    expect(missing.gates.find((g) => g.gate === "sources")!.issues.map((i) => i.problem)).toEqual([
      "s001 segment 0 names a image asset, not a video",
      "s001 segment 1 names gone, which does not exist",
      "s001 segment 2 needs 1.000 s from 9.500, past the end of its 10.000 s video",
    ]);
  });

  it("asks for a probe when a video's length is unknown", () => {
    const result = auditBoard(correctedBoard(), demoAnalysis(), { resolveSource: (id) => (id === VIDEO_ID ? { kind: "video" } : SOURCES.get(id) ?? null) });
    expect(result.gates.find((g) => g.gate === "sources")!.issues.map((i) => i.fix)).toEqual(["probe the video, or pick another one"]);
  });

  it("counts a code-drawn shot as a line's graphic but never a camera move", () => {
    const cameraOnly = audit(withShots((shots) => { shot(shots, "s001").devices = [{ kind: "cam.shake" }]; }));
    expect(failing(cameraOnly)).toEqual({ graphics: ["s001"] });
    const codeDrawn = audit(withShots((shots) => {
      shot(shots, "s001").devices = [];
      shot(shots, "s001").source = { kind: "none" };
    }));
    expect(codeDrawn.ok).toBe(true);
  });

  it("lets one untagged graphic serve one line only, the earliest line first", () => {
    const result = audit(withShots((shots) => {
      shot(shots, "s001").devices = [];
      shot(shots, "s002").type = [{ line: 0 }, { line: 1 }];
    }));
    expect(failing(result)).toEqual({ graphics: ["s002"] });
    expect(result.gates.find((g) => g.gate === "graphics")!.issues[0]!.problem).toBe('line 1 ("Render every word!") has no explaining graphic');
  });

  it("flags placeholders from hints but keeps device text such as TEXT", () => {
    const result = audit(withShots((shots) => {
      shot(shots, "s001").framing = "<ECU|CU|MS>";
      shot(shots, "s002").devices = [{ kind: "counter", params: { rows: ["…"] } }];
      shot(shots, "s003").camera = "PLACE";
    }));
    expect(result.gates.find((g) => g.gate === "todo")!.issues.map((i) => i.problem)).toEqual([
      "s001.framing '<ECU|CU|MS>' is a placeholder from a hint",
      "s002.devices[0].params.rows[0] '…' is only dots",
      "s003.camera 'PLACE' is a placeholder word",
    ]);
  });

  it("warns about the lead's share of the screen and banned words without failing", () => {
    const over = audit(withShots((shots) => shots.forEach((s) => { s.lead_on_screen = true; })));
    expect(over).toMatchObject({ ok: true, warnings: ["lead on screen 100%, over 85%: leave room for inserts and graphics"] });
    const under = audit(withShots((shots) => { shot(shots, "s003").lead_on_screen = true; }));
    expect(under.warnings).toEqual(["lead on screen 25%, under 70%: put the lead in more shots"]);
    const banned = audit(correctedBoard(), ["greeting"]);
    expect(banned).toMatchObject({ ok: true, warnings: ["s001.devices[0].params.rows[0]: banned word 'greeting'"] });
  });

  it("lists each source artifact once", () => {
    const board = withShots((shots) => { shot(shots, "s003").source = { kind: "video", segments: [{ at: 6, artifactId: VIDEO_ID, inSeconds: 0 }] }; });
    expect(boardSourceIds(board)).toEqual([VIDEO_ID, IMAGE_ID]);
  });
});
