import type { Engine } from "videobook-engine";
import { runSidecarAnalysis } from "../analysis-sidecars.js";
import { registerJobHandler } from "../queue.js";
import type { SongPlan, SongPlanRequest } from "../song/analyze.js";
import { measureSongDocument, planSong, readSongAnalysisDocument, SONG_ANALYZER, songDuration } from "../song/analyze.js";
import { SONG_ANALYSIS, SONG_JOB_TYPE, songAnalysisRecord } from "../song/components.js";
import type { StemAssets } from "../song/stems.js";
import { recordStems, separateStems } from "../song/stems.js";

type AnalyzeSongPayload = {
  type: "analyze_song";
  bookId: string;
  sourceAssetId: string;
  stems?: StemAssets | null;
  lyricsAssetId?: string | null;
  displayAssetId?: string | null;
  separate?: boolean;
  checkSung?: boolean;
  force?: boolean;
};

export interface AnalyzeSongJobResult {
  cached: boolean;
  separated: boolean;
  alignedSeconds: number | null;
  transcribedSeconds: number | null;
}

function planRequest(job: AnalyzeSongPayload, stems: StemAssets | null): SongPlanRequest {
  return {
    songArtifactId: job.sourceAssetId,
    stems,
    lyricsAssetId: job.lyricsAssetId ?? null,
    displayAssetId: job.displayAssetId ?? null,
    separate: false,
    checkSung: job.checkSung === true,
  };
}

async function withStems(engine: Engine, job: AnalyzeSongPayload, signal: AbortSignal): Promise<{ plan: SongPlan; separated: boolean }> {
  const plan = await planSong(engine, { ...planRequest(job, job.stems ?? null), separate: job.separate === true });
  if (plan.stems?.source === "supplied") await recordStems(engine, plan.song, plan.stems);
  if (!plan.separate) return { plan, separated: false };
  const separated = await separateStems(engine, plan.song, await songDuration(plan.song, signal), signal);
  await recordStems(engine, plan.song, separated);
  return { plan: await planSong(engine, planRequest(job, null)), separated: true };
}

async function analyzeSong(engine: Engine, job: AnalyzeSongPayload, signal: AbortSignal): Promise<AnalyzeSongJobResult> {
  const { plan, separated } = await withStems(engine, job, signal);
  const record = songAnalysisRecord(plan.inputs);
  const previous = await readSongAnalysisDocument(engine, plan.song.artifactId);
  const paid: Pick<AnalyzeSongJobResult, "alignedSeconds" | "transcribedSeconds"> = { alignedSeconds: null, transcribedSeconds: null };
  const outcome = await runSidecarAnalysis(engine, SONG_ANALYSIS, {
    force: job.force === true,
    record: async () => songAnalysisRecord((await planSong(engine, planRequest(job, job.stems ?? null))).inputs),
    compute: async () => {
      const measured = await measureSongDocument(engine, plan, record.key, previous, signal);
      paid.alignedSeconds = measured.alignedSeconds;
      paid.transcribedSeconds = measured.transcribedSeconds;
      return measured.document;
    },
    provenance: { analyzer: SONG_ANALYZER, provider: plan.stems?.source === "elevenlabs" || plan.alignment ? "elevenlabs" : null, model: plan.stems?.separator ?? null },
  });
  return { cached: outcome.cached, separated, ...paid };
}

export function registerAnalyzeSongJob(engine: Engine): void {
  registerJobHandler(SONG_JOB_TYPE, (payload, ctx) => analyzeSong(engine, payload as unknown as AnalyzeSongPayload, ctx.signal));
}
