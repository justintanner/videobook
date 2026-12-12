import { DEFAULT_IMAGE_EDIT_MODEL_ID } from "../image-edit-default.js";
import { LIGHTNING_SCENE_MODEL, LIGHTNING_VIDEO_MODEL } from "../lightning-defaults.js";
import { providerEndpoints } from "./endpoints.js";
import type { ProviderId } from "./types.js";

export const FLOW2API_DEFAULT_IMAGE_MODEL = "flow2api:nano-banana-3";
export const FLOW2API_DEFAULT_VIDEO_MODEL = "flow2api:omni-1.2-flash";
export const FLOW2API_DEFAULT_IMAGE_EDIT_MODEL = "flow2api:nano-banana-3";

export function flow2apiBaseURL(): string | undefined {
  const raw = providerEndpoints().flow2apiBaseURL ?? process.env.FLOW2API_BASE_URL;
  const trimmed = raw?.trim().replace(/\/+$/u, "");
  return trimmed ? trimmed : undefined;
}

export function requireFlow2ApiBaseURL(): string {
  const baseURL = flow2apiBaseURL();
  if (!baseURL) throw new Error("FLOW2API_BASE_URL environment variable is not set");
  return baseURL;
}

function isFlow2ApiConfigured(): boolean {
  return Boolean(process.env.FLOW2API_API_KEY?.trim() && flow2apiBaseURL());
}

export function isProviderAvailable(provider: ProviderId | "local", envKey: string): boolean {
  if (provider === "local") return true;
  if (provider === "flow2api") return isFlow2ApiConfigured();
  return Boolean(process.env[envKey]?.trim());
}

export function defaultImageModelId(): string {
  return isFlow2ApiConfigured() ? FLOW2API_DEFAULT_IMAGE_MODEL : LIGHTNING_SCENE_MODEL;
}

export function defaultVideoModelId(): string {
  return isFlow2ApiConfigured() ? FLOW2API_DEFAULT_VIDEO_MODEL : LIGHTNING_VIDEO_MODEL;
}

export function defaultImageEditModelId(): string {
  return isFlow2ApiConfigured() ? FLOW2API_DEFAULT_IMAGE_EDIT_MODEL : DEFAULT_IMAGE_EDIT_MODEL_ID;
}
