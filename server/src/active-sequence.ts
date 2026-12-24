import type {
  ClipPlacement,
  EditIntent,
  EditOperation,
  EditRestoreCommit,
  EditRestoreRequest,
  Engine,
  EngineError,
  Rational,
  Result,
  Sequence,
  SequenceClip,
  SequenceTrack,
  SequenceTrackKind,
} from "videobook-engine";
import { MVP_CONTRACT_VERSION } from "videobook-engine";
import { v7 as uuidv7 } from "uuid";

const ACTIVE_SEQUENCE_SETTINGS_KEY = "application.active_sequence_id.v1";
const ACTIVE_SEQUENCE_METADATA_KEY = "timeline.active_sequence_id";

export const SUPPORTED_SEQUENCE_FRAME_RATES = [24, 25, 30] as const;
export type SupportedSequenceFrameRate = (typeof SUPPORTED_SEQUENCE_FRAME_RATES)[number];

type FrameRateResult =
  | { ok: true; value: Sequence }
  | { ok: false; error: { message: string } };

interface StoredActiveSequenceMetadata {
  sequenceId?: unknown;
}

export function defaultDissolveDurationFrames(frameRate: Rational): number {
  return Math.max(1, Math.round(0.4 * frameRate.numerator / frameRate.denominator));
}

export function defaultStillDurationFrames(frameRate: Rational): number {
  return Math.max(1, Math.round(3 * frameRate.numerator / frameRate.denominator));
}

export function sequenceDurationFrames(sequence: Sequence): number {
  return Math.max(
    0,
    ...sequence.clips.map((clip) =>
      clip.timelineStartFrame + clip.durationFrames),
    ...sequence.captions.map((cue) =>
      cue.timelineStartFrame + cue.durationFrames),
  );
}

export function activeSequence(engine: Engine): Sequence {
  const configuredId = engine.settings.get<string>(ACTIVE_SEQUENCE_SETTINGS_KEY);
  if (typeof configuredId === "string" && configuredId.length > 0) {
    const found = engine.sequences.get(configuredId);
    if (found.ok) return found.value;
  }
  return engine.sequences.getPrimary();
}

export async function syncActiveSequenceSetting(engine: Engine): Promise<void> {
  const configuredId = engine.settings.get<string>(ACTIVE_SEQUENCE_SETTINGS_KEY);
  if (typeof configuredId === "string" && configuredId.length > 0) {
    if (engine.sequences.get(configuredId).ok) return;
  }
  const stored = await engine.metadata.book.read<StoredActiveSequenceMetadata>(ACTIVE_SEQUENCE_METADATA_KEY);
  if (!stored.ok || typeof stored.value?.sequenceId !== "string") return;
  if (!engine.sequences.get(stored.value.sequenceId).ok) return;
  engine.settings.set(ACTIVE_SEQUENCE_SETTINGS_KEY, stored.value.sequenceId);
}

function isEmptySequence(sequence: Sequence): boolean {
  return sequence.clips.length === 0
    && sequence.captions.length === 0
    && sequence.transitions.length === 0;
}

function hasExactFrameRate(sequence: Sequence, frameRate: SupportedSequenceFrameRate): boolean {
  return sequence.frameRate.numerator === frameRate && sequence.frameRate.denominator === 1;
}

function sequenceContentsSummary(sequence: Sequence): string {
  const parts: string[] = [];
  if (sequence.clips.length > 0) {
    parts.push(`${sequence.clips.length} ${sequence.clips.length === 1 ? "clip" : "clips"}`);
  }
  if (sequence.captions.length > 0) {
    parts.push(`${sequence.captions.length} ${sequence.captions.length === 1 ? "caption" : "captions"}`);
  }
  if (sequence.transitions.length > 0) {
    parts.push(`${sequence.transitions.length} ${sequence.transitions.length === 1 ? "transition" : "transitions"}`);
  }
  return parts.join(", ");
}

function tracksByKind(sequence: Sequence, kind: SequenceTrackKind): SequenceTrack[] {
  return sequence.tracks
    .filter((track) => track.kind === kind)
    .sort((left, right) => left.ordinal - right.ordinal);
}

function trackDiffers(source: SequenceTrack, target: SequenceTrack): boolean {
  if (source.name !== target.name || source.enabled !== target.enabled || source.locked !== target.locked) {
    return true;
  }
  if (source.kind === "audio" && target.kind === "audio") {
    return source.muted !== target.muted || source.solo !== target.solo;
  }
  return false;
}

async function copyTrackSettings(
  engine: Engine,
  source: Sequence,
  target: Sequence,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const kinds: readonly SequenceTrackKind[] = ["video", "audio", "caption"];
  for (const kind of kinds) {
    const sourceTracks = tracksByKind(source, kind);
    const targetTracks = tracksByKind(target, kind);
    for (let index = 0; index < Math.min(sourceTracks.length, targetTracks.length); index += 1) {
      const from = sourceTracks[index]!;
      const to = targetTracks[index]!;
      if (!trackDiffers(from, to)) continue;
      const updated = await engine.sequences.updateTrack(to.trackId, {
        name: from.name,
        enabled: from.enabled,
        locked: from.locked,
        ...(from.kind === "audio" ? { muted: from.muted, solo: from.solo } : {}),
      });
      if (!updated.ok) return { ok: false, message: updated.error.message };
    }
  }
  return { ok: true };
}

