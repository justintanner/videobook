import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { SegmentPlan } from '../../../../server/src/auto-edit/plan'
import type { AutoEditAnchors } from '../../../../server/src/auto-edit/style'
import {
  autoEditNudgeSeconds,
  autoEditPlanDurationSeconds,
  autoEditSnapSeconds,
  buildAutoEditSegmentRanges,
} from '@/videobook/auto-edit-preview'
import {
  AUTO_EDIT_ANCHOR_INFO,
  autoEditAnchorSeconds,
  autoEditBeats,
  autoEditEditPercentAt,
  autoEditItemsForAnchor,
  autoEditTrimClip,
  autoEditTrimEdges,
  autoEditSourcePercent,
  autoEditWithAnchor,
  buildAutoEditLaneItems,
  buildAutoEditTimelineLayout,
  type AutoEditAnchorKey,
  type AutoEditBeat,
  type AutoEditLaneItem,
  type AutoEditTrimEdge,
} from '@/videobook/auto-edit-review'
import type { AutoEditEditor, AutoEditSource, AutoEditTarget } from '@/videobook/useAutoEdit'
import { ConfirmSheet } from '../confirm/ConfirmSheet'
import { EditorWorkspaceSkeleton } from '../LoadingSkeleton'
import { AutoEditAnalysis } from './AutoEditAnalysis'
import { AutoEditBeats } from './AutoEditBeats'
import { AutoEditInspector } from './AutoEditInspector'
import {
  AutoEditPreview,
  type AutoEditPreviewMode,
  type AutoEditPreviewPosition,
  type AutoEditSeekCommand,
} from './AutoEditPreview'
import { AutoEditTimeline } from './AutoEditTimeline'
import './AutoEditSheet.css'

interface AutoEditReviewProps {
  editor: AutoEditEditor
  source: AutoEditSource
  anchors: AutoEditAnchors
  plan: SegmentPlan
  target: AutoEditTarget
}

function useLaneWidth(laneRef: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const lane = laneRef.current
    if (!lane) return
    const observer = new ResizeObserver((entries) => {
      setWidth(Math.round(entries[0]?.contentRect.width ?? 0))
    })
    observer.observe(lane)
    return () => observer.disconnect()
  }, [laneRef])
  return width
}

