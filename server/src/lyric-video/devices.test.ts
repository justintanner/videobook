import { describe, expect, it } from "vitest";
import { parseDeviceCatalogue } from "./devices.js";

const STAMP = {
  kind: "stamp",
  aliases: ["slap", "rubber.stamp"],
  role: "hero",
  keys: "WBHFT",
  defaults: { text: "APPROVED", sub: "", size: 74, rot: -0.14 },
  doc: "A rubber stamp slammed on the beat.",
  example: { kind: "stamp", anchor: { slot: "center" }, key: "W", params: { text: "FILED" } },
};

const WHIP = { kind: "cam.whip", aliases: ["camera.whip"], role: "camera", keys: "BHFW", defaults: {}, doc: null, example: null };

describe("parseDeviceCatalogue", () => {
  it("lists the engine's registry by kind, with its aliases, role, timing keys, params and example", () => {
    expect(parseDeviceCatalogue([STAMP, WHIP])).toEqual([
      { kind: "cam.whip", aliases: ["camera.whip"], role: "camera", timing_keys: ["B", "H", "F", "W"], params: {}, example: null, doc: null },
      {
        kind: "stamp",
        aliases: ["rubber.stamp", "slap"],
        role: "hero",
        timing_keys: ["W", "B", "H", "F", "T"],
        params: STAMP.defaults,
        example: STAMP.example,
        doc: STAMP.doc,
      },
    ]);
  });

  it("refuses a registry it cannot read or one with no devices", () => {
    expect(() => parseDeviceCatalogue(undefined)).toThrow("device registry this server cannot read");
    expect(() => parseDeviceCatalogue([{ ...STAMP, keys: 5 }])).toThrow("device registry this server cannot read");
    expect(() => parseDeviceCatalogue([])).toThrow("no devices registered");
  });
});
