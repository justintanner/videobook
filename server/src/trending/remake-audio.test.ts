import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { writeCaptionDraft, readCaptionDraft } from "../captions/drafts.js";
import { captionMediaSource } from "../captions/source.js";
import { AUDIO_OPTS, FFMPEG, probeVideo, runFfmpeg, withQuietFfmpegArgs } from "../ffmpeg.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { estimateGeneration } from "../media/cost.js";
import { resolveModel } from "../media/descriptor.js";
import { testBudget } from "../test-budget.js";
import {
  ensureTakeArtifactSourceAudio,
  readTakeAudioRecord,
  replaceTakeAudioWithSource,
} from "./remake-audio.js";
import { REMAKE_MODEL_IDS, remakeModelSpec, WAN_R2V_MODEL } from "./remake-config.js";

async function makeClip(path: string, durationSec: number, color: string, audioFilter: string | null): Promise<void> {
  const args = [
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=144x256:r=24:d=${durationSec}`,
    ...(audioFilter ? ["-f", "lavfi", "-i", audioFilter] : []),
    "-map", "0:v:0",
    ...(audioFilter ? ["-map", "1:a:0"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    ...(audioFilter ? AUDIO_OPTS : ["-an"]),
    "-t", String(durationSec),
    "-movflags", "+faststart",
    path,
  ];
  await runFfmpeg(args);
}

async function measureAudioRms(videoPath: string, startSec: number, durationSec: number): Promise<number> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      FFMPEG,
      withQuietFfmpegArgs([
        "-ss", String(startSec),
        "-t", String(durationSec),
        "-i", videoPath,
        "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
      ]),
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg rms decode exited ${code}`));
    });
  });
  const pcm = Buffer.concat(chunks);
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount * 2; i += 2) {
    const normalized = pcm.readInt16LE(i) / 32768;
    sumSq += normalized * normalized;
  }
  return Math.sqrt(sumSq / sampleCount);
}

