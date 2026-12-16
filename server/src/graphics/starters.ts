import type { LightningWatermarkProfile } from "../lightning-defaults.js";
import { LIGHTNING_WATERMARK_PROFILE } from "../lightning-defaults.js";
import type {
  GraphicsAccent,
  GraphicsDocument,
  GraphicsFontPreset,
  GraphicsFrame,
  GraphicsLayerInput,
  GraphicsTextItemInput,
  GraphicsTextLayerInput,
  GraphicsTextSlot,
} from "./model.js";
import { graphicsDocumentFromLayers } from "./model.js";
import type { WatermarkDocumentOverrides } from "./watermark-profile.js";
import { watermarkDocumentFromProfile, watermarkLayerInputs } from "./watermark-profile.js";
import { bottomLeftBlock, titleHandleItem } from "./title-block.js";

export type GraphicsStarterId = "tiktok-title" | "lower-third" | "headline" | "credit" | "watermark";

export type GraphicsStarter = {
  id: GraphicsStarterId;
  name: string;
  build: (frame: GraphicsFrame, profile?: LightningWatermarkProfile) => GraphicsDocument;
};

export const DEFAULT_GRAPHICS_STARTER_ID: GraphicsStarterId = "tiktok-title";

const WHITE = "#FFFFFF";
const SHADE = "#000000";
const TITLE_GAP = 0.02;
const TITLE_OPACITY = 0.8;
const STARTER_FONT: GraphicsFontPreset = "heavy";
const HEADLINE_ACCENT: GraphicsAccent = "brush";

function slotItem(slot: GraphicsTextSlot, size: number, overrides: GraphicsTextItemInput): GraphicsTextItemInput {
  return {
    text: "",
    slot,
    font: STARTER_FONT,
    size,
    color: WHITE,
    case: "none",
    icon: null,
    accent: "none",
    outline: false,
    shadow: true,
    ...overrides,
  };
}

function edgeShade(edge: "top" | "bottom", height: number, strength: number): GraphicsLayerInput {
  return { kind: "scrim", name: "Shade", edge, height, color: SHADE, strength };
}

function titleItems(): GraphicsTextItemInput[] {
  return [
    slotItem("headline", 0.09, { maxLines: 3, accent: HEADLINE_ACCENT }),
    slotItem("secondary", 0.045, { maxLines: 2 }),
  ];
}

function titleShade(): GraphicsLayerInput {
  return edgeShade("bottom", 0.5, 0.75);
}

function tiktokTitleLayers(): GraphicsLayerInput[] {
  return [titleShade(), bottomLeftBlock("Title", TITLE_GAP, titleItems())];
}

function tiktokTitle(_frame: GraphicsFrame, profile: LightningWatermarkProfile = LIGHTNING_WATERMARK_PROFILE): GraphicsDocument {
  return graphicsDocumentFromLayers([
    titleShade(),
    { ...bottomLeftBlock("Title", TITLE_GAP, [titleHandleItem(profile), ...titleItems()]), opacity: TITLE_OPACITY },
  ]);
}

export function platformWatermarkDocument(
  profile: LightningWatermarkProfile,
  frame: GraphicsFrame,
  overrides: WatermarkDocumentOverrides,
): GraphicsDocument {
  const watermark = watermarkLayerInputs(profile, frame, overrides);
  const placement = overrides.handlePlacement ?? profile.handlePlacement;
  if (placement === "above-title") {
    const handle = watermark.find((layer) => layer.kind === "text");
    const title = bottomLeftBlock("Title", TITLE_GAP, [...(handle?.kind === "text" ? handle.items ?? [] : []), ...titleItems()]);
    return graphicsDocumentFromLayers([titleShade(), title, ...watermark.filter((layer) => layer.kind !== "text")]);
  }
  return graphicsDocumentFromLayers(profile.platform === "tiktok" ? [...tiktokTitleLayers(), ...watermark] : watermark);
}

export type GraphicsBlockSlot = "headline" | "secondary" | "credit";
export type GraphicsBlockText = Partial<Record<GraphicsBlockSlot, string>>;

export const GRAPHICS_BLOCK_SLOTS: readonly GraphicsBlockSlot[] = ["headline", "secondary", "credit"];
const LOWER_THIRD_GAP = 0.016;

const LOWER_THIRD_ITEMS: Record<GraphicsBlockSlot, GraphicsTextItemInput> = {
  headline: slotItem("headline", 0.068, { maxLines: 4, accent: HEADLINE_ACCENT }),
  secondary: slotItem("secondary", 0.044, { maxLines: 2 }),
  credit: slotItem("credit", 0.03, { maxLines: 1, icon: "camera" }),
};

function lowerThird(): GraphicsDocument {
  return graphicsDocumentFromLayers([
    edgeShade("bottom", 0.45, 0.75),
    bottomLeftBlock("Lower third", LOWER_THIRD_GAP, GRAPHICS_BLOCK_SLOTS.map((slot) => LOWER_THIRD_ITEMS[slot])),
  ]);
}

export function graphicsSlotItemInput(slot: GraphicsBlockSlot): GraphicsTextItemInput {
  return LOWER_THIRD_ITEMS[slot];
}

export function graphicsSlotBlock(text: GraphicsBlockText): GraphicsTextLayerInput | null {
  const items = GRAPHICS_BLOCK_SLOTS.flatMap((slot) => {
    const value = text[slot];
    return value === undefined ? [] : [{ ...LOWER_THIRD_ITEMS[slot], text: value }];
  });
  return items.length > 0 ? bottomLeftBlock("Title", LOWER_THIRD_GAP, items) : null;
}

function headline(): GraphicsDocument {
  return graphicsDocumentFromLayers([
    edgeShade("top", 0.35, 0.6),
    {
      kind: "text",
      name: "Headline",
      position: { anchor: "top", x: 0.5, y: 0, space: "safe" },
      width: 0.9,
      align: "center",
      gap: 0.012,
      plate: null,
      items: [slotItem("headline", 0.08, { maxLines: 3, font: "display", case: "upper" })],
    },
  ]);
}

function credit(): GraphicsDocument {
  const plate = { color: SHADE, opacity: 0.55, paddingX: 0.014, paddingY: 0.008, radius: 1, border: false };
  return graphicsDocumentFromLayers([
    bottomLeftBlock("Credit", 0, [slotItem("credit", 0.03, { maxLines: 1, icon: "camera", shadow: false })], plate),
  ]);
}

function watermark(frame: GraphicsFrame, profile: LightningWatermarkProfile = LIGHTNING_WATERMARK_PROFILE): GraphicsDocument {
  return watermarkDocumentFromProfile(profile, frame, { includeQr: true });
}

export const GRAPHICS_STARTERS: readonly GraphicsStarter[] = [
  { id: "tiktok-title", name: "TikTok title", build: tiktokTitle },
  { id: "lower-third", name: "Lower third", build: lowerThird },
  { id: "headline", name: "Headline", build: headline },
  { id: "credit", name: "Credit", build: credit },
  { id: "watermark", name: "Watermark", build: watermark },
];
