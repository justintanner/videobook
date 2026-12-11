import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PlayerRef } from '@remotion/player'
import type { CaptionEdit } from '../../../../server/src/captions/edits'
import type { CaptionRegionFrame } from '../../../../server/src/captions/layout'
import { CAPTION_ASPECT_SIZES } from '../../../../server/src/captions/model'
import type { SubtitleEditor } from '@/videobook/useSubtitleEditor'
import {
  activeSubtitleWordId,
  phraseOfWord,
  placeholderCaptionDocument,
  resolvedSubtitleDocument,
  subtitleLineMemory,
  subtitleLineProgress,
  subtitlesPreparationLabel,
} from '@/videobook/subtitles-model'
import {
  subtitlesShowsTranscript,
  subtitlesTabId,
  subtitlesVisibleSections,
  toggledSection,
  type SubtitlePositionTarget,
  type SubtitlesPanelProps,
  type SubtitlesSection,
  type SubtitlesTab,
} from './subtitles-sections'
import { EditorWorkspaceSkeleton } from '../LoadingSkeleton'
import { SubtitlesControls } from './SubtitlesControls'
import { SubtitlesHistory } from './SubtitlesHistory'
import { SubtitlesOutputActions } from './SubtitlesOutput'
import { SubtitlesPreview } from './SubtitlesPreview'
import { SubtitlesQuickPanel } from './SubtitlesQuickPanel'
import { SubtitlesTabs } from './SubtitlesTabs'
import { SubtitlesTranscript } from './SubtitlesTranscript'
import { useSubtitlesLayout } from './useSubtitlesLayout'
import './Subtitles.css'

const NO_REGIONS: CaptionRegionFrame[] = []
const NO_SECTIONS: ReadonlySet<SubtitlesSection> = new Set()

function Banner({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'error'; children: ReactNode }) {
  return <div className="subtitles-banner" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
}

function BannerActions({ children }: { children: ReactNode }) {
  return <div className="dock-actions-row subtitles-banner-actions">{children}</div>
}

function StatusBanners({ editor }: { editor: SubtitleEditor }) {
  const { state } = editor
  const read = state.read
  if (state.loading && !read) return null
  if (!read) return state.error ? <Banner tone="error">{state.error}</Banner> : null
  const paid = read.paid_work
  return (
    <>
      {read.status === 'needs_prepare' && paid.length > 0 && (
        <Banner>
          <div className="subtitles-banner-text">
            <strong>Subtitles need a quick prep pass</strong>
            <ul>{paid.map((work) => <li key={work.component}>{work.description}</li>)}</ul>
            <span className="subtitles-banner-hint">Render prepares them first, then renders.</span>
          </div>
          <BannerActions>
            <button type="button" className="subtitles-primary" disabled={state.preparing} onClick={() => void editor.prepare()}>Prepare</button>
          </BannerActions>
        </Banner>
      )}
      {(read.status === 'preparing' || state.preparing) && (
        <Banner>
          <span className="subtitles-banner-text">
            {subtitlesPreparationLabel(read)}
            {state.renderQueued && <span className="subtitles-banner-hint"> Renders when ready.</span>}
          </span>
          <BannerActions>
            <button type="button" onClick={() => void editor.cancelPreparation()}>Cancel</button>
          </BannerActions>
        </Banner>
      )}
      {read.status === 'unavailable' && <Banner tone="warning">{read.message ?? 'Subtitles are unavailable for this video.'}</Banner>}
      {read.status === 'failed' && (
        <Banner tone="error">
          <span className="subtitles-banner-text">{read.message ?? 'Preparing the subtitles failed.'}</span>
          <BannerActions>
            <button type="button" onClick={() => void editor.prepare()}>Retry</button>
          </BannerActions>
        </Banner>
      )}
      {read.status === 'silent' && <Banner tone="warning">{read.message ?? 'This video has no audio to caption.'}</Banner>}
      {read.draft?.stale_source && (
        <Banner tone="warning">
          <span className="subtitles-banner-text">The video changed since these subtitles were edited.</span>
          <BannerActions>
            <button type="button" onClick={() => void editor.resolve('realign')}>Realign</button>
            <button type="button" onClick={() => void editor.resolve('keep_timings')}>Keep timings</button>
            <button type="button" onClick={() => void editor.resolve('discard')}>Discard edits</button>
          </BannerActions>
        </Banner>
      )}
      {!read.draft?.stale_source && read.draft?.analysis_newer && (
        <Banner>
          <span className="subtitles-banner-text">Newer analysis is available. Your corrections are kept when you update.</span>
          <BannerActions>
            <button type="button" onClick={() => void editor.resolve('reseed')}>Update from analysis</button>
          </BannerActions>
        </Banner>
      )}
      {state.save === 'conflict' && (
        <Banner tone="warning">
          <span className="subtitles-banner-text">{state.saveError ?? 'These subtitles changed elsewhere.'}</span>
          <BannerActions>
            <button type="button" onClick={() => void editor.reload()}>Reload</button>
            <button type="button" onClick={() => void editor.keepMine()}>Keep my version</button>
          </BannerActions>
        </Banner>
      )}
      {state.save === 'error' && (
        <Banner tone="error">
          <span className="subtitles-banner-text">Not saved: {state.saveError}</span>
          <BannerActions>
            <button type="button" onClick={() => void editor.flush()}>Retry</button>
          </BannerActions>
        </Banner>
      )}
      {state.error && <Banner tone="error">{state.error}</Banner>}
    </>
  )
}

