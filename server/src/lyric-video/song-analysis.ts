import type { Engine } from "videobook-engine";
import { fileObjectHash } from "../analysis-sidecars.js";
import type { SongAnalysisDocument } from "../song/analyze.js";
import { readSongAnalysisDocument, staleSongAnalysis } from "../song/analyze.js";
import { SONG_ANALYSIS_FILE } from "../song/components.js";
import type { EngineAnalysis } from "./export.js";

export interface SongAnalysis {
  analysis: EngineAnalysis;
  duration: number;
  analysisHash: string;
  analysisKey: string;
}

export class SongAnalysisMissing extends Error {}

function runCall(songArtifactId: string, lyrics: boolean): string {
  return `analyze_song op=run asset_id=${songArtifactId}${lyrics ? " lyrics_asset_id=<the lyric sheet as sung>" : ""}`;
}

function untimedMessage(songArtifactId: string, document: SongAnalysisDocument): string {
  const why = document.lyricsAssetId
    ? `its lyric sheet ${document.lyricsAssetId} was not aligned (forced alignment needs ELEVENLABS_API_KEY)`
    : "it was made without a lyric sheet";
  return `The analysis of song ${songArtifactId} has no timed words: ${why}. Call ${runCall(songArtifactId, !document.lyricsAssetId)} first.`;
}

export async function readSongAnalysis(engine: Engine, songArtifactId: string): Promise<SongAnalysis> {
  const document = await readSongAnalysisDocument(engine, songArtifactId);
  if (!document) throw new SongAnalysisMissing(`Song ${songArtifactId} has no song analysis yet: call ${runCall(songArtifactId, true)} first.`);
  const stale = await staleSongAnalysis(engine, songArtifactId, document);
  if (stale.length > 0) {
    throw new SongAnalysisMissing(`The analysis of song ${songArtifactId} is stale (${stale.join("; ")}): call ${runCall(songArtifactId, false)} again first.`);
  }
  if (!document.words) throw new SongAnalysisMissing(untimedMessage(songArtifactId, document));
  const analysisHash = await fileObjectHash(engine, songArtifactId, SONG_ANALYSIS_FILE);
  if (!analysisHash) throw new Error(`${SONG_ANALYSIS_FILE} on ${songArtifactId} has no stored content`);
  return {
    analysis: { beats: document.beats, words: document.words, hits: document.hits, display: document.display },
    duration: document.audio.duration,
    analysisHash,
    analysisKey: document.key,
  };
}
