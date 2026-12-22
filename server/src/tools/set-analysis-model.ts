import { z } from "zod";
import { saveAnalysisModel } from "../analysis-settings.js";
import { ANALYSIS_MODEL_OPTIONS, chatRouteAvailable, chatModelCatalog } from "../chat-models.js";
import { toolError } from "./_shared.js";
import type { ToolDef } from "./tool-def.js";

export function setAnalysisModelDef(): ToolDef {
  return {
    name: "set_analysis_model",
    description: "Choose the provider and model for future text and vision analysis across all projects on this server.",
    audience: "app",
    scope: "global",
    schema: { model: z.enum(ANALYSIS_MODEL_OPTIONS.map((route) => route.id)) },
    handler: async ({ model }) => {
      const route = ANALYSIS_MODEL_OPTIONS.find((option) => option.id === model);
      if (!route) return toolError("Unknown analysis model.");
      if (!chatRouteAvailable(route)) return toolError(`Set ${route.credential} to use ${route.providerLabel}.`);
      try {
        await saveAnalysisModel(route.id);
        return { content: [{ type: "text", text: JSON.stringify(chatModelCatalog(route.id)) }] };
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
