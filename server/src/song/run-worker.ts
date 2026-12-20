import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { BeatMapResult } from "./beat-map.js";
import type { SongWorkerRequest, SongWorkerResponse } from "./worker.js";

export async function runBeatMapWorker(
  request: SongWorkerRequest,
  signal: AbortSignal,
): Promise<BeatMapResult> {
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
  return new Promise<BeatMapResult>((resolve, reject) => {
    let settled = false;
    let stderr = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, result?: BeatMapResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else if (result) resolve(result);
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
      if (message.beats) finish(undefined, message.beats);
      else finish(new Error(message.error ?? "Song analyzer returned no result"));
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else child.send(request);
  });
}
