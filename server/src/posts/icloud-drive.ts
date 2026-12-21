import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { Engine } from "videobook-engine";
import { freezePostOutbound, getPost, patchPostRuntime, readPostRuntime, savePostDraft } from "./post-store.js";
import type { PostICloudFile, PostPlatform, PostRuntime } from "./post-contract.js";
import { icloudFileStem, isTimeZone } from "./post-file-names.js";
import { readUbiquitousStates, summarizeUbiquitousSync, type ICloudSyncStatus } from "./icloud-status.js";
import { readRelaySync } from "./icloud-relay.js";

type ICloudRuntime = NonNullable<PostRuntime["icloud"]>;

function icloudRoot(): string {
  return process.env.VIDEOBOOK_ICLOUD_DIR || join(homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Videobook");
}

async function isDirectory(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : -1;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function icloudUnavailableReason(root = icloudRoot()): Promise<string | null> {
  if (process.platform !== "darwin" && !process.env.VIDEOBOOK_ICLOUD_DIR) return "Saving to iCloud needs the Videobook server running on a Mac.";
  if (!await isDirectory(dirname(root))) return "iCloud Drive is not set up on this Mac. Turn on iCloud Drive in System Settings.";
  return null;
}

function insideIcloudRoot(root: string, relativePath: string): string {
  const rootResolved = resolve(root);
  const target = resolve(rootResolved, relativePath);
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) throw new Error("iCloud path is outside the Videobook folder.");
  return target;
}

function recordedFiles(icloud: ICloudRuntime | undefined): PostICloudFile[] {
  return [icloud?.video, icloud?.caption].filter((file): file is PostICloudFile => Boolean(file));
}

export async function postIcloudSyncStatus(engine: Engine, id: string): Promise<ICloudSyncStatus> {
  const files = recordedFiles(getPost(engine, id).runtime.icloud);
  if (files.length === 0) return { phase: "not-icloud", error: null };
  const root = icloudRoot();
  const paths = files.map((file) => insideIcloudRoot(root, file.path));
  const relayed = await readRelaySync(root, paths);
  if (relayed) return relayed;
  return summarizeUbiquitousSync(await readUbiquitousStates(paths));
}

export async function icloudStatus() {
  const root = icloudRoot();
  const reason = await icloudUnavailableReason(root);
  const state = reason ? null : (await readUbiquitousStates([root]))?.[0] ?? null;
  return { available: !reason, root, shared: state?.ubiquitous ? state.shared : null, role: state?.ubiquitous ? state.role : null, reason };
}

async function placeFile(target: string, bytes: Buffer): Promise<void> {
  const stagingDir = join(homedir(), "Library/Caches/videobook/icloud-staging");
  await mkdir(stagingDir, { recursive: true });
  const staging = join(stagingDir, randomUUID());
  await writeFile(staging, bytes);
  try {
    await rename(staging, target);
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EXDEV")) throw error;
    const partial = join(dirname(target), `.${basename(target)}.videobook-partial`);
    await copyFile(staging, partial);
    await rename(partial, target);
  } finally {
    await rm(staging, { force: true });
  }
}

async function deliverFile(root: string, path: string, bytes: Buffer, recorded: PostICloudFile | undefined): Promise<PostICloudFile> {
  const file = { path, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  const target = join(root, path);
  const existing = await fileSize(target);
  if (existing !== null) {
    if (recorded && recorded.path === file.path && recorded.sha256 === file.sha256 && recorded.size === file.size && existing === file.size) return recorded;
    throw new Error(`iCloud Drive › Videobook already has a different ${path}.`);
  }
  await placeFile(target, bytes);
  return file;
}

function stemOf(path: string): string {
  return path.slice(0, path.length - extname(path).length);
}

async function savedStem(root: string, icloud: ICloudRuntime | undefined): Promise<string | null> {
  const files = recordedFiles(icloud);
  if (files.length === 0 || files.some((file) => file.path.includes("/"))) return null;
  const sizes = await Promise.all(files.map((file) => fileSize(join(root, file.path))));
  return files.every((file, index) => sizes[index] === file.size) ? stemOf(files[0]!.path) : null;
}

async function stemIsFree(root: string, stem: string, extension: string): Promise<boolean> {
  const sizes = await Promise.all([fileSize(join(root, `${stem}${extension}`)), fileSize(join(root, `${stem}.txt`))]);
  return sizes.every((size) => size === null);
}

async function freeStem(root: string, base: string, extension: string): Promise<string> {
  let copy = 1;
  while (!await stemIsFree(root, copy === 1 ? base : `${base} ${copy}`, extension)) copy += 1;
  return copy === 1 ? base : `${base} ${copy}`;
}

export async function savePostToICloud(engine: Engine, id: string, options: { caption?: string; platform?: PostPlatform; timeZone?: string } = {}) {
  if (["posting", "needs_reconciliation", "scheduled"].includes(getPost(engine, id).runtime.status)) throw new Error("Resolve or cancel the current publication before saving to iCloud");
  if (options.timeZone && !isTimeZone(options.timeZone)) throw new Error(`Unknown time zone: ${options.timeZone}`);
  const root = icloudRoot();
  const unavailable = await icloudUnavailableReason(root);
  if (unavailable) throw new Error(unavailable);
  const post = await savePostDraft(engine, id, { caption: options.caption, platform: options.platform });
  const outbound = await freezePostOutbound(engine, id);
  const media = await engine.files.readAtRevision(outbound.artifactId, outbound.filename, outbound.revision);
  if (!media.ok) throw new Error(media.error.message);
  const extension = extname(outbound.filename);
  await mkdir(root, { recursive: true });
  const reused = await savedStem(root, post.runtime.icloud);
  const stem = reused ?? await freeStem(root, icloudFileStem(engine.book.get().name, new Date(), options.timeZone), extension);
  const state: ICloudRuntime = reused ? { video: post.runtime.icloud?.video, caption: post.runtime.icloud?.caption } : {};
  patchPostRuntime(engine, id, { status: post.runtime.url ? post.runtime.status : "uploading", error: null, icloud: state });
  try {
    const files = [["video", `${stem}${extension}`, media.value], ["caption", `${stem}.txt`, Buffer.from(outbound.caption)]] as const;
    for (const [name, path, bytes] of files) {
      const delivered = await deliverFile(root, path, bytes, state[name]);
      state[name] = delivered;
      patchPostRuntime(engine, id, { icloud: { ...readPostRuntime(engine, id).icloud, [name]: delivered } });
    }
    patchPostRuntime(engine, id, { status: post.runtime.url ? post.runtime.status : "ready", error: null, icloud: { ...readPostRuntime(engine, id).icloud, completedAt: new Date().toISOString() } });
    return getPost(engine, id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Saving to iCloud failed";
    patchPostRuntime(engine, id, { status: post.runtime.url ? post.runtime.status : "failed", error: message });
    throw new Error(message);
  }
}
