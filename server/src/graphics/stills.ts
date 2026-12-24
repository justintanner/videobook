import type { GraphicsDocument, GraphicsLayer } from "./model.js";
import type { ResolvedGraphicsTiming } from "./timing.js";
import { resolveLayerTiming } from "./timing.js";

export type GraphicsStillGroup = { layerIds: string[]; timing: ResolvedGraphicsTiming };

function drawsSomething(layer: GraphicsLayer): boolean {
  if (!layer.visible) return false;
  if (layer.kind === "text") return layer.items.some((item) => item.text.trim().length > 0);
  if (layer.kind === "qr") return layer.url.length > 0;
  if (layer.kind === "scrim") return layer.strength > 0;
  return true;
}

function sameTiming(left: ResolvedGraphicsTiming, right: ResolvedGraphicsTiming): boolean {
  return left.start === right.start && left.end === right.end && left.fadeIn === right.fadeIn && left.fadeOut === right.fadeOut && left.enter === right.enter && left.exit === right.exit;
}

export function graphicsStillGroups(document: GraphicsDocument, durationSeconds: number): GraphicsStillGroup[] {
  const groups: GraphicsStillGroup[] = [];
  for (const layer of document.layers) {
    const timing = drawsSomething(layer) ? resolveLayerTiming(layer.timing, durationSeconds) : null;
    if (!timing) continue;
    const last = groups.at(-1);
    if (last && sameTiming(last.timing, timing)) last.layerIds.push(layer.id);
    else groups.push({ layerIds: [layer.id], timing });
  }
  return groups;
}
