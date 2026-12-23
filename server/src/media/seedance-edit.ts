const SEEDANCE_EDIT_DESCRIPTION = "Edit video follows the source aspect ratio and duration. Connect one 4–30 second video plus optional image or audio references.";
const SEEDANCE_EXTEND_DESCRIPTION = "Extend video follows the source aspect ratio. Connect the video to continue plus optional image or audio references.";

const SEEDANCE_26_MODELS: ReadonlySet<unknown> = new Set(["kie:bytedance/seedance-2-6", "kie:bytedance/seedance-2-6-flash"]);

function takesSeedanceEdit(model: unknown): boolean {
  return model === "kie:bytedance/seedance-2-5" || SEEDANCE_26_MODELS.has(model);
}

export function isSeedanceEdit(model: string, mode: unknown): boolean {
  return takesSeedanceEdit(model) && mode === "v2v";
}

export function seedanceModeDescription(model: string, mode: unknown): string | undefined {
  if (isSeedanceEdit(model, mode)) return SEEDANCE_EDIT_DESCRIPTION;
  return SEEDANCE_26_MODELS.has(model) && mode === "extend" ? SEEDANCE_EXTEND_DESCRIPTION : undefined;
}

export function seedanceEditFailure(model: unknown, message: string): string {
  if (!takesSeedanceEdit(model) || !/video edit/i.test(message)) return message;
  return `${message} Select Edit video (mode v2v) with one 4–30 second source video; this sets aspect_ratio=adaptive and duration=-1. Review the preview before retrying.`;
}
