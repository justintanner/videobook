import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const LYRIC_ENGINE_DIR = fileURLToPath(new URL("../remotion/public/lyric-engine", import.meta.url));
const MANIFEST = "VENDORED.json";

export interface VendoredManifest {
  repository: string;
  commit: string;
  files: Record<string, string>;
}

export interface VendoredDrift {
  commit: string;
  changed: string[];
  missing: string[];
  extra: string[];
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : Promise.resolve([path]);
  }));
  return nested.flat();
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function readManifest(dir: string): Promise<VendoredManifest> {
  return JSON.parse(await readFile(join(dir, MANIFEST), "utf8")) as VendoredManifest;
}

export async function vendoredEngineCommit(dir: string = LYRIC_ENGINE_DIR): Promise<string> {
  return (await readManifest(dir)).commit;
}

export async function vendoredEngineDrift(dir: string = LYRIC_ENGINE_DIR): Promise<VendoredDrift> {
  const manifest = await readManifest(dir);
  const present = (await listFiles(dir)).map((path) => relative(dir, path).split(sep).join("/")).filter((path) => path !== MANIFEST);
  const expected = Object.keys(manifest.files);
  const missing = expected.filter((file) => !present.includes(file)).sort();
  const extra = present.filter((file) => !(file in manifest.files)).sort();
  const shared = expected.filter((file) => present.includes(file));
  const hashes = await Promise.all(shared.map(async (file) => [file, await sha256(join(dir, file))] as const));
  const changed = hashes.filter(([file, hash]) => manifest.files[file] !== hash).map(([file]) => file).sort();
  return { commit: manifest.commit, changed, missing, extra };
}