describe("remake audio replacement and Wan audio-off config", () => {
  let scratch = "";

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "videobook-remake-audio-test-"));
  });

  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it("replaces generated audio on an equal-length take with the source window audio", async () => {
    const sourcePath = join(scratch, "eq-source.mp4");
    const takePath = join(scratch, "eq-take.mp4");
    const outPath = join(scratch, "eq-out.mp4");

    await makeClip(sourcePath, 3, "navy", "aevalsrc='if(lt(t,1.4),0.6*sin(2*PI*440*t),0)':s=44100:d=3");
    await makeClip(takePath, 3, "olive", "aevalsrc='if(gt(t,1.6),0.6*sin(2*PI*1000*t),0)':s=32000:d=3");

    const takeProbe = await probeVideo(takePath);
    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("exact");
    expect(result.outputProbe.width).toBe(takeProbe.width);
    expect(result.outputProbe.height).toBe(takeProbe.height);
    expect(result.outputProbe.videoDuration).toBeCloseTo(3, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(3, 1);

    expect(await measureAudioRms(outPath, 0.2, 1.0)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 1.8, 1.0)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("cuts source audio at the end when the take is shorter than the source window without stretching", async () => {
    const sourcePath = join(scratch, "short-source.mp4");
    const takePath = join(scratch, "short-take.mp4");
    const outPath = join(scratch, "short-out.mp4");

    await makeClip(
      sourcePath,
      4,
      "navy",
      "aevalsrc='if(between(t,0.5,1.5)+between(t,2.5,3.9),0.6*sin(2*PI*440*t),0)':s=44100:d=4",
    );
    await makeClip(takePath, 2, "olive", "sine=frequency=1000:sample_rate=44100:duration=2");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("trimmed");
    expect(result.outputProbe.videoDuration).toBeCloseTo(2, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(2, 1);

    expect(await measureAudioRms(outPath, 0.05, 0.3)).toBeLessThan(0.02);
    expect(await measureAudioRms(outPath, 0.65, 0.7)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 1.65, 0.3)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("pads silence at the end when the take is longer than the source window without stretching", async () => {
    const sourcePath = join(scratch, "long-source.mp4");
    const takePath = join(scratch, "long-take.mp4");
    const outPath = join(scratch, "long-out.mp4");

    await makeClip(sourcePath, 2, "navy", "aevalsrc='if(gt(t,0.5),0.6*sin(2*PI*440*t),0)':s=44100:d=2");
    await makeClip(takePath, 4, "olive", "sine=frequency=1000:sample_rate=44100:duration=4");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("padded-silence");
    expect(result.outputProbe.videoDuration).toBeCloseTo(4, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(4, 1);

    expect(await measureAudioRms(outPath, 0.05, 0.3)).toBeLessThan(0.02);
    expect(await measureAudioRms(outPath, 0.65, 1.1)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 2.2, 1.6)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("ships silent when the source window has no audio track even if the take had generated audio", async () => {
    const sourcePath = join(scratch, "silent-source.mp4");
    const takePath = join(scratch, "noisy-take.mp4");
    const outPath = join(scratch, "silent-out.mp4");

    await makeClip(sourcePath, 3, "navy", null);
    await makeClip(takePath, 3, "olive", "sine=frequency=880:sample_rate=44100:duration=3");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(false);
    expect(result.fit).toBe("silent-source");
    expect(result.sourceAudioDurationSeconds).toBeNull();
    expect(result.outputProbe.hasAudio).toBe(false);
    expect(result.outputProbe.videoDuration).toBeCloseTo(3, 1);
  }, testBudget(30_000));

  it("clears stale generated transcripts and refreshes original.mp3 when replacing legacy take audio", async () => {
    const bookDir = join(scratch, "book-legacy-audio");
    const engine = createEngineForTest(bookDir);
    const bookId = engine.book.get().bookId;
    try {
      const sourceClip = join(scratch, "artifact-source.mp4");
      const silentClip = join(scratch, "artifact-silent-source.mp4");
      const takeClip = join(scratch, "artifact-take.mp4");
      await makeClip(sourceClip, 3, "navy", "aevalsrc='if(lt(t,1.4),0.6*sin(2*PI*440*t),0)':s=44100:d=3");
      await makeClip(silentClip, 3, "navy", null);
      await makeClip(takeClip, 3, "olive", "aevalsrc='if(gt(t,1.6),0.6*sin(2*PI*1000*t),0)':s=44100:d=3");

      const sourceArtifact = await engine.artifacts.create("video", "Source window");
      const silentSourceArtifact = await engine.artifacts.create("video", "Silent source window");
      const takeArtifact = await engine.artifacts.create("video", "Legacy take");
      const silentTakeArtifact = await engine.artifacts.create("video", "Legacy take silent source");
      if (!sourceArtifact.ok || !silentSourceArtifact.ok || !takeArtifact.ok || !silentTakeArtifact.ok) {
        throw new Error("Failed to create test artifacts");
      }

      await engine.files.writeFromPath(sourceArtifact.value.artifactId, "original.mp4", sourceClip);
      await engine.files.writeFromPath(silentSourceArtifact.value.artifactId, "original.mp4", silentClip);

      for (const target of [takeArtifact.value, silentTakeArtifact.value]) {
        await engine.files.writeFromPath(target.artifactId, "original.mp4", takeClip);
        const manifest = await engine.files.manifest(target.artifactId);
        if (!manifest.ok) throw new Error(manifest.error.message);
        await processVideoFiles(engine, {
          type: "process_video",
          videoPath: join(manifest.value.path, "original.mp4"),
          assetId: target.artifactId,
          assetDir: manifest.value.path,
          bookId,
          provenance: { model: "fal:heygen/heygen-video/reference-to-video", transcribe: false },
          skipDownstreamJobs: true,
          skipAssetTagging: true,
        });
        await engine.files.write(target.artifactId, "elevenlabs.json", JSON.stringify({ text: "invented line", words: [] }));
        await engine.files.write(target.artifactId, "transcript.json", JSON.stringify({ text: "invented line" }));
        const sourceInfo = await captionMediaSource(engine, target.artifactId);
        writeCaptionDraft(engine, target.artifactId, "original", {
          version: 2,
          language: "original",
          sourceLanguage: "th",
          wordTiming: "measured",
          source: {
            artifactId: target.artifactId,
            mediaHash: sourceInfo.mediaHash,
            durationSeconds: sourceInfo.durationSeconds,
            width: sourceInfo.width,
            height: sourceInfo.height,
            fps: sourceInfo.fps,
          },
          bindings: { transcriptKey: "stale", vocalKey: null, translationKey: null },
          aspect: "9:16",
          positions: {},
          style: {
            preset: "karaoke",
            motion: "pop",
            fontScale: 1,
            textColor: "#FFFFFF",
            highlightColor: "#FFE14D",
            outlineColor: "#000000",
            outlineWidth: 8,
            shadow: true,
            background: "blur",
            uppercase: false,
            snapToOnsets: true,
            energySizing: false,
            avoidFaces: false,
            avoidText: false,
            offsetMs: 0,
          },
          translations: [],
          words: [],
          phrases: [],
          nextId: 1,
        });
      }

      const audio = await ensureTakeArtifactSourceAudio({
        dayEngine: engine,
        dayBookId: bookId,
        artifactId: takeArtifact.value.artifactId,
        workingArtifactId: sourceArtifact.value.artifactId,
      });
      expect(audio).toMatchObject({
        source: "source-window",
        sourceArtifactId: sourceArtifact.value.artifactId,
        hasAudio: true,
        fit: "exact",
      });
      expect(await readTakeAudioRecord(engine, takeArtifact.value.artifactId)).toEqual(audio);
      expect(readCaptionDraft(engine, takeArtifact.value.artifactId, "original")).toBeNull();
      const refreshedSource = await captionMediaSource(engine, takeArtifact.value.artifactId);
      expect(refreshedSource.hasAudio).toBe(true);
      expect(refreshedSource.transcriptFile).toBeNull();
      expect(refreshedSource.audioFile?.name).toBe("original.mp3");
      const mp3Path = join(refreshedSource.directory, "original.mp3");
      expect(await measureAudioRms(mp3Path, 0.2, 1.0)).toBeGreaterThan(0.25);
      expect(await measureAudioRms(mp3Path, 1.8, 1.0)).toBeLessThan(0.02);

      const silentAudio = await ensureTakeArtifactSourceAudio({
        dayEngine: engine,
        dayBookId: bookId,
        artifactId: silentTakeArtifact.value.artifactId,
        workingArtifactId: silentSourceArtifact.value.artifactId,
      });
      expect(silentAudio).toMatchObject({
        source: "source-window",
        sourceArtifactId: silentSourceArtifact.value.artifactId,
        hasAudio: false,
        fit: "silent-source",
      });
      expect(readCaptionDraft(engine, silentTakeArtifact.value.artifactId, "original")).toBeNull();
      const silentCaptionSource = await captionMediaSource(engine, silentTakeArtifact.value.artifactId);
      expect(silentCaptionSource.hasAudio).toBe(false);
      expect(silentCaptionSource.audioFile).toBeNull();
      expect(silentCaptionSource.transcriptFile).toBeNull();
      expect((await engine.metadata.waveforms.exists(silentTakeArtifact.value.artifactId))).toEqual({ ok: true, value: false });
    } finally {
      closeEngineForTest(bookDir, engine);
    }
  }, testBudget(60_000));

  it("switches generated audio off on Wan 3.0 and any remake model with an audio toggle at unchanged cost", async () => {
    for (const modelId of REMAKE_MODEL_IDS) {
      const resolved = resolveModel(modelId);
      const hasAudioOption = resolved.options.some((option) => option.name === "audio");
      const options = remakeModelSpec(modelId).options(6);
      if (hasAudioOption) {
        expect(options.audio).toBe(false);
      }
    }

    const wanModel = resolveModel(WAN_R2V_MODEL);
    const wanSpec = remakeModelSpec(WAN_R2V_MODEL);
    for (const duration of [5, 6, 10, 15]) {
      const withOff = await estimateGeneration(wanModel, {
        prompt: "Replace @Video1 with @Image1",
        refUrls: { video: ["https://example.invalid/source.mp4"], image: ["https://example.invalid/character.png"] },
        options: wanSpec.options(duration),
        mode: wanSpec.mode,
      }, { durationSeconds: duration, inputDurationSeconds: duration });
      const withOn = await estimateGeneration(wanModel, {
        prompt: "Replace @Video1 with @Image1",
        refUrls: { video: ["https://example.invalid/source.mp4"], image: ["https://example.invalid/character.png"] },
        options: { ...wanSpec.options(duration), audio: true },
        mode: wanSpec.mode,
      }, { durationSeconds: duration, inputDurationSeconds: duration });

      expect(withOff.ok).toBe(true);
      expect(withOn.ok).toBe(true);
      if (!withOff.ok || !withOn.ok) throw new Error("Wan estimate failed");
      expect((withOff.request.input as Record<string, unknown>).audio).toBe(false);
      expect(withOff.estimate.warnings).toEqual([]);
      expect(withOff.estimate.usd).toBe(withOn.estimate.usd);
    }
  });
});
