/**
 * Display labels for generated artifacts.
 *
 * Labels are free text: never parsed, never matched, never a lookup key.
 * They exist so a person scanning the library can tell one render from
 * another, so they read as prose rather than as the hyphenated identifiers
 * the old slug scheme required.
 */

const MAX_SUMMARY_CHARS = 60;
const FULL_ARTIFACT_UUID = /@?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const CLIPPED_ARTIFACT_UUID = /@[0-9a-f]{8}-(?:[0-9a-f-]+)?(?:…|\.{3})?/giu;
const ANY_ARTIFACT_UUID = /(?:@?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|@[0-9a-f]{8}-(?:[0-9a-f-]+)?(?:…|\.{3})?)/iu;

function stripArtifactUuids(value: string): string {
  return value
    .replace(FULL_ARTIFACT_UUID, "")
    .replace(CLIPPED_ARTIFACT_UUID, "")
    .replace(/\s+/gu, " ")
    .replace(/\s+([,.;:!?])/gu, "$1")
    .trim();
}

export function sanitizeArtifactLabel(label: string | null | undefined): string {
  const raw = (label ?? "").trim();
  if (!raw) return "";
  const parts = raw.split(" — ");
  if (parts.length > 1 && parts.some((part) => ANY_ARTIFACT_UUID.test(part))) {
    const cleanParts = parts
      .filter((part) => !ANY_ARTIFACT_UUID.test(part))
      .map((part) => part.replace(/\s+/gu, " ").trim())
      .filter(Boolean);
    if (cleanParts.length > 0) return cleanParts.join(" — ");
  }
  return parts
    .map((part) => stripArtifactUuids(part))
    .filter(Boolean)
    .join(" — ");
}

export function renderLabel(
  source: string | null | undefined,
  suffix: string,
  fallback = "Video",
): string {
  const stem = sanitizeArtifactLabel(source) || fallback;
  return `${stem} — ${suffix}`;
}

/** Collapse a prompt to a short, readable fragment. */
export function promptSummary(
  prompt: string | undefined,
  maxChars: number = MAX_SUMMARY_CHARS,
): string {
  const text = stripArtifactUuids(prompt ?? "");
  if (text.length <= maxChars) return text;
  const clipped = text.slice(0, maxChars);
  const lastSpace = clipped.lastIndexOf(" ");
  return `${(lastSpace > maxChars / 2 ? clipped.slice(0, lastSpace) : clipped).trimEnd()}…`;
}

/**
 * Label for a generation output, e.g.
 * `kling-3.0/video — a cat dancing in the rain`.
 * Falls back to the model alone when there is no prompt to summarize.
 */
export function generationLabel(model: string, prompt?: string): string {
  const summary = promptSummary(prompt);
  return summary ? `${model} — ${summary}` : model;
}

/**
 * Label for an artifact derived from another one, e.g.
 * `upscaled — beach sunset`. `source` is the upstream artifact's label,
 * falling back to its id when it has none.
 */
export function derivedLabel(operation: string, source: string | undefined): string {
  const stem = sanitizeArtifactLabel(source);
  return stem ? `${operation} — ${stem}` : operation;
}

export function dubLabel(source: string | undefined, language: string): string {
  const stem = promptSummary(source);
  return stem ? `${stem} · ${language} dub` : `${language} dub`;
}
