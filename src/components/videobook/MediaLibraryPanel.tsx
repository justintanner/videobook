import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { AudioWaveform, CircleAlert, Image, Library, Play, Search, Tags, TriangleAlert, Upload, X } from 'lucide-react'
import { AssetTagSummary } from '@/components/videobook/AssetTagSummary'
import { BusyIndicator } from '@/components/videobook/BusyIndicator'
import { LoadingScanBar, MediaLibrarySkeleton } from '@/components/videobook/LoadingSkeleton'
import { MediaLibraryAssetPreview } from '@/components/videobook/MediaLibraryAssetPreview'
import { ReverseSearchReference } from '@/components/videobook/ReverseSearchReference'
import { useConfirmSheetCompact } from '@/components/videobook/confirm/useConfirmSheetChrome'
import type { TagFilterTerm, TagSuggestion } from '@/videobook/asset-tag-editing'
import type { SearchReferenceDescriptor } from '@/videobook/search-reference'
import type { SearchReferenceMode } from '@/videobook/search-reference-lifecycle'
import type { LibraryBrowsePage } from '@/videobook/library-browse'
import type { LibraryAssetRecord } from '@/videobook/workspace-responses'
import {
  mediaLibraryTileAspectLabel,
  mediaLibraryTileBadge,
  mediaLibraryTileRatio,
  mediaLibraryTileSize,
  type MediaLibraryTileBadge,
  type MediaSize,
} from '@/videobook/media-library-tile'
import './MediaLibraryPanel.css'

export type MediaLibraryKind = 'all' | 'audio' | 'image' | 'video'

export type MediaLibraryPanelState = {
  unindexedVisualAssets: number
  preparingIndex: boolean
  cellId: string | null
  query: string
  draftQuery: string
  assets: LibraryAssetRecord[]
  page: LibraryBrowsePage
  booksWithErrors: Array<{ bookId: string; message: string }>
  loading: boolean
  loadingMore: boolean
  error: string | null
  activeArtifactId: string | null
  tagFilters: TagFilterTerm[]
  tagSuggestions: TagSuggestion[]
  mode: SearchReferenceMode
  reference: SearchReferenceDescriptor | null
  referenceStartSeconds: string
  referenceDurationSeconds: string
  preparingReference: boolean
  uploading: boolean
}

type MediaLibraryPanelProps = {
  disabled: boolean
  state: MediaLibraryPanelState
  kind: MediaLibraryKind
  accept: string
  targetBookId: string
  onClose: () => void
  onMode: (mode: SearchReferenceMode) => void
  onDraftQuery: (query: string) => void
  onSearch: () => void
  onLoadMore: () => void
  onAttach: (asset: LibraryAssetRecord) => void
  onUpload: (file: File) => void
  onReferenceFile: (file: File) => void
  onClearReference: () => void
  onReferenceStart: (value: string) => void
  onReferenceDuration: (value: string) => void
  onSimilar: (asset: LibraryAssetRecord) => void
  onRepairIndexes: () => void
  onToggleTagFilter: (term: TagFilterTerm) => void
  onClearTagFilters: () => void
  onTagQuery: (prefix: string) => void
}

const searchModes: Array<{ id: SearchReferenceMode; label: string }> = [
  { id: 'text', label: 'Text' },
  { id: 'image-reverse', label: 'Like an image' },
  { id: 'video-reverse', label: 'Like a video' },
]

function kindNoun(kind: MediaLibraryKind): string {
  if (kind === 'all') return 'media'
  return kind === 'audio' ? 'audio' : `${kind}s`
}

