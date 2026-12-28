import { createContext } from 'react'
import type { ComposerOutcome } from '@/components/videobook/CommandComposer'
import type { NotebookTimelineProps } from '@/components/videobook/NotebookTimeline'
import type { NotebookLinkBadge } from '@/videobook/notebook-link-groups'
import type { JobsRow, JobsRowAction } from '@/videobook/jobs-presentation'

export type MediaSlotOperation = 'attach' | 'upload'

export type MediaSlotState = {
  operation: MediaSlotOperation | null
  error: string | null
  fileName?: string
}

export type MediaSlotContextValue = {
  ready: boolean
  states: Record<string, MediaSlotState>
  onFile: (cellId: string, file: File) => void
  onFileError: (cellId: string, message: string) => void
  onOpenLibrary: (cellId: string) => void
}

export type CellContextMenuContextValue = {
  openCellId: string | null
  open: (
    cellId: string,
    position: { x: number; y: number },
    returnFocus: HTMLElement | null,
  ) => void
}

export const MediaSlotContext = createContext<MediaSlotContextValue>({
  ready: false,
  states: {},
  onFile: () => undefined,
  onFileError: () => undefined,
  onOpenLibrary: () => undefined,
})

export const CellRunContext = createContext<(
  cellId: string,
) => Promise<ComposerOutcome | undefined>>(
  async () => undefined,
)

export type CellActionsContextValue = {
  ready: boolean
  deleteCell: (cellId: string) => Promise<void>
  repairCell: (cellId: string) => Promise<void>
  retryCell: (cellId: string) => Promise<void>
  retryDownload: (jobId: number, useChromeProfile?: boolean) => Promise<void>
  setPostSource: (postCellId: string, sourceCellId: string) => Promise<void>
  retryPost: (postCellId: string) => Promise<void>
  downloadPost: (postCellId: string) => Promise<void>
}

export const CellActionsContext = createContext<CellActionsContextValue>({
  ready: false,
  deleteCell: async () => undefined,
  repairCell: async () => undefined,
  retryCell: async () => undefined,
  retryDownload: async () => undefined,
  setPostSource: async () => undefined,
  retryPost: async () => undefined,
  downloadPost: async () => undefined,
})

export const PrimaryCellContext = createContext<string | null>(null)

export type GenerationCatalogEntry = {
  title: string
  promptRequired: boolean
}

export const GenerationCatalogContext = createContext<ReadonlyMap<string, GenerationCatalogEntry>>(
  new Map(),
)

export const CellContextMenuContext = createContext<CellContextMenuContextValue>({
  openCellId: null,
  open: () => undefined,
})

export function cellContextMenuId(cellId: string): string {
  return `cell-context-menu-${cellId}`
}

export type TimelineContextValue = Omit<NotebookTimelineProps, 'address' | 'onSeek' | 'onPreview' | 'onRemove'> & {
  onSeek: (cellId: string, frame: number) => void
  onPreview: (cellId: string) => void
  onRemove: (cellId: string) => void
}

export const TimelineContext = createContext<TimelineContextValue | null>(null)

export const NotebookLinkBadgesContext = createContext<ReadonlyMap<string, readonly NotebookLinkBadge[]>>(new Map())

export type JobActionsContextValue = {
  ready: boolean
  busy: boolean
  pendingKeys: ReadonlySet<string>
  run: (row: JobsRow, action: JobsRowAction) => void
  dismiss: (keys: readonly string[]) => void
}

export const JobActionsContext = createContext<JobActionsContextValue>({
  ready: false,
  busy: false,
  pendingKeys: new Set(),
  run: () => undefined,
  dismiss: () => undefined,
})
