import type { NotebookCellType } from 'videobook-engine'
import { cellTypeLabel } from './notebook-cell-presentation'
import { isNotebookGenerationCellType } from './notebook-cell-types'
import { notebookCellWireFamily, type NotebookWireFamily } from './notebook-wiring'
import { nonBlankStringValue } from './value-decoders'

export type NotebookCellRoleTone = Exclude<NotebookWireFamily, 'prompt'> | 'neutral'

export interface NotebookCellRole {
  label: string
  tone: NotebookCellRoleTone
}

export interface NotebookCellRoleInput {
  kind: NotebookCellType
  inputs?: Record<string, unknown>
  takeNumber: number | null
  derivedStep: string | null
  platform: string | null
  hasParent: boolean
}

const generatorLabels: Partial<Record<NotebookCellType, string>> = {
  generate_image: 'Gen image',
  generate_video: 'Gen video',
  generate_audio: 'Gen audio',
}

const kindLabels: Partial<Record<NotebookCellType, string>> = {
  video: 'Video',
  image: 'Image',
  audio: 'Audio',
  prompt: 'Note',
  character: 'Character',
  analyze: 'Analyze',
  analysis: 'Analysis',
  extract_audio: 'Extract audio',
  split_video: 'Split',
  concat: 'Concat',
  splice: 'Splice',
}

const stepByMediaRole: Readonly<Record<string, string>> = {
  'cut-clip-output': 'Trim',
  'extract-frame-output': 'Frame',
  'extract-audio-output': 'Audio track',
}

const stepByOperation: Readonly<Record<string, string>> = {
  trim_video: 'Trim',
  crop_video: 'Crop',
  reverse_video: 'Reverse',
  change_speed: 'Speed',
  make_cover_song: 'Cover',
}

const sourceKinds: ReadonlySet<NotebookCellType> = new Set(['video', 'image', 'audio'])

function roleTone(kind: NotebookCellType): NotebookCellRoleTone {
  const family = notebookCellWireFamily(kind)
  return family === 'prompt' ? 'neutral' : family
}

function derivedRoleLabel(input: NotebookCellRoleInput): string | null {
  const mediaRole = nonBlankStringValue(input.inputs?.mediaRole)
  if (mediaRole === 'cut-clip-output' && input.inputs?.removeAudio === true) return 'Muted'
  if (mediaRole && stepByMediaRole[mediaRole]) return stepByMediaRole[mediaRole]
  if (input.derivedStep) return input.derivedStep
  const operation = nonBlankStringValue(input.inputs?.sourceOperation)
  return operation ? stepByOperation[operation] ?? null : null
}

export function notebookCellRole(input: NotebookCellRoleInput): NotebookCellRole {
  const tone = roleTone(input.kind)
  if (input.kind === 'post') {
    return { label: input.platform ? `Post · ${input.platform}` : 'Post', tone: 'post' }
  }
  const generator = generatorLabels[input.kind]
  if (generator && isNotebookGenerationCellType(input.kind)) return { label: generator, tone }
  if (input.takeNumber !== null) return { label: `Take #${input.takeNumber}`, tone }
  const derived = derivedRoleLabel(input)
  if (derived) return { label: derived, tone }
  if (sourceKinds.has(input.kind) && !input.hasParent) return { label: 'Source', tone: 'neutral' }
  return { label: kindLabels[input.kind] ?? cellTypeLabel(input.kind), tone }
}
