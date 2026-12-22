import { appState } from "./app-state.js";

export const DEFAULT_ANALYSIS_MODEL = "openai:gpt-5.6-sol";

export async function readAnalysisModel(): Promise<string> {
  return await appState.get<string>("analysisModel") ?? DEFAULT_ANALYSIS_MODEL;
}

export function saveAnalysisModel(id: string): Promise<void> {
  return appState.set("analysisModel", id);
}
