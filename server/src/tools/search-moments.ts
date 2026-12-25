import { notebookOccupiedSlots } from "videobook-engine/notebook-grid";
import type {
  Engine,
  EditIntent,
  NotebookCell,
  SearchCoverage,
  SearchHit,
  SearchQuery,
} from "videobook-engine";
import {
  firstEmptyNotebookGridSlot,
  findAudioFile,
  findPrimaryMediaFile,
  findVideoFile,
  isNotebookGridSlot,
  MVP_CONTRACT_VERSION,
  NOTEBOOK_GRID_ROW_COUNT,
  NOTEBOOK_GRID_COLUMN_COUNT,
  sourceTicksToSequenceFrames,
} from "videobook-engine";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { activeSequence, defaultStillDurationFrames } from "../active-sequence.js";
import { mutateNotebook } from "../notebook-mutations.js";
import type { BookManager } from "../book-manager.js";
import { queue } from "../queue.js";
import {
  searchPreparationJobs,
  type SearchPreparationJob,
} from "../jobs/rebuild-search-index.js";
import { PLAIN_TRANSCRIPT_FILE } from "../transcript-projection.js";
import { extname, join } from "node:path";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { advertisedAs } from "./tool-json-schema.js";
import { buildAssetList } from "./reconcile-project-work.js";
import {
  videoProxyMetadataMatches,
  type VideoProxyAssessment,
} from "../video-proxy.js";

