import type {
  NotebookSplitDestination,
  NotebookSplitOutputMode,
} from '@/videobook/notebook-split-command'
import type { SceneData } from '../../../../../server/src/scene-cuts'
import { CutInspector } from '../CutInspector'
import { SceneCutReview } from '../SceneCutReview'
import { useConfirmSheetCompact } from '../useConfirmSheetChrome'
import { SplitBounds, SplitBoundsCompact } from './SplitBounds'
import { SplitOutput } from './SplitOutput'
import { SplitPieceActions, SplitPieces } from './SplitPieces'
import { SplitResultTimeline } from './SplitResultTimeline'
import { SplitStage } from './SplitStage'
import { useSplitEditor, type SplitChange, type SplitEditor } from './useSplitEditor'
import './SplitBody.css'

type SplitBodyProps = {
  cutPointsSeconds: number[]
  destination: NotebookSplitDestination
  mediaUrl: string
  onDestinationChange: (destination: NotebookSplitDestination) => void
  onChange: (next: SplitChange) => void
  outputMode: NotebookSplitOutputMode
  scenes?: SceneData | null
  selectedIndex: number
  sourceDurationSeconds: number
  sourceFps?: number | null
}

function pieceNumber(index: number): string {
  return String(index + 1).padStart(2, '0')
}

function PieceActions({ editor, withCut }: { editor: SplitEditor; withCut: boolean }) {
  const selected = editor.selected
  return (
    <SplitPieceActions
      canDeleteCut={editor.activeCut !== null}
      canMerge={selected !== undefined && selected.index < editor.segments.length - 1}
      canSplit={selected !== undefined && selected.durationSeconds >= 0.04}
      onDeleteCut={withCut ? editor.deleteCut : undefined}
      onMerge={editor.mergeNext}
      onSplit={editor.splitHalf}
    />
  )
}

export function SplitBody({
  cutPointsSeconds,
  destination,
  mediaUrl,
  onChange,
  onDestinationChange,
  outputMode,
  scenes,
  selectedIndex,
  sourceDurationSeconds,
  sourceFps,
}: SplitBodyProps) {
  const editor = useSplitEditor({
    cutPointsSeconds,
    destination,
    onChange,
    outputMode,
    selectedIndex,
    sourceDurationSeconds,
    sourceFps,
  })
  const compact = useConfirmSheetCompact()

  if (scenes) {
    return (
      <SceneCutReview
        cutPointsSeconds={cutPointsSeconds}
        frameStep={editor.frameStep}
        mediaUrl={mediaUrl}
        scenes={scenes}
        sourceDurationSeconds={sourceDurationSeconds}
        onChange={editor.applyEdit}
      />
    )
  }

  const splitView = outputMode === 'all'
  const pieces = (
    <SplitPieces
      key="pieces"
      layout={splitView ? 'list' : 'labels'}
      outputMode={outputMode}
      segments={editor.segments}
      selectedIndex={editor.selected?.index ?? selectedIndex}
      onSelect={editor.selectPiece}
    />
  )
  const stage = (
    <SplitStage
      key="stage"
      cutLoopLabel={outputMode === 'remove' ? 'Join preview' : 'Across cut ±1s'}
      durationSeconds={sourceDurationSeconds}
      loopMode={editor.loopMode}
      loopWindows={editor.loopWindows}
      mediaUrl={mediaUrl}
      pieceNumber={pieceNumber(editor.selected?.index ?? 0)}
      playbackRate={editor.playbackRate}
      slow={editor.slowPlayback}
      soundEnabled={editor.soundEnabled}
      videoRef={editor.sourceRef}
      onLoopMode={editor.setLoopMode}
      onSlow={editor.toggleSlow}
      onSound={editor.toggleSound}
    />
  )
  const bounds = compact
    ? <SplitBoundsCompact key="bounds" editor={editor} />
    : <SplitBounds key="bounds" editor={editor} />
  const output = (
    <SplitOutput
      key="output"
      destination={destination}
      outputMode={outputMode}
      pieceCount={editor.segments.length}
      result={editor.resultTimeline}
      summary={editor.outputSummary}
      onDestinationChange={onDestinationChange}
      onOutputMode={editor.selectOutputMode}
    >
      {splitView && (
        <div className="confirm-split-piece-list">
          <span className="confirm-section-label">Pieces</span>
          {pieces}
          <PieceActions editor={editor} withCut />
        </div>
      )}
    </SplitOutput>
  )
  const timeline = (
    <SplitResultTimeline
      key="timeline"
      activeCut={editor.activeCut}
      durationSeconds={sourceDurationSeconds}
      frameStep={editor.frameStep}
      head={splitView ? null : (
        <div className="confirm-split-timeline-head">
          <span className="confirm-section-label">Pieces</span>
          <PieceActions editor={editor} withCut={false} />
        </div>
      )}
      mediaUrl={mediaUrl}
      outputMode={outputMode}
      result={editor.resultTimeline}
      segments={editor.segments}
      selected={editor.selected}
      videoRef={editor.sourceRef}
      onBoundCommit={editor.setBoundAt}
      onFocusBound={editor.focusBound}
    >
      {splitView ? null : pieces}
    </SplitResultTimeline>
  )

  if (!splitView) {
    return (
      <div className="confirm-split" data-view="trim" onKeyDown={editor.handleKeyDown}>
        {stage}
        {bounds}
        {output}
        {timeline}
      </div>
    )
  }
  return (
    <div className="confirm-split" data-view="split" onKeyDown={editor.handleKeyDown}>
      <CutInspector
        key="inspector"
        activeCutIndex={editor.activeCutIndex}
        cutPointsSeconds={cutPointsSeconds}
        frameStep={editor.frameStep}
        mediaUrl={mediaUrl}
        sourceDurationSeconds={sourceDurationSeconds}
        onMoveCut={editor.moveCut}
        onSelectCut={editor.selectCut}
      />
      {output}
      {timeline}
      {stage}
      {bounds}
    </div>
  )
}
