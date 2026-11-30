import { randomUUID } from "node:crypto";
import type { Engine } from "videobook-engine";
import { queue } from "../queue.js";
import { AutoEditServiceError, readAutoEditSource } from "./drafts.js";
import type { AutoEditLearnResult } from "./learn.js";
import { checkAutoEditStyleName, saveLearnedAutoEditStyle } from "./styles.js";

export const AUTO_EDIT_LEARN_JOB = "learn_auto_edit_style";
const LEARN_WAIT_MS = 11 * 60_000;

export interface AutoEditLearnJobPayload {
  type: typeof AUTO_EDIT_LEARN_JOB;
  bookId: string;
  referenceArtifactId: string;
  referenceHash: string;
  sourceArtifactId: string;
  sourceHash: string;
}

export type AutoEditLearnResponse = AutoEditLearnResult & {
  saved_style: { id: string; name: string } | null;
};

export async function requestAutoEditLearn(
  engine: Engine,
  input: { bookId: string; referenceArtifactId: string; sourceArtifactId: string; styleName?: string },
): Promise<AutoEditLearnResponse> {
  if (input.referenceArtifactId === input.sourceArtifactId) {
    throw new AutoEditServiceError("invalid", "Choose the reference edit and its raw source as two different videos.");
  }
  const styleName = input.styleName === undefined ? undefined : checkAutoEditStyleName(engine, input.styleName);
  const reference = await readAutoEditSource(engine, input.referenceArtifactId);
  const source = await readAutoEditSource(engine, input.sourceArtifactId);
  const payload: AutoEditLearnJobPayload = {
    type: AUTO_EDIT_LEARN_JOB,
    bookId: input.bookId,
    referenceArtifactId: reference.artifactId,
    referenceHash: reference.sourceHash,
    sourceArtifactId: source.artifactId,
    sourceHash: source.sourceHash,
  };
  const result = await queue.enqueueAndWait<AutoEditLearnResult>(
    `auto-edit-learn-${reference.artifactId}-${source.artifactId}-${randomUUID()}`,
    { ...payload },
    LEARN_WAIT_MS,
  );
  if (styleName === undefined) return { ...result, saved_style: null };
  const saved = await saveLearnedAutoEditStyle(engine, {
    name: styleName,
    style: result.style,
    preferences: result.preferences,
    learnedFrom: {
      referenceArtifactId: reference.artifactId,
      referenceHash: reference.sourceHash,
      sourceArtifactId: source.artifactId,
      sourceHash: source.sourceHash,
    },
  });
  return { ...result, saved_style: { id: saved.style.id, name: saved.style.name } };
}
