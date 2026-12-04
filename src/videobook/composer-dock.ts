export const COMPOSER_DOCK_HIDE_LABEL = 'Collapse chat'
export const COMPOSER_DOCK_MAX_PX = 560
export const COMPOSER_DOCK_MAX_DVH = 56
export const COMPOSER_DOCK_HEADER_PX = 40
const COMPOSER_MEDIA_ROW_PAD_PX = 24

export function composerDockHeightPx(viewportHeightPx: number): number {
  return Math.min(
    COMPOSER_DOCK_MAX_PX,
    (COMPOSER_DOCK_MAX_DVH * viewportHeightPx) / 100,
  )
}

export function composerMediaRowHeightPx(viewportHeightPx: number): number {
  return composerDockHeightPx(viewportHeightPx)
    - COMPOSER_DOCK_HEADER_PX
    - COMPOSER_MEDIA_ROW_PAD_PX
}

type ComposerDockOpenReason =
  | 'selection'
  | 'action'
  | 'expand'
  | 'reopen'
  | 'completion'
  | 'poll'

export function composerDockShouldOpen(reason: ComposerDockOpenReason): boolean {
  return reason === 'selection'
    || reason === 'action'
    || reason === 'expand'
    || reason === 'reopen'
}

export function notebookCreatedCellIds(
  before: { id: string; cells: readonly { id: string }[] } | null,
  after: { id: string; cells: readonly { id: string }[] } | null | undefined,
): string[] {
  if (!before || !after || before.id !== after.id) return []
  const existingIds = new Set(before.cells.map((cell) => cell.id))
  return after.cells.filter((cell) => !existingIds.has(cell.id)).map((cell) => cell.id)
}

export function composerDockDraftKey(
  bookId: string,
  target: string | null | undefined,
): string {
  return `${bookId}:${target ?? 'chat'}`
}

export function composerDockReviewPriority(hasPendingReview: boolean): boolean {
  return hasPendingReview
}

export function hideComposerDock(options: {
  setOpen: (open: boolean) => void
  stopVoice?: () => void
  pauseMedia?: () => void
  dismissPending?: () => void
  apply?: () => void
  save?: () => void
  cancel?: () => void
}): void {
  options.stopVoice?.()
  options.pauseMedia?.()
  options.setOpen(false)
}

export function pauseComposerDockMedia(root: ParentNode | null): void {
  if (!root) return
  for (const media of root.querySelectorAll('video, audio')) {
    if (media instanceof HTMLMediaElement) media.pause()
  }
}

export interface ComposerDockCloseOwner {
  dockOpen: boolean
  panelHasHeader: boolean
  reviewPriority: boolean
}

export function composerDockCloseInPanel(owner: ComposerDockCloseOwner): boolean {
  return owner.dockOpen && owner.panelHasHeader && !owner.reviewPriority
}
