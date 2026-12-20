import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LYRIC_ENGINE_DIR, vendoredEngineDrift } from "./vendored-engine.js";

const CLAUDIA_COMMIT = "56dabc8534071cdddc701dca84246db2f094388b";

describe("vendored lyric engine", () => {
  const copies: string[] = [];

  afterEach(async () => {
    await Promise.all(copies.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function copyEngine(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "videobook-lyric-engine-"));
    copies.push(dir);
    await cp(LYRIC_ENGINE_DIR, dir, { recursive: true });
    return dir;
  }

  it("matches VENDORED.json at the pinned Claudia commit", async () => {
    expect(await vendoredEngineDrift()).toEqual({ commit: CLAUDIA_COMMIT, changed: [], missing: [], extra: [] });
  });

  it("names an edited, a removed and an added file", async () => {
    const dir = await copyEngine();
    await appendFile(join(dir, "src", "core.js"), "\n");
    await rm(join(dir, "fonts", "licenses", "Geist-OFL.txt"));
    await writeFile(join(dir, "src", "extra.js"), "window.EXTRA = 1;\n");
    expect(await vendoredEngineDrift(dir)).toEqual({
      commit: CLAUDIA_COMMIT,
      changed: ["src/core.js"],
      missing: ["fonts/licenses/Geist-OFL.txt"],
      extra: ["src/extra.js"],
    });
  });
});
