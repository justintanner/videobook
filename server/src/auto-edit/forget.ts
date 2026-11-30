import type { Engine } from "videobook-engine";
import { deleteAutoEditDraft, forgetAutoEditRenders } from "./drafts.js";
import { forgetAutoEditStyleOrigins } from "./styles.js";

export async function forgetAutoEditState(engine: Engine, artifactId: string): Promise<void> {
  deleteAutoEditDraft(engine, artifactId);
  forgetAutoEditRenders(engine, artifactId);
  await forgetAutoEditStyleOrigins(engine, artifactId);
}
