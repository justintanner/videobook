import { flow2ApiRefusal, withResponseRefusals } from "./provider-refusal.js";
import { createEndless as endless } from "@apicity/endless";
import { createOmkar as omkar } from "@apicity/omkar";
import { createTiktokCreativeCenter as tiktokCreativeCenter } from "@apicity/tiktok-creative-center";
import { createFreeMediaUpload as freemediaupload } from "@apicity/free-media-upload";
import { createKimiCoding as kimicoding } from "@apicity/kimicoding";
import { createXOAuth as xoauth } from "@apicity/x";
import { createX as x } from "@apicity/x";
import { createOpenAi as openai } from "@apicity/openai";
import { createXai as xai } from "@apicity/xai";
import { createKie as kie, uploadFile as kieUpload, submitMediaJob as submitKieMediaJob } from "@apicity/kie";
import { createFal as fal, uploadFile as falUpload } from "@apicity/fal";
import { createAlibaba as alibaba, uploadFile as alibabaUpload } from "@apicity/alibaba";
import { createAnthropic as anthropic } from "@apicity/anthropic";
import { createElevenLabs as elevenlabs } from "@apicity/elevenlabs";
import { createMachGen as machgen } from "@apicity/machgen";
import { createWaveSpeed as wavespeed } from "@apicity/wavespeed";
import { createNunchux as nunchux } from "@apicity/nunchux";
import { createGoogle as google } from "@apicity/google";
import { capturedProvider, withHarCapture, withProviderCall } from "./har-capture.js";
import { providerUsageFetch } from "./provider-usage.js";
import { flow2apiTransport } from "./media/flow2api-transport.js";
import { withFalStorageErrors } from "./jobs/_fal-shared.js";

export function createOpenAi(options: Parameters<typeof openai>[0]): ReturnType<typeof openai> {
  return capturedProvider("openai", (fetch) => {
    const provider = openai({ ...options, fetch });
    provider.post.v1.responses = withResponseRefusals("openai", provider.post.v1.responses);
    provider.post.v1.chat.completions = withResponseRefusals("openai", provider.post.v1.chat.completions);
    return provider;
  }, providerUsageFetch("openai", options.fetch));
}

export function createXai(options: Parameters<typeof xai>[0]): ReturnType<typeof xai> {
  return capturedProvider("xai", (fetch) => {
    const provider = xai({ ...options, fetch });
    provider.post.v1.responses = withResponseRefusals("xai", provider.post.v1.responses);
    provider.post.v1.chat.completions = withResponseRefusals("xai", provider.post.v1.chat.completions);
    return provider;
  }, providerUsageFetch("xai", options.fetch));
}

export function createAnthropic(options: Parameters<typeof anthropic>[0]): ReturnType<typeof anthropic> {
  return capturedProvider("anthropic", (fetch) => anthropic({ ...options, fetch }), providerUsageFetch("anthropic", options.fetch));
}

export function createKie(options: Parameters<typeof kie>[0]): ReturnType<typeof kie> {
  return capturedProvider("kie", (fetch) => kie({ ...options, fetch }), providerUsageFetch("kie", options.fetch));
}

export function createFal(options: Parameters<typeof fal>[0]): ReturnType<typeof fal> {
  return capturedProvider("fal", (fetch) => fal({ ...options, fetch }), providerUsageFetch("fal", options.fetch));
}

export function createAlibaba(options: Parameters<typeof alibaba>[0]): ReturnType<typeof alibaba> {
  return capturedProvider("alibaba", (fetch) => alibaba({ ...options, fetch }), providerUsageFetch("alibaba", options.fetch));
}

export function createElevenLabs(options: Parameters<typeof elevenlabs>[0]): ReturnType<typeof elevenlabs> {
  return capturedProvider("elevenlabs", (fetch) => elevenlabs({ ...options, fetch }), providerUsageFetch("elevenlabs", options.fetch));
}

export function createMachGen(options: NonNullable<Parameters<typeof machgen>[0]>): ReturnType<typeof machgen> {
  return capturedProvider("machgen", (fetch) => machgen({ ...options, fetch }), providerUsageFetch("machgen", options.fetch));
}

export function createWaveSpeed(options: NonNullable<Parameters<typeof wavespeed>[0]>): ReturnType<typeof wavespeed> {
  return capturedProvider("wavespeed", (fetch) => wavespeed({ ...options, fetch }), providerUsageFetch("wavespeed", options.fetch));
}

export function createNunchux(options: NonNullable<Parameters<typeof nunchux>[0]>): ReturnType<typeof nunchux> {
  return capturedProvider("nunchux", (fetch) => nunchux({ ...options, fetch }), providerUsageFetch("nunchux", options.fetch));
}

export function createGemini(options: Parameters<typeof google>[0]): ReturnType<typeof google> {
  return capturedProvider("google", (transport) => google({
    ...options,
    baseURL: options.baseURL ?? "https://generativelanguage.googleapis.com/v1beta",
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      url.pathname = url.pathname.replace("/publishers/google/models/", "/models/");
      return transport(input instanceof Request ? new Request(url, input) : url, init);
    },
  }), providerUsageFetch("google", options.fetch));
}

