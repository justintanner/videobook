import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";
import type { EngineAnalysis } from "./export.js";
import { renderLyricTimes } from "./frames.js";
import type { BoardDocument } from "./model.js";
import { withStagedLyricProject } from "./stage.js";
import { vendoredEngineCommit } from "./vendored-engine.js";

const BOOT_SIZE = { width: 360, height: 640, fps: 30 } as const;

const registeredDeviceSchema = z.object({
  kind: z.string().min(1),
  aliases: z.array(z.string()),
  role: z.string(),
  keys: z.string(),
  defaults: z.record(z.string(), z.unknown()),
  doc: z.string().nullable(),
  example: z.record(z.string(), z.unknown()).nullable(),
});

export interface EngineDevice {
  kind: string;
  aliases: string[];
  role: string;
  timing_keys: string[];
  params: Record<string, unknown>;
  example: Record<string, unknown> | null;
  doc: string | null;
}

export interface DeviceCatalogue {
  vendored_commit: string;
  kinds: EngineDevice[];
}

const BOOT_BOARD: BoardDocument = {
  version: 1,
  songArtifactId: "device-catalogue",
  fps: BOOT_SIZE.fps,
  size: { width: BOOT_SIZE.width, height: BOOT_SIZE.height },
  look: {},
  shots: [{ id: "s001", t0: 0, t1: 1, source: { kind: "none" } }],
};

const BOOT_ANALYSIS: EngineAnalysis = {
  beats: { duration: 1, beats: [0, 0.5], downbeats: [0], sections: [{ name: "intro", t0: 0, t1: 1 }] },
  words: { words: [], lines: [] },
};

const ready = new Map<string, DeviceCatalogue>();
const booting = new Map<string, Promise<DeviceCatalogue>>();

export function parseDeviceCatalogue(value: unknown): EngineDevice[] {
  const parsed = z.array(registeredDeviceSchema).safeParse(value);
  if (!parsed.success) throw new Error(`the lyric engine returned a device registry this server cannot read: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  if (parsed.data.length === 0) throw new Error("the lyric engine booted with no devices registered");
  return parsed.data
    .map((device): EngineDevice => ({
      kind: device.kind,
      aliases: [...device.aliases].sort(),
      role: device.role,
      timing_keys: [...device.keys],
      params: device.defaults,
      example: device.example,
      doc: device.doc,
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

async function bootCatalogue(commit: string, signal: AbortSignal): Promise<DeviceCatalogue> {
  const bundleDir = await getSharedBundleLocation();
  const rendered = await withStagedLyricProject(BOOT_BOARD, BOOT_ANALYSIS, new Map(), {
    bundleDir,
    requestId: `devices-${randomUUID()}`,
    signal,
  }, (project) => renderLyricTimes(project.dir, [0], { ...BOOT_SIZE, catalogue: true }, signal));
  return { vendored_commit: commit, kinds: parseDeviceCatalogue(rendered.info?.catalogue) };
}

export async function knownDeviceCatalogue(): Promise<DeviceCatalogue | null> {
  return ready.get(await vendoredEngineCommit()) ?? null;
}

export async function deviceCatalogue(signal: AbortSignal): Promise<DeviceCatalogue> {
  const commit = await vendoredEngineCommit();
  const known = ready.get(commit);
  if (known) return known;
  const running = booting.get(commit);
  if (running) return running;
  const boot = bootCatalogue(commit, signal)
    .then((catalogue) => {
      ready.set(commit, catalogue);
      return catalogue;
    })
    .finally(() => booting.delete(commit));
  booting.set(commit, boot);
  return boot;
}