function AutoEditReview({ editor, source, anchors, plan, target }: AutoEditReviewProps) {
  const { state } = editor
  const readSourceTimeRef = useRef<() => number>(() => 0)
  const editLaneRef = useRef<HTMLDivElement>(null)
  const editPlayheadRef = useRef<HTMLSpanElement>(null)
  const sourcePlayheadRef = useRef<HTMLSpanElement>(null)
  const seekNonceRef = useRef(0)
  const [activeSegmentIndex, setActiveSegmentIndex] = useState(0)
  const [selectedClip, setSelectedClip] = useState<string | null>(null)
  const [selectedMarker, setSelectedMarker] = useState<AutoEditAnchorKey | null>(null)
  const [mode, setMode] = useState<AutoEditPreviewMode>('plan')
  const [seekCommand, setSeekCommand] = useState<AutoEditSeekCommand | null>(null)

  const ranges = useMemo(() => buildAutoEditSegmentRanges(plan), [plan])
  const items = useMemo(() => buildAutoEditLaneItems(ranges, anchors, state.style), [ranges, anchors, state.style])
  const item = items.find((entry) => entry.key === selectedClip) ?? items[0]
  const edges = item ? autoEditTrimEdges(item, items, anchors, source) : []
  const laneWidth = useLaneWidth(editLaneRef)
  const blocks = useMemo(() => buildAutoEditTimelineLayout(items, laneWidth), [items, laneWidth])
  const totalSeconds = autoEditPlanDurationSeconds(plan)
  const fps = source.fps
  const duration = source.duration
  const safeSegmentIndex = Math.max(0, Math.min(ranges.length - 1, activeSegmentIndex))
  const disabled = state.rendering

  const issueSeek = useCallback((command: Omit<AutoEditSeekCommand, 'nonce'>) => {
    seekNonceRef.current += 1
    setSeekCommand({ ...command, nonce: seekNonceRef.current })
  }, [])

  const handlePosition = useCallback((position: AutoEditPreviewPosition) => {
    const edit = editPlayheadRef.current
    if (edit) {
      edit.hidden = position.outputSeconds === null
      if (position.outputSeconds !== null) {
        edit.style.left = `${autoEditEditPercentAt(items, blocks, position.outputSeconds).toFixed(3)}%`
      }
    }
    const sourceHead = sourcePlayheadRef.current
    if (sourceHead) sourceHead.style.left = `${autoEditSourcePercent(position.sourceSeconds, duration).toFixed(3)}%`
  }, [blocks, duration, items])

  const showSourceAt = (seconds: number) => {
    setMode('source')
    issueSeek({ kind: 'source', sourceSeconds: seconds })
  }

  const selectSegment = (index: number) => {
    const next = items.find((entry) => entry.index === index)
    if (!next) return
    setSelectedClip(next.key)
    setSelectedMarker(null)
    setActiveSegmentIndex(index)
    setMode('plan')
    issueSeek({ kind: 'segment' })
  }

  const focusAnchor = (key: AutoEditAnchorKey) => {
    const focus = AUTO_EDIT_ANCHOR_INFO[key].focus
    if (focus && state.focusAnchor !== focus) editor.setFocusAnchor(focus)
  }

  const selectMarker = (key: AutoEditAnchorKey) => {
    setSelectedMarker(key)
    const linked = autoEditItemsForAnchor(items, key)
    if (linked.length && linked.every((entry) => entry.key !== item?.key)) setSelectedClip(linked[0]!.key)
    focusAnchor(key)
  }

  const selectAnchor = (key: AutoEditAnchorKey) => {
    selectMarker(key)
    showSourceAt(autoEditAnchorSeconds(anchors, key))
  }

  const moveAnchor = (key: AutoEditAnchorKey, seconds: number) => {
    const snapped = autoEditSnapSeconds(seconds, fps, duration)
    const applied = editor.setAnchors(() => autoEditWithAnchor(anchors, key, snapped, duration))
    if (applied) showSourceAt(autoEditAnchorSeconds(applied, key))
  }

  const dragAnchor = (key: AutoEditAnchorKey, seconds: number) => {
    selectMarker(key)
    moveAnchor(key, seconds)
  }

  const nudgeAnchor = (key: AutoEditAnchorKey, deltaFrames: number) => {
    dragAnchor(key, autoEditNudgeSeconds(autoEditAnchorSeconds(anchors, key), deltaFrames, fps, duration))
  }

  const trimEdge = (edge: AutoEditTrimEdge, seconds: number) => {
    if (!item) return
    setSelectedMarker(null)
    focusAnchor(edge.key)
    const applied = editor.setAnchors(() => autoEditTrimClip(item, edge, seconds, anchors, source))
    if (applied) showSourceAt(autoEditAnchorSeconds(applied, edge.key))
  }

  const removeCut = (cutIndex: number) => {
    editor.setAnchors((current) => ({ ...current, cuts: current.cuts.filter((_, index) => index !== cutIndex) }))
    if (mode === 'plan') issueSeek({ kind: 'segment' })
  }

  const changeMode = (next: AutoEditPreviewMode) => {
    setMode(next)
    issueSeek({ kind: next === 'plan' ? 'segment' : 'source-current' })
  }

  const toggleBeat = (beat: AutoEditBeat, enabled: boolean) => {
    if (beat.kind === 'beat') editor.setBeat(beat.id, enabled)
    else editor.setSection(beat.kind === 'cold_open' ? 'coldOpen' : 'sounds', enabled)
    setSelectedMarker(null)
    if (mode === 'plan' && beat.kind !== 'sounds') issueSeek({ kind: 'segment' })
  }

  const removeItem = (removed: AutoEditLaneItem) => {
    const role = removed.ranges[0]?.segment.role
    if (role === 'cold_open') editor.setSection('coldOpen', false)
    else for (const range of removed.ranges) editor.setBeat(range.segment.id, false)
    setSelectedClip(null)
    setSelectedMarker(null)
    if (mode === 'plan') issueSeek({ kind: 'segment' })
  }

  const bodyStyle = { '--auto-edit-aspect': `${source.width / source.height}` } as CSSProperties
  const orientation = source.height > source.width ? 'portrait' : 'landscape'

  return (
    <div className="auto-edit-body" data-orientation={orientation} style={bodyStyle}>
      <AutoEditPreview
        key={target.artifactId}
        plan={plan}
        cues={state.cues}
        mediaUrl={target.mediaUrl}
        soundsEnabled={state.sections.sounds}
        focusPoint={anchors.focus[state.focusAnchor]}
        focusLabel={state.focusAnchor}
        mode={mode}
        seekCommand={seekCommand}
        readSourceTimeRef={readSourceTimeRef}
        activeSegmentIndex={safeSegmentIndex}
        selectedSegmentIndex={item?.index ?? 0}
        onActiveSegmentChange={setActiveSegmentIndex}
        onModeChange={changeMode}
        onPlaceFocus={(point) => editor.setFocusPoint(state.focusAnchor, point)}
        onPosition={handlePosition}
      />
      <div className="auto-edit-side">
        <AutoEditAnalysis
          address={target.address ? `@${target.address}` : 'this clip'}
          analysisAvailable={state.analysisAvailable}
          analysisPhase={state.analysisPhase}
          disabled={disabled}
          onRequestEstimate={(force) => void editor.requestAnalysisEstimate(force)}
          onConfirmAnalysis={(force) => void editor.confirmAnalysis(force)}
          onDismissEstimate={editor.dismissAnalysisEstimate}
        />
        <AutoEditTimeline
          items={items}
          blocks={blocks}
          cues={state.sections.sounds ? state.cues : []}
          anchors={anchors}
          sections={state.sections}
          durationSeconds={duration}
          totalSeconds={totalSeconds}
          mediaUrl={target.mediaUrl}
          portrait={source.height > source.width}
          item={item}
          edges={edges}
          fps={fps}
          selectedMarker={selectedMarker}
          disabled={disabled}
          editLaneRef={editLaneRef}
          editPlayheadRef={editPlayheadRef}
          sourcePlayheadRef={sourcePlayheadRef}
          onSelectSegment={selectSegment}
          onSelectAnchor={selectAnchor}
          onNudgeAnchor={nudgeAnchor}
          onDragAnchor={dragAnchor}
          onCloseMarkers={() => setSelectedMarker(null)}
          onTrim={trimEdge}
          onInspectEdge={(edge) => {
            setSelectedMarker(null)
            focusAnchor(edge.key)
            showSourceAt(edge.seconds)
          }}
          onSeekSource={showSourceAt}
        />
        <div className="auto-edit-panels">
          <AutoEditBeats
            beats={autoEditBeats(anchors, state.sections, state.cues, state.style)}
            disabled={disabled}
            onToggle={toggleBeat}
          />
          <AutoEditInspector
            item={item}
            edges={edges}
            selectedMarker={selectedMarker}
            anchors={anchors}
            items={items}
            fps={fps}
            changes={state.changes}
            disabled={disabled}
            onNudgeAnchor={nudgeAnchor}
            onSetToPlayhead={(key) => dragAnchor(key, readSourceTimeRef.current())}
            onTrim={trimEdge}
            onSetEdgeToPlayhead={(edge) => trimEdge(edge, readSourceTimeRef.current())}
            onRemoveCut={removeCut}
            onRemoveItem={removeItem}
          />
        </div>
      </div>
    </div>
  )
}

