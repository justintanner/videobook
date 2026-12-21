import { describe, expect, it } from "vitest";
import { frameChunks } from "./frames.js";

describe("lyric video frame chunks", () => {
  it("splits a whole render into chunks of the chunk size", () => {
    expect(frameChunks(Array.from({ length: 10 }, (_, frame) => frame), 4)).toEqual([[0, 3], [4, 7], [8, 9]]);
  });

  it("draws only the frames asked for, a chunk never spanning a gap", () => {
    expect(frameChunks([3, 5, 6, 7, 8, 9, 10, 20], 3)).toEqual([[3, 3], [5, 7], [8, 10], [20, 20]]);
  });

  it("has no chunk when no frame is missing", () => {
    expect(frameChunks([], 240)).toEqual([]);
  });
});