export function SubtitlesBody({ editor }: { editor: SubtitleEditor }) {
  const { state } = editor
  const playerRef = useRef<PlayerRef | null>(null)
  const [selectedWordId, setSelectedWordId] = useState<string | null>(null)
  const [selectedPhraseId, setSelectedPhraseId] = useState<string | null>(null)
  const [positionTarget, setPositionTarget] = useState<SubtitlePositionTarget>('all')
  const [guides, setGuides] = useState(true)
  const [activeWordId, setActiveWordId] = useState<string | null>(null)
  const [tab, setTab] = useState<SubtitlesTab>('transcript')
  const [expanded, setExpanded] = useState<ReadonlySet<SubtitlesSection>>(NO_SECTIONS)
  const { layout, touch, historyInHeader } = useSubtitlesLayout()
  const idPrefix = useId()
  const read = state.read
  const placeholder = useMemo(() => (read ? placeholderCaptionDocument(read) : null), [read])
  const resolved = useMemo(() => (state.document ? resolvedSubtitleDocument(state.document, read) : null), [read, state.document])
  const lineProgress = useMemo(() => (state.document ? subtitleLineProgress(read, state.document) : []), [read, state.document])
  const document = resolved ?? placeholder
  const editable = state.document !== null && read?.status === 'ready' && !read.draft?.stale_source && state.save !== 'conflict' && !state.rendering
  const regions = read?.regions ?? NO_REGIONS
  const fps = document?.source.fps ?? 30
  const aspect = CAPTION_ASPECT_SIZES[document?.aspect ?? '9:16']
  const tabbed = layout !== 'columns'
  const panelId = `${idPrefix}-panel`
  const panel: SubtitlesPanelProps | undefined = tabbed ? { id: panelId, role: 'tabpanel', 'aria-labelledby': subtitlesTabId(idPrefix, tab) } : undefined
  const sections = subtitlesVisibleSections(layout, tab)

  const onFrameChange = useCallback((frame: number) => {
    if (!state.document) return
    setActiveWordId(activeSubtitleWordId(state.document, frame / fps))
  }, [fps, state.document])

  const seek = useCallback((seconds: number) => {
    playerRef.current?.seekTo(Math.max(0, Math.round(seconds * fps)))
  }, [fps])

  const selectWord = useCallback((wordId: string, phraseId: string) => {
    setSelectedWordId(wordId)
    setSelectedPhraseId(phraseId)
  }, [])

  const selectPhrase = useCallback((phraseId: string) => {
    setSelectedPhraseId(phraseId)
    setSelectedWordId((current) => (current && state.document && phraseOfWord(state.document, current) === phraseId ? current : null))
  }, [state.document])

  const toggleSection = useCallback((section: SubtitlesSection) => setExpanded((current) => toggledSection(current, section)), [])

  const edit = useCallback((edits: CaptionEdit[], coalesce: string | null = null) => editor.edit(edits, coalesce), [editor])

  const dragPosition = useCallback((centerY: number, phraseId: string) => {
    if (!editable) return
    const target = positionTarget === 'phrase' ? phraseId : null
    editor.edit([target ? { op: 'set_phrase_position', phrase_id: target, y: centerY } : { op: 'set_position', y: centerY }], `drag:${target ?? 'all'}`)
  }, [editable, editor, positionTarget])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select')) return
    event.preventDefault()
    if (event.shiftKey) editor.redo()
    else editor.undo()
  }

  return (
    <div className="confirm-subtitles" data-layout={layout} data-portrait={aspect.height > aspect.width ? 'true' : undefined} onKeyDown={onKeyDown}>
      <div className="subtitles-status"><StatusBanners editor={editor} /></div>
      <div className="subtitles-layout">
        {state.loading && !read && (
          <EditorWorkspaceSkeleton label="Loading subtitles…" />
        )}
        {document && state.target && read && (
          <SubtitlesPreview
            document={document}
            mediaUrl={state.target.mediaUrl}
            source={{ width: read.source.width, height: read.source.height, durationSeconds: read.source.duration_seconds }}
            regions={regions}
            playerRef={playerRef}
            guides={guides}
            compact={layout === 'compact'}
            selectedPhraseId={selectedPhraseId}
            onFrameChange={onFrameChange}
            onDragPosition={dragPosition}
            onSelectPhrase={selectPhrase}
          />
        )}
        {state.document && layout === 'compact' && (
          <SubtitlesQuickPanel
            document={state.document}
            positionTarget={positionTarget}
            selectedPhraseId={selectedPhraseId}
            disabled={!editable}
            history={<SubtitlesHistory editor={editor} />}
            onEdit={edit}
          />
        )}
        {state.document && tabbed && (
          <div className="subtitles-tabs-bar">
            <SubtitlesTabs active={tab} compact={layout === 'compact'} idPrefix={idPrefix} panelId={panelId} onSelect={setTab} />
            {layout === 'tabs' && !historyInHeader && <div className="subtitles-history-inline"><SubtitlesHistory editor={editor} /></div>}
          </div>
        )}
        {state.document && subtitlesShowsTranscript(layout, tab) && (
          <SubtitlesTranscript
            document={state.document}
            memory={subtitleLineMemory(read)}
            activeWordId={activeWordId}
            selectedWordId={selectedWordId}
            selectedPhraseId={selectedPhraseId}
            disabled={!editable}
            touch={touch}
            panel={panel}
            onSeek={seek}
            onSelectWord={selectWord}
            onSelectPhrase={selectPhrase}
            onEdit={edit}
          />
        )}
        {state.document && sections.length > 0 && (
          <SubtitlesControls
            document={state.document}
            language={state.language}
            regionsStatus={read?.components.regions?.status ?? null}
            selectedPhraseId={selectedPhraseId}
            positionTarget={positionTarget}
            guides={guides}
            disabled={!editable}
            busy={state.preparing || state.renderQueued}
            lineProgress={lineProgress}
            sections={sections}
            collapsible={!tabbed}
            expanded={expanded}
            showStyle={layout !== 'compact'}
            panel={panel}
            onToggleSection={toggleSection}
            onEdit={edit}
            onTranslateLines={(again) => void editor.prepare(again ? ['lines'] : [])}
            onLanguage={(language) => void editor.setLanguage(language)}
            onPositionTarget={setPositionTarget}
            onGuides={setGuides}
            onAnalyzeRegions={() => void editor.prepare(['regions'])}
          />
        )}
        {layout === 'compact' && (
          <section className="subtitles-output-block" aria-label="Output">
            <span className="dock-section-label">Output</span>
            <div className="subtitles-output-actions">
              <SubtitlesOutputActions editor={editor} />
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
