import type { NotebookFrameCommand } from './notebook-frame-command'

const LAST_FRAME_LEAD_SECONDS = 0.05

export function notebookFrameSeconds(
  command: NotebookFrameCommand,
  durationSeconds: number | null,
): number | null {
  if (command.frameMode === 'first') return 0
  if (command.frameMode === 'time') return command.timestampSeconds ?? 0
  if (durationSeconds === null || durationSeconds <= 0) return null
  return Math.max(0, durationSeconds - LAST_FRAME_LEAD_SECONDS)
}