export function createGoogle(options: Parameters<typeof google>[0]): ReturnType<typeof google> {
  return capturedProvider("google", (fetch) => google({ ...options, fetch }), providerUsageFetch("google", options.fetch));
}

export function createX(options: Parameters<typeof x>[0]): ReturnType<typeof x> {
  return capturedProvider("x", (fetch) => x({ ...options, fetch }), options?.fetch);
}

export function createXOAuth(options: Parameters<typeof xoauth>[0]): ReturnType<typeof xoauth> {
  return capturedProvider("x", (fetch) => xoauth({ ...options, fetch }), options?.fetch);
}

export function createKimiCoding(options: Parameters<typeof kimicoding>[0]): ReturnType<typeof kimicoding> {
  return capturedProvider("kimicoding", (fetch) => kimicoding({ ...options, fetch }), options?.fetch);
}

export function createFreeMediaUpload(options: Parameters<typeof freemediaupload>[0] = {}): ReturnType<typeof freemediaupload> {
  return capturedProvider("free-media-upload", (fetch) => freemediaupload({ ...options, fetch }), options?.fetch);
}

export function uploadFalFile(options: Parameters<typeof fal>[0], input: Parameters<typeof falUpload>[1]): Promise<string> {
  return withHarCapture({ provider: "fal", endpoint: "storage.upload.initiate", input },
    (fetch) => falUpload(fal({ ...options, fetch: withFalStorageErrors(fetch) }), input), providerUsageFetch("fal", options.fetch));
}

export function uploadAlibabaFile(options: Parameters<typeof alibaba>[0], input: Parameters<typeof alibabaUpload>[1]): Promise<string> {
  return withHarCapture({ provider: "alibaba", endpoint: "api.v1.uploads", input },
    (fetch) => alibabaUpload(alibaba({ ...options, fetch }), input), providerUsageFetch("alibaba", options.fetch));
}

export function uploadKieFile(options: Parameters<typeof kie>[0], file: Blob, filename: string): Promise<string> {
  return withHarCapture({ provider: "kie", endpoint: "api.fileStreamUpload", input: { file, filename } },
    (fetch) => kieUpload(kie({ ...options, fetch }), file, filename), providerUsageFetch("kie", options.fetch));
}

export function submitMediaJob(...args: Parameters<typeof submitKieMediaJob>): ReturnType<typeof submitKieMediaJob> {
  const [provider, request, approval] = args;
  return withProviderCall(provider, { provider: "kie", endpoint: "api.v1.jobs.createTask", input: request },
    (original) => submitKieMediaJob(original, request, approval));
}

export function createEndless(options: Parameters<typeof endless>[0] = {}): ReturnType<typeof endless> {
  return capturedProvider("endless", (fetch) => endless({ ...options, fetch }), options.fetch);
}

export function createTiktokCreativeCenter(options: Parameters<typeof tiktokCreativeCenter>[0] = {}): ReturnType<typeof tiktokCreativeCenter> {
  return capturedProvider("tiktok-creative-center", (fetch) => tiktokCreativeCenter({ ...options, fetch }), options.fetch);
}

export function createOmkar(options: Parameters<typeof omkar>[0] = {}): ReturnType<typeof omkar> {
  return capturedProvider("omkar", (fetch) => omkar({ ...options, fetch }), options.fetch);
}

export interface Flow2ApiGenerateContentCall {
  baseURL: string;
  apiKey: string;
  model: string;
  request: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
}

export async function callFlow2ApiGenerateContent(call: Flow2ApiGenerateContentCall): Promise<Record<string, unknown>> {
  const endpoint = `v1beta.models.${call.model}.generateContent`;
  const url = `${call.baseURL.replace(/\/+$/u, "")}/v1beta/models/${encodeURIComponent(call.model)}:generateContent`;
  return withHarCapture(
    { provider: "flow2api", endpoint, input: call.request },
    async (transport) => {
      const controller = new AbortController();
      const onAbort = () => controller.abort(call.signal?.reason);
      if (call.signal?.aborted) controller.abort(call.signal.reason);
      else call.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error(`Flow2API request timed out after ${call.timeoutMs}ms`)), call.timeoutMs);
      try {
        const response = await transport(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": call.apiKey,
          },
          body: JSON.stringify(call.request),
          signal: controller.signal,
        });
        const text = await response.text();
        let parsed: Record<string, unknown> = {};
        if (text.trim()) {
          try {
            const decoded = JSON.parse(text);
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
              parsed = decoded as Record<string, unknown>;
            }
          } catch {
            void 0;
          }
        }
        if (!response.ok) {
          const nestedError = parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
            ? (parsed.error as { message?: unknown }).message
            : undefined;
          const detail = typeof nestedError === "string" && nestedError.trim()
            ? nestedError.trim()
            : typeof parsed.detail === "string" && parsed.detail.trim()
              ? parsed.detail.trim()
              : text.trim().slice(0, 400);
          const refusal = flow2ApiRefusal(detail, response.status);
          if (refusal) throw refusal;
          throw new Error(`Flow2API ${call.model} failed (${response.status})${detail ? `: ${detail}` : ""}`);
        }
        return parsed;
      } finally {
        clearTimeout(timer);
        call.signal?.removeEventListener("abort", onAbort);
      }
    },
    providerUsageFetch("flow2api", flow2apiTransport),
  );
}
