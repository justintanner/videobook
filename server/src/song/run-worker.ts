import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { BeatMapResult } from "./beat-map.js";
import type { SongMeasurement, SongMeasureRequest, StemLagRequest } from "./measure.js";
import type { StemLag } from "./stem-lag.js";
import type { BeatMapWorkerRequest, SongWorkerRequest, SongWorkerResponse } from "./worker.js";

export function runBeatMapWorker(request: BeatMapWorkerRequest, signal: AbortSignal): Promise<BeatMapResult> {
  return runWorker(request, signal, (message) => message.beats);
}

export function runSongWorker(request: SongMeasureRequest, signal: AbortSignal): Promise<SongMeasurement> {
  return runWorker({ kind: "song", ...request }, signal, (message) => message.song);
}

export async function runStemLagWorker(request: StemLagRequest, signal: AbortSignal): Promise<StemLag | null> {
  return (await runWorker({ kind: "stem-lag", ...request }, signal, (message) => message.stemLag)).lag;
}

async function runWorker<T>(
  request: SongWorkerRequest,
  signal: AbortSignal,
  pick: (message: SongWorkerResponse) => T | undefined,
): Promise<T> {
  signal.throwIfAborted();
  const development = import.meta.url.endsWith(".ts");
  const child = fork(
    fileURLToPath(new URL(development ? "./worker.ts" : "./worker.js", import.meta.url)),
    [],
    {
      execArgv: development ? ["--import", "tsx"] : [],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      serialization: "advanced",
    },
  );
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let stderr = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, result?: T) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else if (result !== undefined) resolve(result);
    };
    const abort = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
      killTimer.unref();
      finish(new Error("Song analysis cancelled"));
    };
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code) => {
      if (killTimer) clearTimeout(killTimer);
      finish(new Error(`Song analysis stopped (${code}): ${stderr}`));
    });
    child.on("message", (message: SongWorkerResponse) => {
      if (signal.aborted) return;
      const result = pick(message);
      if (result !== undefined) finish(undefined, result);
      else finish(new Error(message.error ?? "Song analyzer returned no result"));
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else child.send(request);
  });
}
