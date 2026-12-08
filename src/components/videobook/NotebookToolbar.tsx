import { Group, ImageIcon, Library, Video } from 'lucide-react'
import { NotebookCellAddMenu } from '@/components/videobook/NotebookCellAddMenu'
import type { NotebookCellAddType } from '@/videobook/notebook-cell-add-menu'

type NotebookToolbarProps = {
  busy: boolean
  arrangeDisabled: boolean
  onAdd: (type: NotebookCellAddType) => void | Promise<void>
  onAddDragEnd: () => void
  onArrange: () => void | Promise<void>
  assetsOpen: boolean
  assetsDisabled: boolean
  onAssets: () => void
}

export function NotebookToolbar({
  busy,
  arrangeDisabled,
  onAdd,
  onAddDragEnd,
  onArrange,
  assetsOpen,
  assetsDisabled,
  onAssets,
}: NotebookToolbarProps) {
  return (
    <div className="canvas-toolbar" data-composer-focus="return" role="group" aria-label="Notebook canvas controls">
      <div className="canvas-primary-actions" role="group" aria-label="Notebook editing tools">
        <div className="canvas-tool-group">
          <NotebookCellAddMenu disabled={busy} onAdd={onAdd} onDragEnd={onAddDragEnd} />
          <button
            type="button"
            className="canvas-auto-arrange canvas-quick-add canvas-quick-add-image"
            title="Add an image cell and pick from recent media"
            aria-label="Add image"
            disabled={busy}
            onClick={() => void onAdd('image')}
          >
            <ImageIcon size={14} />
            <span>Image</span>
          </button>
          <button
            type="button"
            className="canvas-auto-arrange canvas-quick-add canvas-quick-add-video"
            title="Add a video cell and pick from recent media"
            aria-label="Add video"
            disabled={busy}
            onClick={() => void onAdd('video')}
          >
            <Video size={14} />
            <span>Video</span>
          </button>
        </div>
        <div className="canvas-tool-group">
          <button
            type="button"
            className="canvas-auto-arrange canvas-group"
            title="Group with AI: arrange the board and write one header line for each group: who, what happened, when, and why"
            aria-label="Group with AI"
            disabled={arrangeDisabled}
            onClick={() => void onArrange()}
          >
            <Group size={14} />
            <span>Group</span>
            <span className="canvas-ai-tag" aria-hidden="true">AI</span>
          </button>
          <button
            type="button"
            className={assetsOpen ? 'canvas-auto-arrange active' : 'canvas-auto-arrange'}
            title="Assets"
            aria-label="Open Assets"
            aria-expanded={assetsOpen}
            disabled={assetsDisabled}
            onClick={onAssets}
          >
            <Library size={14} />
            <span>Assets</span>
          </button>
        </div>
      </div>
    </div>
  )
}