const bookSchema = { book_id: z.string().uuid() };
const rationalSchema = z.object({
  numerator: z.number().int().positive(),
  denominator: z.number().int().positive(),
});
const sourceRangeSchema = z.object({
  streamId: z.string().min(1),
  objectHash: z.string().min(1),
  startTick: z.number().int().nonnegative(),
  durationTicks: z.number().int().positive(),
  timeBase: rationalSchema,
});
const searchLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("still"),
    artifactId: z.string().uuid(),
    sourcePath: z.string().min(1),
    objectHash: z.string().min(1),
  }),
  z.object({
    kind: z.literal("timed"),
    artifactId: z.string().uuid(),
    range: sourceRangeSchema,
  }),
  z.object({
    kind: z.literal("document"),
    artifactId: z.string().uuid(),
    sourcePath: z.string().min(1),
    objectHash: z.string().min(1),
    startUtf8Byte: z.number().int().nonnegative(),
    endUtf8Byte: z.number().int().positive(),
  }),
]);
const searchSignalSchema = z.object({
  kind: z.enum(["speech", "ocr", "metadata"]),
  rank: z.number().int().positive(),
  score: z.number().optional(),
  explanation: z.string().optional(),
});
const searchQuerySchema = z.object({
  text: z.string().optional()
    .describe("Every word and every \"quoted phrase\" must appear in the asset's label or indexed text"),
  modalities: z.array(z.enum([
    "auto",
    "speech",
    "ocr",
    "metadata",
  ])).optional(),
  artifactKinds: z.array(z.enum([
    "video",
    "image",
    "audio",
    "script",
    "prompt",
    "scene",
    "final",
  ])).optional(),
  durationMs: z.object({
    min: z.number().nonnegative().optional(),
    max: z.number().nonnegative().optional(),
  }).optional(),
  orientations: z.array(z.enum(["landscape", "portrait", "square"])).optional(),
  labels: z.array(z.string().min(1)).optional(),
  sourceArtifactIds: z.array(z.string().uuid()).optional(),
  createdAfter: z.number().int().nonnegative().optional(),
  createdBefore: z.number().int().nonnegative().optional(),
  order: z.enum(["newest", "oldest"]).optional()
    .describe("Hits are ordered by the asset's creation date; newest first unless set"),
  distinctArtifacts: z.boolean().optional()
    .describe("Return only the best moment of each asset"),
  limit: z.number().int().positive().max(100).optional(),
  cursor: z.string().min(1).optional(),
});
const searchHitSchema = advertisedAs(z.object({
  artifactId: z.string().uuid(),
  artifactLabel: z.string().min(1).optional(),
  artifactKind: z.enum([
    "video",
    "image",
    "audio",
    "script",
    "prompt",
    "scene",
    "final",
  ]),
  artifactCreatedAt: z.number().int().nonnegative().optional(),
  location: searchLocationSchema,
  representativeTick: z.number().int().nonnegative().optional(),
  score: z.number(),
  signals: z.array(searchSignalSchema),
  excerpt: z.string().optional(),
}), {
  type: "object",
  description: "One hit copied unchanged from a search_moments result",
});

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function failure(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function ingestReadiness(
  kind: string,
  phases: Record<string, string>,
  hasAudio: boolean,
): { state: "ready" | "partial" | "failed"; missingOutputs: string[] } {
  const required = kind === "image"
    ? ["source", "proxy", "search"]
    : kind === "audio"
      ? ["source", "probe", "waveform", "transcript", "search"]
      : [
          "source",
          "probe",
          "proxy",
          ...(hasAudio ? ["waveform", "transcript"] : []),
          "search",
        ];
  const failed = required.filter((name) => phases[name] === "failed");
  const missingOutputs = required.filter((name) =>
    phases[name] !== "ready" && phases[name] !== "not-applicable");
  return {
    state: failed.length > 0
      ? "failed"
      : missingOutputs.length === 0 ? "ready" : "partial",
    missingOutputs,
  };
}

function isDotfilePath(name: string): boolean {
  return name.split("/").some((segment) => segment.startsWith("."));
}

export function searchMomentDefs(
  engine: Engine,
  books?: BookManager,
): ToolDef[] {
  return [
    {
      name: "list_ingest_status",
      description: "List independent ingest and search-index phase states",
      scope: "book",
      schema: {
        ...bookSchema,
        limit: z.number().int().positive().max(500).optional(),
      },
      handler: async (args) => engine.withLocalMedia(async () => {
        const limit = Number(args.limit) || 200;
        const artifacts = engine.artifacts.list().slice(-limit).reverse();
        const statuses = await Promise.all(artifacts.map(async (artifact) => {
          const [manifest, streams, waveform, transcripts, coverage, proxyMetadata] = await Promise.all([
            engine.files.manifest(artifact.artifactId, { includeDotfiles: true }),
            Promise.resolve(engine.streams.list(artifact.artifactId)),
            engine.metadata.waveforms.exists(artifact.artifactId),
            Promise.resolve(engine.transcripts.list(artifact.artifactId)),
            Promise.resolve(engine.search.coverage(artifact.artifactId)),
            engine.metadata.artifacts.read<VideoProxyAssessment>(artifact.artifactId, "proxy"),
          ]);
          const allFiles = manifest.ok ? manifest.value.files : [];
          // The legacy transcript is a dotfile beside the media, so the
          // manifest already answers whether it exists; no object read needed.
          const legacyTranscript = allFiles.some((file) => file.name === PLAIN_TRANSCRIPT_FILE);
          const files = allFiles.filter((file) => !isDotfilePath(file.name));
          const sourceFile = artifact.kind === "video"
            ? findVideoFile(files.filter((file) => file.name !== "proxy.mp4"))
            : findPrimaryMediaFile(files, artifact.kind);
          const proxyFile = files.find((file) => file.name === "proxy.mp4");
          const hasValidVideoProxy = sourceFile !== null
            && proxyFile !== undefined
            && proxyMetadata.ok
            && videoProxyMetadataMatches(proxyMetadata.value, sourceFile, proxyFile);
          const hasAudio = streams.ok && streams.value.some((stream) => stream.kind === "audio");
          const phases = {
            source: files.length > 0 ? "ready" : "failed",
            probe: streams.ok && streams.value.length > 0
              ? "ready"
              : artifact.kind === "image" ? "not-applicable" : "not-indexed",
            proxy: (artifact.kind === "video"
              ? hasValidVideoProxy
              : files.some((file) =>
                /^original\.(?:jpe?g|png|webp|gif|svg|mp3|wav|m4a|weba|ogg|aac|flac)$/i
                  .test(file.name)))
              ? "ready"
              : "not-indexed",
            waveform: waveform.ok && waveform.value
              ? "ready"
              : artifact.kind === "image" || !hasAudio ? "not-applicable" : "not-indexed",
            transcript: transcripts.ok && transcripts.value.length > 0
            || legacyTranscript
              ? "ready"
              : artifact.kind === "image" || !hasAudio ? "not-applicable" : "not-indexed",
            search: coverage.ok ? coverage.value.state : "not-indexed",
          };
          const readiness = ingestReadiness(artifact.kind, phases, hasAudio);
          return {
            artifactId: artifact.artifactId,
            ...(artifact.label ? { label: artifact.label } : {}),
            kind: artifact.kind,
            state: readiness.state,
            missingOutputs: readiness.missingOutputs,
            phases,
            ...(coverage.ok ? { coverage: coverage.value } : {}),
          };
        }));
        return json(statuses);
      }),
    },
    {
      name: "retry_ingest",
      description: "Retry derivation jobs without uploading source bytes again",
      scope: "book",
      schema: { ...bookSchema, asset_id: z.string().uuid() },
      handler: async (args) => {
        const artifact = engine.artifacts.get(String(args.asset_id));
        if (!artifact.ok) return failure(artifact.error.message);
        const manifest = await engine.withLocalMedia(() => engine.files.manifest(artifact.value.artifactId));
        if (!manifest.ok) return failure(manifest.error.message);
        const source = artifact.value.kind === "video"
          ? findVideoFile(manifest.value.files)
          : artifact.value.kind === "audio"
            ? findAudioFile(manifest.value.files, artifact.value.kind)
            : manifest.value.files.find((file) =>
                /^original\.(?:jpe?g|png|webp|gif|svg)$/i.test(file.name))
              ?? manifest.value.files.find((file) => /^original\.(?:heic|heif)$/i.test(file.name));
        if (!source) return failure("No source file is available for retry");
        const activeTask = await engine.jobs.pending.read(artifact.value.artifactId);
        if (!activeTask.ok) return failure(activeTask.error.message);
        const work = engine.jobs.artifactWork.read(artifact.value.artifactId);
        if (!work.ok) return failure(work.error.message);
        if (activeTask.value || work.value?.status === "pending" || work.value?.status === "working") {
          return failure("This asset already has work in progress");
        }
        const cleared = await engine.jobs.failures.clear(artifact.value.artifactId);
        if (!cleared.ok) return failure(cleared.error.message);
        const jobId = `retry-ingest-${artifact.value.artifactId}-${Date.now()}`;
        const common = {
          assetId: artifact.value.artifactId,
          assetDir: artifact.value.path,
          bookId: engine.book.get().bookId,
          provenance: { origin: "retry-ingest" },
        };
        const payload = artifact.value.kind === "video"
          ? {
              type: "process_video",
              videoPath: join(artifact.value.path, source.name),
              force: true,
              preserveAudioArtifacts: true,
              ...common,
            }
          : artifact.value.kind === "audio"
            ? {
                type: "process_audio",
                audioPath: join(artifact.value.path, source.name),
                sourceFilename: source.name,
                ...common,
              }
            : {
                type: "process_image",
                extension: extname(source.name).toLowerCase(),
                ...common,
              };
        const queued = await queue.enqueue(
          jobId,
          payload as unknown as Record<string, unknown>,
        );
        return json({
          jobId: queued.id,
          operationId: queued.operationId,
          requestId: jobId,
          artifactId: artifact.value.artifactId,
        });
      },
    },
    {
      name: "search_moments",
      description: "Search transcripts, on-screen text, descriptions, tags, prompts and labels by keyword, newest asset first, in this book or in every book with scope library",
      scope: "book",
      schema: {
        ...bookSchema,
        scope: z.enum(["book", "library"]).optional(),
        query: searchQuerySchema,
      },
      handler: async (args) => {
        if (args.scope === "library") {
          return books ? searchLibraryMoments(books, args) : failure("Library search is unavailable");
        }
        const result = engine.search.query(args.query as SearchQuery);
        if (!result.ok) return failure(result.error.message);
        const preparationJobs = await searchPreparationJobs(engine, String(args.book_id));
        return json({
          ...result.value,
          coverage: preparingCoverage(result.value.coverage, preparationJobs),
          preparationJobs,
        });
      },
    },
    {
      name: "suggest_sequence_coverage",
      description: "Find existing moments whose indexed text matches a sequence range's description before offering generation",
      scope: "book",
      schema: {
        ...bookSchema,
        text: z.string().min(1).describe("Keywords; every one must appear in a moment's description, tags, prompt, label or on-screen text"),
        timeline_start_frame: z.number().int().nonnegative(),
        duration_frames: z.number().int().positive(),
        exclude_asset_ids: z.array(z.string().uuid()).optional(),
        limit: z.number().int().positive().max(20).optional(),
      },
      handler: async (args) => {
        const excluded = new Set(
          Array.isArray(args.exclude_asset_ids)
            ? args.exclude_asset_ids.map(String)
            : [],
        );
        const result = engine.search.query({
          text: String(args.text),
          modalities: ["metadata", "ocr"],
          artifactKinds: ["video", "image"],
          limit: Math.min(100, (Number(args.limit) || 5) + excluded.size),
        });
        if (!result.ok) return failure(result.error.message);
        const hits = result.value.hits
          .filter((hit) => !excluded.has(hit.artifactId))
          .slice(0, Number(args.limit) || 5);
        return json({
          kind: "coverage-suggestions",
          existingFirst: true,
          query: { text: String(args.text) },
          destination: {
            sequenceId: activeSequence(engine).sequenceId,
            timelineStartFrame: Number(args.timeline_start_frame),
            durationFrames: Number(args.duration_frames),
          },
          hits,
          coverage: result.value.coverage,
          generationFallback: hits.length === 0
            ? {
                offered: true,
                reason: "No indexed existing moment met the coverage request",
              }
            : { offered: false },
        });
      },
    },
    {
      name: "get_search_coverage",
      description: "Read how much of a book, or whether one asset, is in the text search index",
      scope: "book",
      schema: { ...bookSchema, asset_id: z.string().uuid().optional() },
      handler: async (args) => {
        const artifact = typeof args.asset_id === "string"
          ? args.asset_id
          : undefined;
        const result = engine.search.coverage(artifact);
        return result.ok ? json(result.value) : failure(result.error.message);
      },
    },
    {
      name: "list_media_streams",
      description: "List typed media streams for a source asset",
      scope: "book",
      schema: { ...bookSchema, asset_id: z.string().uuid() },
      handler: async (args) => {
        const result = engine.streams.list(String(args.asset_id));
        return result.ok ? json(result.value) : failure(result.error.message);
      },
    },
    {
      name: "pin_search_moment",
      description: "Pin a revision-stable search moment into a notebook media selection cell",
      scope: "book",
      schema: {
        ...bookSchema,
        notebook_id: z.string().uuid(),
        cell_id: z.string().uuid().optional(),
        cell_label: z.string().min(1).optional()
          .describe("Optional free-text display label for a newly created cell"),
        slot: z.object({
          row: z.number().int().min(0).max(NOTEBOOK_GRID_ROW_COUNT - 1),
          column: z.number().int().min(0).max(NOTEBOOK_GRID_COLUMN_COUNT - 1),
        }).optional(),
        query: advertisedAs(searchQuerySchema.describe("search_moments query"), {
          type: "object",
          description: "The search_moments query that returned hit, copied unchanged",
        }),
        hit: searchHitSchema,
      },
      handler: async (args) => {
        const hit = args.hit as SearchHit;
        const query = args.query as SearchQuery;
        const cellId = typeof args.cell_id === "string"
          ? args.cell_id
          : uuidv7();
        const pinnedResult = {
          id: uuidv7(),
          artifactId: hit.artifactId,
          objectHash: objectHashForHit(hit),
          location: hit.location,
          ...(hit.representativeTick === undefined
            ? {}
            : { representativeTick: hit.representativeTick }),
          query,
          signals: hit.signals,
          selectedRevision: engine.head,
          ordinal: 0,
          createdAt: Date.now(),
        };
        let pinnedCell: NotebookCell | undefined;
        const result = await mutateNotebook(
          engine,
          String(args.notebook_id),
          "pin_search_moment",
          (notebook) => {
            const existing = notebook.cells.find((cell) => cell.id === cellId);
            if (existing) {
              const pinnedResults = [
                ...(existing.pinnedResults ?? []),
                {
                  ...pinnedResult,
                  ordinal: existing.pinnedResults?.length ?? 0,
                },
              ];
              pinnedCell = { ...existing, pinnedResults };
              return {
                ...notebook,
                cells: notebook.cells.map((cell) =>
                  cell.id === cellId ? pinnedCell! : cell
                ),
              };
            }
            const created: NotebookCell = {
              id: cellId,
              type: hit.artifactKind === "audio"
                ? "audio"
                : hit.location.kind === "timed"
                  ? "video"
                  : "image",
              ...(typeof args.cell_label === "string" && args.cell_label.trim()
                ? { label: args.cell_label.trim() }
                : {}),
              slot: isSlot(args.slot)
                ? args.slot
                : firstEmptyNotebookSlot(notebook),
              references: [{
                id: uuidv7(),
                kind: "artifact",
                targetId: hit.artifactId,
                snapshot: {
                  objectHash: pinnedResult.objectHash,
                  ...(hit.artifactLabel
                    ? { artifactLabel: hit.artifactLabel }
                    : {}),
                },
                ordinal: 0,
              }],
              pinnedResults: [pinnedResult],
              inputs: {
                selectionKind: "search",
                ...(hit.location.kind === "timed"
                  ? {
                      startSeconds: hit.location.range.startTick
                        * hit.location.range.timeBase.numerator
                        / hit.location.range.timeBase.denominator,
                      endSeconds: (
                        hit.location.range.startTick
                        + hit.location.range.durationTicks
                      ) * hit.location.range.timeBase.numerator
                        / hit.location.range.timeBase.denominator,
                    }
                  : {}),
              },
            };
            pinnedCell = created;
            return {
              ...notebook,
              cells: [...notebook.cells, created],
            };
          },
          { cellId, artifactId: hit.artifactId },
        );
        return result.ok
          ? json({ cell: pinnedCell, revision: result.value.hash })
          : failure(result.error.message);
      },
    },
    {
      name: "send_search_moment_to_sequence",
      description: "Append one search moment to the primary sequence as a reversible edit",
      scope: "book",
      schema: {
        ...bookSchema,
        hit: searchHitSchema,
        timeline_start_frame: z.number().int().nonnegative().optional(),
        still_duration_frames: z.number().int().positive().optional(),
      },
      handler: async (args) => {
        const hit = args.hit as SearchHit;
        const sequence = activeSequence(engine);
        const trackKind = hit.artifactKind === "audio" ? "audio" : "video";
        const track = sequence.tracks.find((candidate) =>
          candidate.kind === trackKind && candidate.enabled && !candidate.locked
        );
        if (!track) return failure(`No editable ${trackKind} track is available`);
        const durationFrames = hit.location.kind === "timed"
          ? sourceTicksToSequenceFrames(
              hit.location.range.durationTicks,
              hit.location.range.timeBase,
              sequence.frameRate,
              "ceil",
            )
          : typeof args.still_duration_frames === "number"
            ? args.still_duration_frames
            : defaultStillDurationFrames(sequence.frameRate);
        const timelineStartFrame = typeof args.timeline_start_frame === "number"
          ? args.timeline_start_frame
          : sequence.clips
              .filter((clip) => clip.trackId === track.trackId)
              .reduce(
                (end, clip) =>
                  Math.max(end, clip.timelineStartFrame + clip.durationFrames),
                0,
              );
        const intent: EditIntent = {
          intentVersion: MVP_CONTRACT_VERSION,
          commandId: uuidv7(),
          sequenceId: sequence.sequenceId,
          baseRevision: engine.head,
          actor: "videobook-ui",
          sourceSurface: "ui",
          confirmationPolicy: "reversible-single-step",
          operations: [{
            kind: "insert-clip",
            mode: "insert",
            placement: {
              trackId: track.trackId,
              timelineStartFrame,
              durationFrames,
              source: hit.location.kind === "timed"
                ? {
                    kind: "timed",
                    artifactId: hit.artifactId,
                    range: hit.location.range,
                  }
                : {
                    kind: "still",
                    artifactId: hit.artifactId,
                    sourcePath: hit.location.sourcePath,
                    objectHash: hit.location.objectHash,
                  },
              ...(hit.location.kind === "timed"
                ? {
                    speed: { numerator: 1, denominator: 1 },
                    reverse: false,
                    audioPolicy: "preserve-pitch" as const,
                  }
                : {}),
            },
          }],
        };
        const preview = engine.edits.preview(intent);
        if (!preview.ok) return failure(preview.error.message);
        if (!preview.value.valid) return json({ preview: preview.value });
        const committed = await engine.edits.commit(
          intent,
          preview.value.previewHash,
        );
        return committed.ok
          ? json({ preview: preview.value, commit: committed.value })
          : failure(committed.error.message);
      },
    },
    {
      name: "list_sequence_replace_targets",
      description: "List clips that a search moment can explicitly replace",
      scope: "book",
      schema: bookSchema,
      handler: async () => {
        const sequence = activeSequence(engine);
        const tracks = new Map(sequence.tracks.map((track) => [track.trackId, track]));
        return json({
          sequenceId: sequence.sequenceId,
          revision: sequence.revision,
          targets: sequence.clips.map((clip) => ({
            clipId: clip.clipId,
            trackId: clip.trackId,
            trackKind: tracks.get(clip.trackId)?.kind ?? "unknown",
            timelineStartFrame: clip.timelineStartFrame,
            durationFrames: clip.durationFrames,
            artifactId: clip.source.artifactId,
          })),
        });
      },
    },
    {
      name: "replace_sequence_clip_with_search_moment",
      description: "Preview, then confirm, replacing one explicit sequence clip with a search moment",
      scope: "book",
      schema: {
        ...bookSchema,
        hit: searchHitSchema,
        clip_id: z.string().uuid(),
        command_id: z.string().uuid().optional(),
        base_revision: z.string().min(1).optional(),
        preview_hash: z.string().min(1).optional(),
      },
      handler: async (args) => {
        const hit = args.hit as SearchHit;
        const sequence = activeSequence(engine);
        const target = sequence.clips.find((clip) => clip.clipId === args.clip_id);
        if (!target) return failure(`Sequence clip not found: ${String(args.clip_id)}`);
        const track = sequence.tracks.find((candidate) => candidate.trackId === target.trackId);
        if (!track || track.locked || !track.enabled) {
          return failure("The target clip is not on an editable track");
        }
        const expectedKind = hit.artifactKind === "audio" ? "audio" : "video";
        if (track.kind !== expectedKind) {
          return failure(`A ${hit.artifactKind} result cannot replace a ${track.kind} clip`);
        }
        const durationFrames = hitDurationFrames(hit, sequence.frameRate, target.durationFrames);
        const commandId = typeof args.command_id === "string"
          ? args.command_id
          : uuidv7();
        const intent: EditIntent = {
          intentVersion: MVP_CONTRACT_VERSION,
          commandId,
          sequenceId: sequence.sequenceId,
          baseRevision: typeof args.base_revision === "string"
            ? args.base_revision
            : engine.head,
          actor: "videobook-ui",
          sourceSurface: "ui",
          confirmationPolicy: "always",
          operations: [{
            kind: "batch-replace-range",
            range: {
              sequenceId: sequence.sequenceId,
              startFrame: target.timelineStartFrame,
              durationFrames: target.durationFrames,
            },
            trackIds: [target.trackId],
            placements: [{
              trackId: target.trackId,
              timelineStartFrame: target.timelineStartFrame,
              durationFrames,
              source: hit.location.kind === "timed"
                ? {
                    kind: "timed",
                    artifactId: hit.artifactId,
                    range: hit.location.range,
                  }
                : {
                    kind: "still",
                    artifactId: hit.artifactId,
                    sourcePath: hit.location.sourcePath,
                    objectHash: hit.location.objectHash,
                  },
              ...(hit.location.kind === "timed"
                ? {
                    speed: { numerator: 1, denominator: 1 },
                    reverse: false,
                    audioPolicy: "preserve-pitch" as const,
                  }
                : {}),
            }],
            ripple: false,
          }],
        };
        const preview = engine.edits.preview(intent);
        if (!preview.ok) return failure(preview.error.message);
        if (typeof args.preview_hash !== "string") {
          return json({
            confirmationRequired: true,
            commandId,
            baseRevision: intent.baseRevision,
            preview: preview.value,
          });
        }
        if (args.preview_hash !== preview.value.previewHash) {
          return failure("The replacement preview changed; review the latest preview");
        }
        if (!preview.value.valid) {
          return json({
            confirmationRequired: true,
            commandId,
            baseRevision: intent.baseRevision,
            preview: preview.value,
          });
        }
        const committed = await engine.edits.commit(intent, preview.value.previewHash);
        return committed.ok
          ? json({ preview: preview.value, commit: committed.value })
          : failure(committed.error.message);
      },
    },
  ];
}

type LibraryMomentHit = SearchHit & {
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  owningBookId: string;
  owningBookName: string;
};

interface LibraryMomentPage {
  bookId: string;
  name: string;
  hits: LibraryMomentHit[];
  coverage?: SearchCoverage;
  preparationJobs: SearchPreparationJob[];
  error?: string;
}

function preparingCoverage(
  coverage: SearchCoverage,
  preparationJobs: readonly SearchPreparationJob[],
): SearchCoverage {
  return preparationJobs.length === 0 ? coverage : { ...coverage, partialResults: true };
}

function hitInstant(hit: SearchHit): number {
  return hit.artifactCreatedAt ?? 0;
}

function compareLibraryHits(
  order: SearchQuery["order"],
): (left: LibraryMomentHit, right: LibraryMomentHit) => number {
  const direction = order === "oldest" ? -1 : 1;
  return (left, right) =>
    direction * (hitInstant(right) - hitInstant(left))
    || left.owningBookName.localeCompare(right.owningBookName)
    || left.artifactId.localeCompare(right.artifactId)
    || right.score - left.score
    || JSON.stringify(left.location).localeCompare(JSON.stringify(right.location));
}

async function searchBookMoments(
  books: BookManager,
  summary: { bookId: string; name: string },
  query: SearchQuery,
): Promise<LibraryMomentPage> {
  const empty = { bookId: summary.bookId, name: summary.name, hits: [], preparationJobs: [] };
  const managed = books.get(summary.bookId);
  if (!managed.ok) return { ...empty, error: managed.error.message };
  const engine = managed.value.engine;
  const result = engine.search.query(query);
  if (!result.ok) return { ...empty, error: result.error.message };
  const assets = await engine.withLocalMedia(() => buildAssetList(
    engine,
    summary.bookId,
    "newest",
  )).catch(() => []);
  const assetById = new Map(assets.map((asset) => [asset.artifact_id, asset]));
  return {
    ...empty,
    hits: result.value.hits.map((hit) => ({
      ...hit,
      mediaUrl: assetById.get(hit.artifactId)?.media_url ?? null,
      thumbnailUrl: assetById.get(hit.artifactId)?.thumbnail_url ?? null,
      owningBookId: summary.bookId,
      owningBookName: summary.name,
    })),
    coverage: result.value.coverage,
    preparationJobs: await searchPreparationJobs(engine, summary.bookId),
  };
}

function libraryCoverage(pages: readonly LibraryMomentPage[]) {
  const partialResults = pages.some((page) =>
    Boolean(page.error || page.preparationJobs.length > 0 || page.coverage?.partialResults));
  const sum = (count: (coverage: SearchCoverage) => number) =>
    pages.reduce((total, page) => total + (page.coverage ? count(page.coverage) : 0), 0);
  return {
    state: partialResults ? "partial" : "ready",
    partialResults,
    indexedArtifactCount: sum((coverage) => coverage.indexedArtifactCount),
    staleArtifactCount: sum((coverage) => coverage.staleArtifactCount),
    totalArtifactCount: sum((coverage) => coverage.totalArtifactCount),
    entryCount: sum((coverage) => coverage.entryCount),
    books: pages.map((page) => ({
      bookId: page.bookId,
      name: page.name,
      ...(page.coverage ? { coverage: page.coverage } : {}),
      ...(page.error ? { error: page.error } : {}),
    })),
  };
}

async function searchLibraryMoments(
  books: BookManager,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  await books.ready();
  const query = args.query as SearchQuery;
  const limit = Math.min(query.limit ?? 30, 100);
  const bookQuery: SearchQuery = { ...query, cursor: undefined, limit };
  const pages = await Promise.all(books.list().map((summary) =>
    searchBookMoments(books, summary, bookQuery)));
  const hits = pages
    .flatMap((page) => page.hits)
    .sort(compareLibraryHits(query.order));
  return json({
    hits: hits.slice(0, limit),
    preparationJobs: pages.flatMap((entry) => entry.preparationJobs),
    coverage: libraryCoverage(pages),
  });
}

function objectHashForHit(hit: SearchHit): string {
  return hit.location.kind === "timed"
    ? hit.location.range.objectHash
    : hit.location.objectHash;
}

function hitDurationFrames(
  hit: SearchHit,
  frameRate: { numerator: number; denominator: number },
  stillDurationFrames: number,
): number {
  return hit.location.kind === "timed"
    ? sourceTicksToSequenceFrames(
        hit.location.range.durationTicks,
        hit.location.range.timeBase,
        frameRate,
        "ceil",
      )
    : stillDurationFrames;
}

function isSlot(value: unknown): value is { row: number; column: number } {
  if (typeof value !== "object" || value === null) return false;
  const slot = value as Record<string, unknown>;
  return Number.isSafeInteger(slot.row)
    && Number.isSafeInteger(slot.column)
    && isNotebookGridSlot({
      row: Number(slot.row),
      column: Number(slot.column),
    });
}

function firstEmptyNotebookSlot(notebook: {
  cells: NotebookCell[];
}): { row: number; column: number } {
  return firstEmptyNotebookGridSlot(
    notebookOccupiedSlots(notebook.cells),
  );
}