async function syncTargetSequenceShape(
  engine: Engine,
  source: Sequence,
  initialTarget: Sequence,
): Promise<{ ok: true; sequence: Sequence } | { ok: false; message: string }> {
  let target = initialTarget;
  if (target.width !== source.width || target.height !== source.height) {
    const resized = await engine.sequences.updateCanvas(target.sequenceId, {
      width: source.width,
      height: source.height,
    });
    if (!resized.ok) return { ok: false, message: resized.error.message };
    target = resized.value;
  }
  const kinds: readonly SequenceTrackKind[] = ["video", "audio", "caption"];
  for (const kind of kinds) {
    const desired = tracksByKind(source, kind);
    let current = tracksByKind(target, kind);
    while (current.length < desired.length) {
      const next = desired[current.length]!;
      const added = await engine.sequences.addTrack(target.sequenceId, {
        kind,
        name: next.name,
      });
      if (!added.ok) return { ok: false, message: added.error.message };
      target = added.value;
      current = tracksByKind(target, kind);
    }
    while (current.length > desired.length) {
      const extra = current[current.length - 1]!;
      const removed = await engine.sequences.removeTrack(extra.trackId);
      if (!removed.ok) return { ok: false, message: removed.error.message };
      target = removed.value;
      current = tracksByKind(target, kind);
    }
  }
  const copied = await copyTrackSettings(engine, source, target);
  if (!copied.ok) return copied;
  const fresh = engine.sequences.get(target.sequenceId);
  return fresh.ok
    ? { ok: true, sequence: fresh.value }
    : { ok: false, message: fresh.error.message };
}

async function cleanupEmptySequence(engine: Engine, sequenceId: string, primaryId: string): Promise<void> {
  if (sequenceId === primaryId) return;
  await engine.sequences.delete(sequenceId);
}

export async function setSequenceFrameRate(
  engine: Engine,
  frameRate: SupportedSequenceFrameRate,
): Promise<FrameRateResult> {
  const current = activeSequence(engine);
  if (hasExactFrameRate(current, frameRate)) {
    return { ok: true, value: current };
  }
  if (!isEmptySequence(current)) {
    const currentFps = parseFloat((current.frameRate.numerator / current.frameRate.denominator).toFixed(2));
    return {
      ok: false,
      error: {
        message: `Cannot change timeline frame rate from ${currentFps} fps to ${frameRate} fps while the timeline holds ${sequenceContentsSummary(current)}. Remove all clips and captions from the timeline first, or create a new book and set its frame rate before placing clips.`,
      },
    };
  }
  const primary = engine.sequences.getPrimary();
  if (hasExactFrameRate(primary, frameRate) && isEmptySequence(primary)) {
    const synced = await syncTargetSequenceShape(engine, current, primary);
    if (synced.ok) {
      const deletedMetadata = await engine.metadata.book.delete(ACTIVE_SEQUENCE_METADATA_KEY);
      if (!deletedMetadata.ok) {
        return { ok: false, error: { message: deletedMetadata.error.message } };
      }
      const deletedSetting = engine.settings.delete(ACTIVE_SEQUENCE_SETTINGS_KEY);
      if (!deletedSetting.ok) {
        return { ok: false, error: { message: deletedSetting.error.message } };
      }
      await cleanupEmptySequence(engine, current.sequenceId, primary.sequenceId);
      return { ok: true, value: engine.sequences.getPrimary() };
    }
  }
  const created = await engine.sequences.create({
    name: current.name,
    width: current.width,
    height: current.height,
    pixelAspect: current.pixelAspect,
    frameRate: { numerator: frameRate, denominator: 1 },
    audioSampleRateHz: current.audioSampleRateHz,
    audioChannelLayout: current.audioChannelLayout,
    backgroundRgba: current.backgroundRgba,
    videoTrackCount: tracksByKind(current, "video").length,
    audioTrackCount: tracksByKind(current, "audio").length,
    captionTrackCount: tracksByKind(current, "caption").length,
  });
  if (!created.ok) {
    return { ok: false, error: { message: created.error.message } };
  }
  const copied = await copyTrackSettings(engine, current, created.value);
  if (!copied.ok) {
    await engine.sequences.delete(created.value.sequenceId);
    return { ok: false, error: { message: copied.message } };
  }
  const written = await engine.metadata.book.write(ACTIVE_SEQUENCE_METADATA_KEY, {
    sequenceId: created.value.sequenceId,
  });
  if (!written.ok) {
    await engine.sequences.delete(created.value.sequenceId);
    return { ok: false, error: { message: written.error.message } };
  }
  const saved = engine.settings.set(ACTIVE_SEQUENCE_SETTINGS_KEY, created.value.sequenceId);
  if (!saved.ok) {
    return { ok: false, error: { message: saved.error.message } };
  }
  await cleanupEmptySequence(engine, current.sequenceId, primary.sequenceId);
  const fresh = engine.sequences.get(created.value.sequenceId);
  return fresh.ok
    ? { ok: true, value: fresh.value }
    : { ok: false, error: { message: fresh.error.message } };
}

