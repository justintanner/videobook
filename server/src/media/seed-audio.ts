export const SEED_AUDIO_15_DESCRIPTION = "Put every spoken word inside quotes in the prompt (for example, A narrator says: \"Hello.\"), alongside speaker, emotion, sound effect, or music cues. Prompts without quoted speech are rejected. Connect up to 6 reference voice clips (2–30 s each, 180 s total) or one scene image, never both.";

export function isSeedAudio15Model(model: string): boolean {
  return model === "kie:bytedance/seed-audio-1-5-text-to-audio" || model === "bytedance/seed-audio-1-5-text-to-audio";
}
