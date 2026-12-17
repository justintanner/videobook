import { describe, expect, it } from "vitest";
import { planContactSheet, sheetTimeLabel, type ContactSheetSource } from "./contact-sheet.js";

const PORTRAIT: ContactSheetSource = { durationSeconds: 15, fps: 24, width: 720, height: 1280 };
const WIDE: ContactSheetSource = { durationSeconds: 10, fps: 30, width: 1920, height: 1080 };

describe("planContactSheet", () => {
  it("spreads 24 frames over the whole clip by default, ending on the last frame", () => {
    const plan = planContactSheet({}, PORTRAIT);
    expect(plan.times).toHaveLength(24);
    expect(plan.times[0]).toBe(0);
    expect(plan.times.at(-1)).toBeCloseTo(359 / 24, 3);
    expect(plan.columns).toBe(8);
    expect(plan.tileHeight / plan.tileWidth).toBeCloseTo(1280 / 720, 1);
  });

  it("steps by interval from a start snapped to a frame, and names frame times", () => {
    const plan = planContactSheet({ start: 7.51, end: 9.5, interval: 1 / 12 }, PORTRAIT);
    expect(plan.startSeconds).toBeCloseTo(7.5, 6);
    expect(plan.times.slice(0, 4)).toEqual([7.5, 7.583, 7.667, 7.75]);
    expect(plan.frameOffsets.slice(0, 4)).toEqual([0, 2, 4, 6]);
    expect(plan.times).toHaveLength(25);
    expect(plan.times.at(-1)).toBe(9.5);
    expect(plan.times.every((seconds) => Math.abs(seconds * 24 - Math.round(seconds * 24)) < 0.02)).toBe(true);
  });

  it("never steps finer than the clip's frames", () => {
    const fine = planContactSheet({ start: 1, end: 1.25, interval: 0.001 }, PORTRAIT);
    expect(fine.intervalSeconds).toBeCloseTo(1 / 24, 6);
    expect(fine.times).toEqual([1, 1.042, 1.083, 1.125, 1.167, 1.208, 1.25]);
    const many = planContactSheet({ start: 2, end: 2.2, count: 50 }, PORTRAIT);
    expect(many.times).toEqual([2, 2.042, 2.083, 2.125, 2.167]);
  });

  it("gives one frame its own larger picture, and wide clips five in a row", () => {
    const single = planContactSheet({ start: 4.4, count: 1 }, PORTRAIT);
    expect(single.times).toEqual([4.375]);
    expect(single.columns).toBe(1);
    expect(single.tileWidth).toBe(540);
    const wide = planContactSheet({ count: 10 }, WIDE);
    expect(wide.columns).toBe(5);
    expect(wide.tileWidth).toBe(360);
    expect(wide.tileHeight).toBe(202);
  });

  it("honours columns and tile_width", () => {
    const plan = planContactSheet({ count: 6, columns: 3, tile_width: 201 }, PORTRAIT);
    expect(plan.columns).toBe(3);
    expect(plan.tileWidth).toBe(202);
  });

  it.each([
    [{ interval: 0.5, count: 4 }, "Give interval or count, not both"],
    [{ start: 20 }, "the clip's last frame is at 14.958 s"],
    [{ start: 3, end: 2 }, "end (2 s) must be after start (3 s)"],
    [{ start: -1 }, "start must be 0 or more"],
    [{ interval: 0.05 }, "a sheet holds up to 120"],
    [{ count: 0 }, "count must be a whole number from 1 to 120"],
    [{ interval: 0 }, "interval must be greater than 0"],
    [{ count: 120, columns: 1, tile_width: 600 }, "taller than 8192 pixels"],
    [{ tile_width: 50 }, "tile_width must be from 96 to 1280"],
  ])("rejects %j with a message that says what to change", (request, message) => {
    expect(() => planContactSheet(request, PORTRAIT)).toThrow(message);
  });

  it("labels times with two decimals", () => {
    expect(sheetTimeLabel(7.5)).toBe("7.50");
    expect(sheetTimeLabel(12.345)).toBe("12.35");
  });
});
