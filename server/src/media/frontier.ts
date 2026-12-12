import { FRONTIER, formatFrontierPrice, frontier } from "@apicity/cost";
import type { FrontierRow, FrontierType } from "@apicity/cost";
import { MODEL_ENTRIES } from "./catalog.js";

export const IMAGE_VIDEO_FRONTIER_TYPES = ["t2i", "i2i", "t2v", "i2v", "v2v", "r2v"] as const satisfies readonly FrontierType[];

export type ImageVideoFrontierType = typeof IMAGE_VIDEO_FRONTIER_TYPES[number];

export interface ModelFrontierRanking {
  type: ImageVideoFrontierType;
  rank: number;
  elo: number;
  priceLabel: string;
  sourceUrl: string;
  capturedOn: string;
}

export function frontierCatalogId(row: FrontierRow): string | null {
  const endpoint = FRONTIER[row.type].entries.find((entry) => entry.rank === row.rank && entry.model === row.model)?.endpoints
    .find((endpoint) => endpoint.provider === row.provider && endpoint.dotPath === row.dotPath && endpoint.modelId === row.modelId);
  const apiId = row.modelId ?? (row.provider === "fal" || row.provider === "wavespeed" || row.provider === "nunchux" ? endpoint?.pricingKey : undefined);
  const adapter = row.adapter ? `/${row.adapter}` : "";
  return apiId && apiId !== "unpriced" ? `${row.provider}:${apiId}${adapter}` : null;
}

const rankings = new Map<string, ModelFrontierRanking[]>();
for (const type of IMAGE_VIDEO_FRONTIER_TYPES) {
  for (const row of frontier(type)) {
    if (row.elo === undefined) continue;
    const id = frontierCatalogId(row);
    if (!id || !MODEL_ENTRIES.some((entry) => entry.id === id)) continue;
    const previous = rankings.get(id) ?? [];
    if (previous.some((entry) => entry.type === type)) continue;
    rankings.set(id, [...previous, {
      type,
      rank: row.rank,
      elo: row.elo,
      priceLabel: formatFrontierPrice(row.price),
      sourceUrl: FRONTIER[type].sourceUrl,
      capturedOn: FRONTIER[type].capturedOn,
    }]);
  }
}

export function modelFrontierRankings(id: string): readonly ModelFrontierRanking[] {
  return rankings.get(id) ?? [];
}
