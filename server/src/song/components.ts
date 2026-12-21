import { analysisComponentKey } from "../analysis-components.js";
import type { SidecarAnalysisSpec, SidecarInput } from "../analysis-sidecars.js";
import { SONG_ANALYSIS_FILE } from "../lyric-video/song-analysis.js";

const SONG_SIDECARS = {
  stems: { component: "song-stems", sidecar: ".song-stems.json" },
  alignment: { component: "song-alignment", sidecar: ".song-alignment.json" },
  analysis: { component: "song-analysis", sidecar: SONG_ANALYSIS_FILE },
} as const;

export const SONG_JOB_TYPE = "analyze_song";

export const SONG_STEMS: SidecarAnalysisSpec = { ...SONG_SIDECARS.stems, version: 1, jobType: SONG_JOB_TYPE };

export const SONG_ALIGNMENT: SidecarAnalysisSpec = { ...SONG_SIDECARS.alignment, version: 1, jobType: SONG_JOB_TYPE };

export const SONG_ANALYSIS: SidecarAnalysisSpec = { ...SONG_SIDECARS.analysis, version: 1, jobType: SONG_JOB_TYPE };

export interface SongInputHash {
  artifactId: string;
  sourceHash: string;
}

export type StemPlan =
  | { kind: "stems"; stems: Record<string, SongInputHash> }
  | { kind: "separate"; separator: string }
  | { kind: "mix" };

export interface SongAnalysisInputs {
  songArtifactId: string;
  songHash: string;
  stems: StemPlan;
  lyrics: SongInputHash | null;
  display: SongInputHash | null;
  correctionsHash: string;
  aligner: string | null;
  checkSung: boolean;
}

export interface SongAlignmentInputs {
  songArtifactId: string;
  songHash: string;
  audio: SongInputHash;
  textHash: string;
  aligner: string;
}

function stemTokens(plan: StemPlan): string[] {
  if (plan.kind === "mix") return ["mix"];
  if (plan.kind === "separate") return [`separate:${plan.separator}`];
  return Object.keys(plan.stems).sort().map((name) => `${name}:${plan.stems[name]!.sourceHash}`);
}

export function songStemsRecord(songArtifactId: string, songHash: string): SidecarInput {
  return { artifactId: songArtifactId, key: analysisComponentKey(SONG_STEMS, { sourceHash: songHash, options: { song: songArtifactId } }), sourceHash: songHash };
}

export function songAnalysisRecord(inputs: SongAnalysisInputs): SidecarInput {
  const key = analysisComponentKey(SONG_ANALYSIS, {
    sourceHash: inputs.songHash,
    dependencies: [...stemTokens(inputs.stems), `lyrics:${inputs.lyrics?.sourceHash ?? ""}`, `display:${inputs.display?.sourceHash ?? ""}`],
    options: { song: inputs.songArtifactId, corrections: inputs.correctionsHash, alignment: inputs.aligner, sung: inputs.checkSung },
  });
  return { artifactId: inputs.songArtifactId, key, sourceHash: inputs.songHash };
}

export function songAlignmentRecord(inputs: SongAlignmentInputs): SidecarInput {
  const key = analysisComponentKey(SONG_ALIGNMENT, {
    sourceHash: inputs.audio.sourceHash,
    dependencies: [`song:${inputs.songHash}`, `text:${inputs.textHash}`],
    options: { song: inputs.songArtifactId, audio: inputs.audio.artifactId, aligner: inputs.aligner },
  });
  return { artifactId: inputs.songArtifactId, key, sourceHash: inputs.audio.sourceHash };
}
