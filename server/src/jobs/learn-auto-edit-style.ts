import type { Engine } from "videobook-engine";
import { readAutoEditSource } from "../auto-edit/drafts.js";
import { learnAutoEditStyle } from "../auto-edit/learn.js";
import { AUTO_EDIT_LEARN_JOB, type AutoEditLearnJobPayload } from "../auto-edit/learn-request.js";
import { registerJobHandler } from "../queue.js";

async function runLearnAutoEditStyle(engine: Engine, payload: AutoEditLearnJobPayload, signal: AbortSignal) {
  const reference = await readAutoEditSource(engine, payload.referenceArtifactId);
  const source = await readAutoEditSource(engine, payload.sourceArtifactId);
  if (reference.sourceHash !== payload.referenceHash || source.sourceHash !== payload.sourceHash) {
    throw new Error("A video changed before learning started. Try learning the style again.");
  }
  return learnAutoEditStyle(reference, source, signal);
}

export function registerLearnAutoEditStyleJob(engine: Engine): void {
  registerJobHandler(AUTO_EDIT_LEARN_JOB, (payload, ctx) =>
    runLearnAutoEditStyle(engine, payload as unknown as AutoEditLearnJobPayload, ctx.signal),
  );
}
