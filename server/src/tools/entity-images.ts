import type { Engine, NotebookDocument } from "videobook-engine";
import { resolveNotebookArtifactReference } from "../notebook-reference-resolver.js";

type CharacterImageResolution =
  | { ok: true; imageIds: string[] }
  | { ok: false; message: string };

type ImageReference =
  | { ok: true; imageId: string }
  | { ok: false; message: string };

function resolveImageReference(
  engine: Engine,
  documents: readonly NotebookDocument[],
  reference: string,
): ImageReference {
  const resolved = resolveNotebookArtifactReference({ engine, documents, reference });
  if ("code" in resolved && resolved.code === "ambiguous") {
    return { ok: false, message: `${resolved.mention} matches cells in more than one notebook; pass the image asset id` };
  }
  if ("code" in resolved) return { ok: false, message: resolved.message };
  const artifact = engine.artifacts.get(resolved.artifactId);
  if (!artifact.ok) return { ok: false, message: `Image asset ${reference} was not found` };
  if (artifact.value.kind !== "image") {
    return { ok: false, message: `${reference} is a ${artifact.value.kind} asset, not an image` };
  }
  return { ok: true, imageId: resolved.artifactId };
}

export function resolveCharacterImageIds(
  engine: Engine,
  references: readonly string[],
): CharacterImageResolution {
  const documents = engine.notebooks.list();
  const imageIds: string[] = [];
  for (const reference of references) {
    const image = resolveImageReference(engine, documents, reference);
    if (!image.ok) return image;
    if (imageIds.includes(image.imageId)) {
      return { ok: false, message: `Image asset ${reference} is listed more than once` };
    }
    imageIds.push(image.imageId);
  }
  return { ok: true, imageIds };
}
