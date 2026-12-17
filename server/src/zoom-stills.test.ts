import { describe, expect, it } from "vitest";
import { createZoomPlan } from "./zoom.js";
import { zoomStillLayout, zoomStillRows } from "./zoom-stills.js";

const FPS = 24;

describe("zoomStillRows", () => {
  it("takes stills at the start, middle and end of each hold, in time order", () => {
    const plan = createZoomPlan({
      sourceDuration: 15,
      sourceFps: FPS,
      zooms: [
        { start_seconds: 7.9, end_seconds: 9.5, scale: 1.25, focus_x: 0.5, focus_y: 0.47 },
        { start_seconds: 1.35, end_seconds: 3, scale: 1.6, focus_x: 0.35, focus_y: 0.46, ramp_in_seconds: 0.35, ramp_out_seconds: 0.35 },
      ],
    });
    const [first, second] = zoomStillRows(plan);
    expect(first!.index).toBe(1);
    expect(second!.index).toBe(0);
    expect(first!.holdStartSeconds).toBeCloseTo(41 / FPS, 5);
    expect(first!.holdEndSeconds).toBeCloseTo(63 / FPS, 5);
    expect(first!.stills.map((still) => still.seconds)).toEqual([first!.holdStartSeconds, first!.middleSeconds, first!.holdEndSeconds]);
    expect(first!.visible.width).toBeCloseTo(1 / 1.6, 6);
    expect(first!.visible.x).toBeCloseTo(0.35 * (1 - 1 / 1.6), 6);
    expect(first!.visible.y).toBeCloseTo(0.46 * (1 - 1 / 1.6), 6);
    expect(first!.stills.every((still) => still.window.scale === 1.6)).toBe(true);
    expect(second!.visible.scale).toBe(1.25);
  });

  it("holds to the last frame when a zoom has no end", () => {
    const plan = createZoomPlan({ sourceDuration: 4, sourceFps: FPS, zooms: [{ start_seconds: 3, scale: 2 }] });
    const [row] = zoomStillRows(plan);
    expect(row!.holdEndSeconds).toBeCloseTo(95 / FPS, 4);
    expect(row!.stills.at(-1)!.window.scale).toBe(2);
  });

  it("shows the peak of a zoom too short to hold", () => {
    const plan = createZoomPlan({ sourceDuration: 4, sourceFps: FPS, zooms: [{ start_seconds: 1, end_seconds: 1.25, scale: 2, ramp_in_seconds: 1, ramp_out_seconds: 1 }] });
    const [row] = zoomStillRows(plan);
    expect(row!.holdEndSeconds).toBeGreaterThanOrEqual(row!.holdStartSeconds);
    expect(row!.visible.scale).toBeGreaterThan(1.5);
  });
});

describe("zoomStillLayout", () => {
  it("keeps the frame's shape and shrinks the pictures as zooms are added", () => {
    const one = zoomStillLayout(1, 720, 1280);
    expect(one).toEqual({ columns: 4, tileWidth: 320, tileHeight: 568 });
    const eight = zoomStillLayout(8, 720, 1280);
    expect(eight.tileWidth).toBeLessThan(one.tileWidth);
    expect(8 * (eight.tileHeight + 4) + 4).toBeLessThanOrEqual(2400);
    expect(zoomStillLayout(8, 1920, 1080).tileWidth).toBe(320);
  });
});