function relativeTime(iso: string | null, now: number): string | null {
  if (!iso) return null
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function sortLabel(state: MediaLibraryPanelState): string {
  if (state.mode !== 'text') return 'Most similar'
  return state.query.trim() ? 'Best match' : 'Recently used'
}

function canSearchSimilar(asset: LibraryAssetRecord): boolean {
  return asset.type === 'image' || asset.type === 'video' || asset.type === 'final'
}

function searchPlaceholder(kind: MediaLibraryKind, compact: boolean): string {
  return compact ? 'Search every book' : `Search ${kindNoun(kind)} in every book`
}

function loadMoreLabel(state: MediaLibraryPanelState): string {
  if (state.preparingIndex) return 'Preparing search…'
  return state.loadingMore ? 'Loading…' : 'Load more'
}

function MediaLibraryTileBadgeIcon({ kind }: { kind: MediaLibraryTileBadge['kind'] }) {
  if (kind === 'image') return <Image size={11} aria-hidden="true" />
  if (kind === 'audio') return <AudioWaveform size={11} aria-hidden="true" />
  return <Play size={9} fill="currentColor" aria-hidden="true" />
}

function MediaLibraryCardSource({ asset, targetBookId }: { asset: LibraryAssetRecord; targetBookId: string }) {
  if (asset.owningBookId === targetBookId) return null
  return <small>from {asset.owningBookName}</small>
}

function MediaLibraryCard({
  asset,
  state,
  targetBookId,
  busy,
  now,
  onAttach,
  onSimilar,
  onToggleTagFilter,
}: {
  asset: LibraryAssetRecord
  state: MediaLibraryPanelState
  targetBookId: string
  busy: boolean
  now: number
  onAttach: (asset: LibraryAssetRecord) => void
  onSimilar: (asset: LibraryAssetRecord) => void
  onToggleTagFilter: (term: TagFilterTerm) => void
}) {
  const [measured, setMeasured] = useState<MediaSize | null>(null)
  const active = state.activeArtifactId === asset.artifactId
  const label = asset.label.trim() || 'Untitled media'
  const used = relativeTime(asset.lastUsedAt, now)
  const size = mediaLibraryTileSize(asset, measured)
  const ratio = mediaLibraryTileRatio(size)
  const badge = mediaLibraryTileBadge(asset, size)
  const aspect = badge.kind === 'audio' ? null : mediaLibraryTileAspectLabel(size)
  const tileStyle = { '--media-library-tile-ratio': ratio } as CSSProperties
  return (
    <article className="media-library-asset" style={tileStyle}>
      <span className="media-library-asset-media">
        <MediaLibraryAssetPreview
          asset={asset}
          onMeasure={(width, height) => setMeasured({ width, height })}
        />
        <span className="media-library-asset-chips">
          {badge.text !== null && (
            <span className={`media-library-asset-badge media-library-asset-badge-${badge.kind}`}>
              <MediaLibraryTileBadgeIcon kind={badge.kind} />
              <span>{badge.text}</span>
            </span>
          )}
          {used && <span className="media-library-asset-used">Used {used}</span>}
        </span>
        <AssetTagSummary
          tags={asset.tags}
          limit={3}
          onFilter={onToggleTagFilter}
          activeTerms={state.tagFilters}
        />
        {aspect && <span className="media-library-asset-aspect">{aspect}</span>}
        <span className="media-library-asset-actions">
          {canSearchSimilar(asset) && (
            <button
              type="button"
              className="media-library-asset-similar"
              disabled={busy}
              title="Find similar media"
              onClick={() => onSimilar(asset)}
            >
              <Search size={15} aria-hidden="true" />
              <span className="media-library-asset-similar-label">Similar</span>
            </button>
          )}
          <span className="media-library-asset-use-hint" aria-hidden="true">Use</span>
        </span>
        {active && (
          <span className="media-library-asset-busy">
            <BusyIndicator size={16} />Attaching…
          </span>
        )}
      </span>
      <span className="media-library-asset-copy">
        <strong>{label}</strong>
        <MediaLibraryCardSource asset={asset} targetBookId={targetBookId} />
      </span>
      <button
        type="button"
        className="media-library-asset-use"
        disabled={busy}
        aria-label={`Use ${label} from ${asset.owningBookName}`}
        title={`Use ${label}`}
        onClick={() => onAttach(asset)}
      />
    </article>
  )
}

function MediaLibrarySearchField({
  state,
  kind,
  busy,
  onDraftQuery,
  onSearch,
}: Pick<MediaLibraryPanelProps, 'state' | 'kind' | 'onDraftQuery' | 'onSearch'> & { busy: boolean }) {
  const compact = useConfirmSheetCompact()
  if (state.mode !== 'text') {
    return (
      <span className="media-library-search media-library-search-reverse">
        <Search aria-hidden="true" />
        <span>Reverse search across every book</span>
      </span>
    )
  }
  return (
    <form
      className="media-library-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy) onSearch()
      }}
    >
      <Search aria-hidden="true" />
      <input
        type="search"
        value={state.draftQuery}
        aria-label="Search library"
        placeholder={searchPlaceholder(kind, compact)}
        autoFocus
        disabled={busy}
        onChange={(event) => onDraftQuery(event.target.value)}
      />
    </form>
  )
}

