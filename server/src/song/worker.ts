import { decodeMonoSamples } from "../audio-samples.js";
import { buildBeatMap, DRUM_SAMPLE_RATE, MIX_SAMPLE_RATE } from "./beat-map.js";
import type { BeatMapConfig, BeatMapResult } from "./beat-map.js";
import { measureSong, measureSongStemLag } from "./measure.js";
import type { SongMeasurement, SongMeasureRequest, StemLagRequest } from "./measure.js";
import type { StemLag } from "./stem-lag.js";

const DEFAULT_MAX_SECONDS = 1800;

export type BeatMapWorkerRequest =
  | {
      kind: "files";
      mixPath: string;
      drumsPath?: string | null;
      config?: BeatMapConfig;
      maxSeconds?: number;
    }
  | {
      kind: "samples";
      mix: Float32Array;
      drums?: Float32Array | null;
      mixSampleRate?: number;
      drumSampleRate?: number;
      config?: BeatMapConfig;
    };

export type SongWorkerRequest = BeatMapWorkerRequest | ({ kind: "song" } & SongMeasureRequest) | ({ kind: "stem-lag" } & StemLagRequest);

export interface SongWorkerResponse {
  beats?: BeatMapResult;
  song?: SongMeasurement;
  stemLag?: { lag: StemLag | null };
  error?: string;
}

const controller = new AbortController();
process.once("SIGTERM", () => controller.abort());
process.once("disconnect", () => controller.abort());

async function send(message: SongWorkerResponse): Promise<void> {
  if (!process.connected || !process.send) return;
  await new Promise<void>((resolve, reject) => {
    process.send!(message, (error: Error | null) => (error ? reject(error) : resolve()));
  });
}

async function handleRequest(message: BeatMapWorkerRequest): Promise<BeatMapResult> {
  if (message.kind === "samples") {
    return buildBeatMap(
      {
        mix: message.mix,
        drums: message.drums,
        mixSampleRate: message.mixSampleRate,
        drumSampleRate: message.drumSampleRate,
      },
      message.config,
    );
  }
  const maxSeconds = message.maxSeconds ?? DEFAULT_MAX_SECONDS;
  const mix = await decodeMonoSamples(message.mixPath, {
    sampleRate: MIX_SAMPLE_RATE,
    maxSeconds,
    signal: controller.signal,
  });
  const drums = message.drumsPath
    ? await decodeMonoSamples(message.drumsPath, {
        sampleRate: DRUM_SAMPLE_RATE,
        maxSeconds,
        signal: controller.signal,
      })
    : undefined;
  return buildBeatMap({ mix, drums }, message.config);
}

async function respond(message: SongWorkerRequest): Promise<SongWorkerResponse> {
  if (message.kind === "song") return { song: await measureSong(message, controller.signal) };
  if (message.kind === "stem-lag") return { stemLag: { lag: await measureSongStemLag(message, controller.signal) } };
  return { beats: await handleRequest(message) };
}

process.once("message", async (message: SongWorkerRequest) => {
  try {
    await send(await respond(message));
  } catch (error) {
    if (process.connected) {
      await send({ error: error instanceof Error ? error.message : String(error) });
    }
  } finally {
    if (process.connected) process.disconnect?.();
  }
});
