import type { NotebookCellType, NotebookGridSlot } from 'videobook-engine'

export type NotebookRowBandTone = 'stage' | 'post'

export interface NotebookRowBand {
  row: number
  tone: NotebookRowBandTone
}

interface BandCell {
  type: NotebookCellType
  slot: NotebookGridSlot
}

export function notebookRowBands(cells: readonly BandCell[]): NotebookRowBand[] {
  const tones = new Map<number, NotebookRowBandTone>()
  for (const cell of cells) {
    if (tones.get(cell.slot.row) === 'post') continue
    tones.set(cell.slot.row, cell.type === 'post' ? 'post' : 'stage')
  }
  return [...tones]
    .sort(([left], [right]) => left - right)
    .map(([row, tone]) => ({ row, tone }))
}