function MediaLibraryModes({
  state,
  kind,
  busy,
  onMode,
}: Pick<MediaLibraryPanelProps, 'state' | 'kind' | 'onMode'> & { busy: boolean }) {
  if (kind === 'audio') return null
  return (
    <div className="dock-segmented media-library-modes" role="tablist" aria-label="Search mode">
      {searchModes.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={state.mode === item.id}
          disabled={busy}
          onClick={() => onMode(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

function MediaLibraryTagsToggle({
  open,
  controls,
  count,
  onToggle,
}: {
  open: boolean
  controls: string
  count: number
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="dock-button media-library-tags-toggle"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      <Tags aria-hidden="true" />
      <span className="media-library-button-label">Tags</span>
      {count > 0 && <span className="media-library-tags-count">{count}</span>}
    </button>
  )
}

function MediaLibraryTagFilters({
  id,
  open,
  state,
  onToggleTagFilter,
  onClearTagFilters,
  onTagQuery,
}: Pick<MediaLibraryPanelProps, 'state' | 'onToggleTagFilter' | 'onClearTagFilters' | 'onTagQuery'> & {
  id: string
  open: boolean
}) {
  return (
    <div id={id} className="media-library-tag-row" data-open={open ? '' : undefined}>
      <div className="media-library-tag-filters">
        {state.tagFilters.map((term) => (
          <button
            type="button"
            key={`${term.facet}/${term.key}`}
            className="dock-chip media-library-tag-filter"
            aria-label={`Remove tag filter ${term.label}`}
            onClick={() => onToggleTagFilter(term)}
          >
            {term.label}
            <X size={11} aria-hidden="true" />
          </button>
        ))}
        <label className="media-library-tag-input-label">
          <span className="sr-only">Filter by tag</span>
          <input
            className="media-library-tag-input"
            list="media-library-tag-suggestions"
            placeholder="Filter by tag"
            aria-label="Filter by tag"
            autoComplete="off"
            onChange={(event) => onTagQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              const typed = event.currentTarget.value.trim()
              if (!typed) return
              const match = state.tagSuggestions.find((suggestion) =>
                suggestion.label.toLowerCase() === typed.toLowerCase())
              if (!match) return
              onToggleTagFilter({ facet: match.facet, key: match.key, label: match.label })
              event.currentTarget.value = ''
            }}
          />
        </label>
        <datalist id="media-library-tag-suggestions">
          {state.tagSuggestions.map((suggestion) => (
            <option key={`${suggestion.facet}/${suggestion.key}`} value={suggestion.label}>
              {`${suggestion.facet} · ${suggestion.assets}`}
            </option>
          ))}
        </datalist>
      </div>
      {state.tagFilters.length > 0 && (
        <button type="button" className="dock-button-quiet media-library-tag-clear" onClick={onClearTagFilters}>
          Clear tags
        </button>
      )}
    </div>
  )
}

function MediaLibraryUpload({
  accept,
  busy,
  uploading,
  onUpload,
}: Pick<MediaLibraryPanelProps, 'accept' | 'onUpload'> & { busy: boolean; uploading: boolean }) {
  const uploadRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <button
        type="button"
        className="dock-button media-library-upload"
        disabled={busy}
        onClick={() => uploadRef.current?.click()}
      >
        {uploading ? <BusyIndicator size={15} /> : <Upload aria-hidden="true" />}
        <span className="media-library-button-label">{uploading ? 'Uploading…' : 'Upload'}</span>
      </button>
      <input
        ref={uploadRef}
        className="media-library-upload-input"
        type="file"
        accept={accept}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onUpload(file)
        }}
      />
    </>
  )
}

function MediaLibraryToolbar(props: MediaLibraryPanelProps & { busy: boolean }) {
  const { state, busy } = props
  const tagRowId = useId()
  const [tagsOpen, setTagsOpen] = useState(false)
  return (
    <div className="media-library-toolbar">
      <MediaLibrarySearchField {...props} />
      <MediaLibraryModes {...props} />
      <span className="media-library-toolbar-divider" aria-hidden="true" />
      <MediaLibraryTagsToggle
        open={tagsOpen}
        controls={tagRowId}
        count={state.tagFilters.length}
        onToggle={() => setTagsOpen((open) => !open)}
      />
      <MediaLibraryTagFilters {...props} id={tagRowId} open={tagsOpen} />
      <MediaLibraryUpload accept={props.accept} busy={busy} uploading={state.uploading} onUpload={props.onUpload} />
    </div>
  )
}

function MediaLibraryReversePanel(props: MediaLibraryPanelProps & { busy: boolean }) {
  const { state, busy } = props
  if (state.mode === 'text') return null
  return (
    <div className="media-library-search-panel">
      <ReverseSearchReference
        mode={state.mode}
        reference={state.reference}
        preparing={state.preparingReference}
        disabled={state.activeArtifactId !== null}
        startSeconds={state.referenceStartSeconds}
        durationSeconds={state.referenceDurationSeconds}
        onFile={props.onReferenceFile}
        onClear={props.onClearReference}
        onStartSeconds={props.onReferenceStart}
        onDurationSeconds={props.onReferenceDuration}
      >
        <p className="dock-help media-library-similar-hint">
          Or choose Similar on any result below.
        </p>
      </ReverseSearchReference>
      {state.reference && (
        <button
          type="button"
          className="dock-button media-library-reverse-submit"
          disabled={busy || state.loading}
          onClick={props.onSearch}
        >
          <Search aria-hidden="true" />Search similar media
        </button>
      )}
    </div>
  )
}

function MediaLibraryNotices({
  state,
  busy,
  onRepairIndexes,
}: Pick<MediaLibraryPanelProps, 'state' | 'onRepairIndexes'> & { busy: boolean }) {
  return (
    <>
      {state.error && (
        <p className="media-library-notice media-library-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{state.error}</span>
        </p>
      )}
      {state.unindexedVisualAssets > 0 && (
        <div className="media-library-notice media-library-warning" role="status">
          <TriangleAlert aria-hidden="true" />
          <span>
            {state.unindexedVisualAssets} media {state.unindexedVisualAssets === 1 ? 'asset is' : 'assets are'} missing from Similar search.
          </span>
          {' '}
          <button
            type="button"
            className="dock-button-quiet"
            disabled={busy || state.loading || state.preparingIndex}
            onClick={onRepairIndexes}
          >
            {state.preparingIndex ? 'Indexing…' : 'Index missing media'}
          </button>
        </div>
      )}
      {state.booksWithErrors.length > 0 && (
        <p className="media-library-notice media-library-warning" role="status">
          <TriangleAlert aria-hidden="true" />
          <span>
            {state.booksWithErrors.length} book
            {state.booksWithErrors.length === 1 ? '' : 's'} could not be searched.
          </span>
        </p>
      )}
    </>
  )
}

function MediaLibraryEmpty({ state, kind }: { state: MediaLibraryPanelState; kind: MediaLibraryKind }) {
  return (
    <div className="media-library-empty">
      <Library size={22} aria-hidden="true" />
      <strong>No {kindNoun(kind)} found</strong>
      <span>
        {state.tagFilters.length > 0
          ? 'No media carries every selected tag. Clear a tag or try another search.'
          : 'Try another search, upload a file, or drop one onto the cell.'}
      </span>
    </div>
  )
}

function MediaLibraryResults(props: MediaLibraryPanelProps & { busy: boolean; now: number }) {
  const { state, kind, busy, now } = props
  if (state.loading && state.assets.length === 0) {
    return (
      <div className="media-library-loading">
        <MediaLibrarySkeleton
          label={state.preparingIndex ? 'Preparing search…' : 'Loading recent media…'}
        />
      </div>
    )
  }
  if (state.assets.length === 0) return <MediaLibraryEmpty state={state} kind={kind} />
  return (
    <div className="vb-media-library-refreshing" data-loading={state.loading ? 'true' : undefined}>
      {state.loading && <LoadingScanBar label="Updating media results…" />}
      <div className="media-library-grid">
        {state.assets.map((asset) => (
          <MediaLibraryCard
            key={`${asset.owningBookId}:${asset.artifactId}`}
            asset={asset}
            state={state}
            targetBookId={props.targetBookId}
            busy={busy}
            now={now}
            onAttach={props.onAttach}
            onSimilar={props.onSimilar}
            onToggleTagFilter={props.onToggleTagFilter}
          />
        ))}
      </div>
    </div>
  )
}

function MediaLibraryFooter({
  state,
  kind,
  busy,
  onLoadMore,
}: Pick<MediaLibraryPanelProps, 'state' | 'kind' | 'onLoadMore'> & { busy: boolean }) {
  return (
    <footer className="dock-footer media-library-footer">
      <span className="dock-footer-status media-library-footer-status">
        <strong>{sortLabel(state)}</strong>
        {' '}
        <span>· {state.assets.length} of {state.page.total} {kindNoun(kind)}</span>
      </span>
      {state.page.hasMore && (
        <button
          type="button"
          className="dock-button-quiet media-library-load-more"
          disabled={busy || state.loadingMore}
          onClick={onLoadMore}
        >
          {state.loadingMore && <BusyIndicator size={13} />}
          {loadMoreLabel(state)}
        </button>
      )}
    </footer>
  )
}

export function MediaLibraryPanel(props: MediaLibraryPanelProps) {
  const { state, kind, onClose } = props
  const busy = props.disabled || state.activeArtifactId !== null || state.preparingReference || state.uploading
  const [now] = useState(() => Date.now())
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || busy || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }

  return (
    <section
      className="media-library-panel"
      aria-label={kind === 'all' ? 'Choose library media' : `Choose ${kind} media`}
      onKeyDown={handleKeyDown}
    >
      <MediaLibraryToolbar {...props} busy={busy} />
      <div className="media-library-results" aria-busy={state.loading || state.loadingMore}>
        <MediaLibraryReversePanel {...props} busy={busy} />
        <MediaLibraryNotices state={state} busy={busy} onRepairIndexes={props.onRepairIndexes} />
        <MediaLibraryResults {...props} busy={busy} now={now} />
      </div>
      <MediaLibraryFooter state={state} kind={kind} busy={busy} onLoadMore={props.onLoadMore} />
    </section>
  )
}