function placementFromClip(clip: SequenceClip): ClipPlacement {
  return {
    trackId: clip.trackId,
    timelineStartFrame: clip.timelineStartFrame,
    durationFrames: clip.durationFrames,
    source: clip.source,
    ...("speed" in clip ? { speed: clip.speed, reverse: clip.reverse, audioPolicy: clip.audioPolicy } : {}),
    ...(clip.transform ? { transform: clip.transform } : {}),
    ...(clip.audio ? { audio: clip.audio } : {}),
  };
}

function matchingCommitActionId(
  engine: Engine,
  sequenceId: string,
  targetRevision: string,
): string | undefined {
  for (const revision of engine.history.revisions(200)) {
    if (revision.hash !== targetRevision && !revision.hash.startsWith(targetRevision)) continue;
    if (revision.operation !== "commit_edit") return undefined;
    if (revision.details?.sequenceId !== sequenceId) return undefined;
    return typeof revision.details.actionId === "string" ? revision.details.actionId : undefined;
  }
  return undefined;
}

export async function restoreActiveSequence(
  engine: Engine,
  request: EditRestoreRequest,
): Promise<Result<EditRestoreCommit, EngineError>> {
  if (request.targetActionId || !request.targetRevision) {
    return await engine.edits.restore(request);
  }
  const current = activeSequence(engine);
  const primary = engine.sequences.getPrimary();
  if (current.sequenceId === primary.sequenceId) {
    return await engine.edits.restore(request);
  }
  const actionId = matchingCommitActionId(engine, current.sequenceId, request.targetRevision);
  if (actionId) {
    return await engine.edits.restore({
      targetActionId: actionId,
      baseRevision: request.baseRevision,
      actor: request.actor,
      sourceSurface: request.sourceSurface,
    });
  }
  if (request.baseRevision !== engine.head) {
    return {
      ok: false,
      error: {
        code: "STALE_REVISION",
        message: "Restore base revision is stale",
        details: {
          baseRevision: request.baseRevision,
          currentRevision: engine.head,
        },
      },
    };
  }
  const target = engine.sequences.getAtRevision(current.sequenceId, request.targetRevision);
  if (!target.ok) return target;
  const operations: EditOperation[] = [
    ...current.transitions.map((transition): EditOperation => ({
      kind: "set-transition",
      outgoingClipId: transition.outgoingClipId,
      incomingClipId: transition.incomingClipId,
      transition: null,
    })),
    ...current.clips.map((clip): EditOperation => ({
      kind: "remove-clip",
      clipId: clip.clipId,
      ripple: false,
    })),
    ...target.value.clips.map((clip): EditOperation => ({
      kind: "insert-clip",
      clipId: clip.clipId,
      mode: "overwrite",
      placement: placementFromClip(clip),
    })),
    ...target.value.transitions.map((transition): EditOperation => ({
      kind: "set-transition",
      outgoingClipId: transition.outgoingClipId,
      incomingClipId: transition.incomingClipId,
      transition,
    })),
    ...target.value.captions.map((cue): EditOperation => ({
      kind: "upsert-caption-cue",
      cue,
    })),
  ];
  if (operations.length === 0) {
    return {
      ok: true,
      value: {
        actionId: uuidv7(),
        restoredFromRevision: request.targetRevision,
        revision: current.revision,
        sequence: current,
      },
    };
  }
  const intent: EditIntent = {
    intentVersion: MVP_CONTRACT_VERSION,
    commandId: uuidv7(),
    sequenceId: current.sequenceId,
    baseRevision: request.baseRevision,
    actor: request.actor,
    sourceSurface: request.sourceSurface,
    confirmationPolicy: "always",
    operations,
  };
  const preview = engine.edits.preview(intent);
  if (!preview.ok) return preview;
  if (!preview.value.valid) {
    return {
      ok: false,
      error: {
        code: "ACTION_CONFLICT",
        message: preview.value.conflicts.map((conflict) => conflict.message).join("; ")
          || "Sequence restore conflicts with the current sequence",
      },
    };
  }
  const committed = await engine.edits.commit(intent, preview.value.previewHash);
  if (!committed.ok) return committed;
  return {
    ok: true,
    value: {
      actionId: committed.value.actionId,
      restoredFromRevision: request.targetRevision,
      revision: committed.value.revision,
      sequence: committed.value.sequence,
    },
  };
}
