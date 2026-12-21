import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ICloudSyncStatus } from "./icloud-status.js";

export const RELAY_UPLOADED_FILE = ".videobook-icloud-uploaded";
export const RELAY_ERROR_FILE = ".videobook-icloud-error";

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

export async function readRelaySync(root: string, outboxPaths: readonly string[]): Promise<ICloudSyncStatus | null> {
  const parent = dirname(root);
  const [relayed, error] = await Promise.all([exists(join(parent, RELAY_UPLOADED_FILE)), readOptional(join(parent, RELAY_ERROR_FILE))]);
  if (!relayed && error === null) return null;
  const pending = await Promise.all(outboxPaths.map(exists));
  if (!pending.some(Boolean)) return { phase: "uploaded", error: null };
  return error?.trim() ? { phase: "error", error: error.trim() } : { phase: "uploading", error: null };
}