export function AutoEditBody({ editor }: { editor: AutoEditEditor }) {
  const { state } = editor
  if (!state.source || !state.anchors || !state.plan || !state.target) {
    if (state.loading) {
      return (
        <div className="auto-edit-body">
          <EditorWorkspaceSkeleton label="Loading the edit…" timeline />
        </div>
      )
    }
    return (
      <div className="auto-edit-body auto-edit-body-empty">
        <p className="auto-edit-muted">{state.error ?? 'Select a video to edit.'}</p>
      </div>
    )
  }
  return <AutoEditReview editor={editor} source={state.source} anchors={state.anchors} plan={state.plan} target={state.target} />
}

function PresetPicker({ editor }: { editor: AutoEditEditor }) {
  const { state } = editor
  const styles = state.styles.some((entry) => entry.id === state.style.id)
    ? state.styles
    : [{ id: state.style.id, name: state.style.name }, ...state.styles]
  return (
    <label className="auto-edit-preset">
      <span>Preset</span>
      <select
        value={state.style.id}
        disabled={state.loading || state.rendering || styles.length < 2}
        onChange={(event) => void editor.setStyle(event.target.value)}
      >
        {styles.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
    </label>
  )
}

function SourceSummary({ source, plan }: { source: AutoEditSource; plan: SegmentPlan | null }) {
  const rate = Number(source.fps.toFixed(2))
  return (
    <span className="auto-edit-summary">
      <span className="auto-edit-summary-frame">{`${source.width}×${source.height} · `}</span>
      {`${source.duration.toFixed(2)}s`}
      <span className="auto-edit-summary-frame">{` · ${rate} fps`}</span>
      {plan && (
        <>
          {' → '}
          <strong>
            {`${autoEditPlanDurationSeconds(plan).toFixed(2)}s`}
            <span className="auto-edit-summary-frame"> edit</span>
          </strong>
        </>
      )}
    </span>
  )
}

export function AutoEditSheet({
  editor,
  applyFormId,
  onClose,
}: {
  editor: AutoEditEditor
  applyFormId: string
  onClose: () => void
}) {
  const { state } = editor
  const blocking = state.loading
    ? 'Loading the edit…'
    : state.error
      ? state.error
      : !state.plan
        ? 'No edit plan available.'
        : null
  return (
    <ConfirmSheet
      kind="auto-edit"
      ariaLabel="Edit review"
      tag="EDIT"
      title={`Edit · ${state.style.name}`}
      address={state.target?.address ? `@${state.target.address}` : null}
      applyLabel="Render"
      cancelLabel="Cancel"
      busy={state.rendering}
      busyLabel="Rendering the edit…"
      effect={{ label: 'Renders to a new cell', tone: 'default' }}
      cost={<><strong>Free</strong><span>· local render</span></>}
      headerActions={state.source ? (
        <>
          <PresetPicker editor={editor} />
          <SourceSummary source={state.source} plan={state.plan} />
        </>
      ) : null}
      validation={{ blocking, notice: state.changes[0] ?? null }}
      applyFormId={applyFormId}
      onCancel={onClose}
    >
      <AutoEditBody editor={editor} />
    </ConfirmSheet>
  )
}
