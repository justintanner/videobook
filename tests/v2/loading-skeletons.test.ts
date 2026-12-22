import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  CanvasLoadingSkeleton,
  EditorWorkspaceSkeleton,
  LoadingScanBar,
  MediaLibrarySkeleton,
  MediaLoadingOverlay,
  SheetLoadingSkeleton,
  SkeletonCodeLines,
  SkeletonMetricCards,
  SkeletonRows,
  TimelineLoadingFallback,
  TopbarActivityBar,
} from '@/components/videobook/LoadingSkeleton'
import { BookUsageCounter } from '@/components/videobook/BookUsageCounter'
import { ComposerActionsPanel } from '@/components/videobook/ComposerActionsPanel'
import { JobsScreen } from '@/components/videobook/JobsScreen'
import { MediaLibraryAssetPreview } from '@/components/videobook/MediaLibraryAssetPreview'
import { MediaLibraryPanel, type MediaLibraryPanelState } from '@/components/videobook/MediaLibraryPanel'
import { SettingsScreen } from '@/components/videobook/SettingsScreen'
import { emptyChatModelCatalog } from '@/videobook/chat-models'
import { SpeakCommandPreview } from '@/components/videobook/SpeakCommandPreview'
import { WorkspaceActionSheet } from '@/components/videobook/WorkspaceActionSheet'
import { initialXConnectionState } from '@/videobook/x-connection'
import type { LibraryAssetRecord } from '@/videobook/workspace-responses'

const skeletonCss = readFileSync(new URL('../../src/components/videobook/LoadingSkeleton.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8')
const confirmSheetTsx = readFileSync(new URL('../../src/components/videobook/confirm/ConfirmSheet.tsx', import.meta.url), 'utf8')
const appTsx = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')

function rgbTriples(text: string): string[] {
  const hexes = [...text.matchAll(/#([0-9a-f]{6})\b/gi)].map((match) => {
    const value = match[1]!
    return [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16)).join(',')
  })
  const rgbas = [...text.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return [...hexes, ...rgbas]
}

const ignore = () => undefined
const noopAsync = async () => undefined

const sampleAsset: LibraryAssetRecord = {
  id: 'asset-1',
  artifactId: 'artifact-1',
  label: 'City dusk',
  objectHash: null,
  type: 'image',
  createdAt: '2026-12-01T00:00:00.000Z',
  mediaUrl: '/files/book-1/artifact-1/original.png',
  thumbnailUrl: '/files/book-1/artifact-1/thumb.jpg',
  status: 'ready',
  origin: null,
  prompt: null,
  width: 1920,
  height: 1080,
  duration: null,
  fps: null,
  waveform: null,
  audioInfo: null,
  analysisInfo: null,
  transcript: null,
  visionAnalysis: null,
  tags: null,
  errorMessage: null,
  owningBookId: 'book-1',
  owningBookName: 'dusk',
  lastUsedAt: null,
}

function mediaLibraryState(overrides: Partial<MediaLibraryPanelState> = {}): MediaLibraryPanelState {
  return {
    unindexedVisualAssets: 0,
    preparingIndex: false,
    cellId: null,
    query: '',
    draftQuery: '',
    assets: [],
    page: { offset: 0, limit: 24, total: 0, hasMore: false },
    booksWithErrors: [],
    loading: false,
    loadingMore: false,
    error: null,
    activeArtifactId: null,
    tagFilters: [],
    tagSuggestions: [],
    mode: 'text',
    reference: null,
    referenceStartSeconds: '',
    referenceDurationSeconds: '',
    preparingReference: false,
    uploading: false,
    ...overrides,
  }
}

describe('LoadingSkeleton palette and motion contracts', () => {
  it('uses only palette colors and respects prefers-reduced-motion', () => {
    const allowed = new Set([...rgbTriples(palette), '0,0,0'])
    const offPalette = [...new Set(rgbTriples(skeletonCss))].filter((triple) => !allowed.has(triple))
    expect(offPalette).toEqual([])
    expect(skeletonCss).toContain('@media (prefers-reduced-motion: reduce)')
    expect(skeletonCss).toContain('.vb-spin')
    expect(skeletonCss).toContain('.vb-skeleton::after')
    expect(skeletonCss).toContain('.vb-activity-bar::after')
    expect(skeletonCss).toContain('.vb-scan-bar::after')
  })

  it('replaces empty Suspense fallbacks and uses notebook-scoped refresh for cell CRUD', () => {
    expect(confirmSheetTsx).not.toContain('<Suspense fallback={null}>')
    expect(confirmSheetTsx).toContain('SheetLoadingSkeleton')
    expect(appTsx).not.toContain('<Suspense fallback={null}>')
    expect(appTsx).toContain('<TopbarActivityBar')
    expect(appTsx).toContain('<CanvasLoadingSkeleton')
    expect(appTsx).toContain('<TimelineLoadingFallback />')
  })
})

describe('LoadingSkeleton primitives', () => {
  it('renders activity bar only when active', () => {
    expect(renderToStaticMarkup(createElement(TopbarActivityBar, { active: false }))).toBe('')
    const activeHtml = renderToStaticMarkup(createElement(TopbarActivityBar, { active: true, label: 'Working…' }))
    expect(activeHtml).toContain('vb-activity-bar')
    expect(activeHtml).toContain('role="progressbar"')
  })

  it('renders structured skeletons for canvas, sheets, editors, library, lists, metrics, code, and media overlays', () => {
    expect(renderToStaticMarkup(createElement(CanvasLoadingSkeleton, { label: 'Loading notebook…' }))).toContain('vb-canvas-skeleton-grid')
    expect(renderToStaticMarkup(createElement(SheetLoadingSkeleton, { label: 'Loading action…' }))).toContain('vb-sheet-skeleton-fields')
    expect(renderToStaticMarkup(createElement(EditorWorkspaceSkeleton, { label: 'Loading subtitles…', timeline: true }))).toContain('vb-editor-skeleton-timeline')
    expect(renderToStaticMarkup(createElement(TimelineLoadingFallback))).toContain('Opening timeline preview…')
    expect(renderToStaticMarkup(createElement(MediaLibrarySkeleton, { label: 'Loading recent media…' }))).toContain('vb-media-library-skeleton-grid')
    expect(renderToStaticMarkup(createElement(LoadingScanBar, { label: 'Refreshing…' }))).toContain('vb-scan-bar')
    expect(renderToStaticMarkup(createElement(SkeletonRows, { count: 3, label: 'Loading rows…', thumb: true, pill: true }))).toContain('vb-rows-skeleton-thumb')
    expect(renderToStaticMarkup(createElement(SkeletonMetricCards, { count: 2, label: 'Loading metrics…' }))).toContain('vb-metrics-skeleton')
    expect(renderToStaticMarkup(createElement(SkeletonCodeLines, { lines: 3, label: 'Loading JSON…' }))).toContain('vb-code-skeleton')
    expect(renderToStaticMarkup(createElement(MediaLoadingOverlay, { label: 'Loading video…' }))).toContain('vb-media-stage-loader')
  })
})

describe('Component loading skeletons and animations', () => {
  it('shows a skeleton body in WorkspaceActionSheet while loading instead of blank space', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceActionSheet, {
      action: null,
      variants: [],
      context: { bookId: 'book-1', notebookId: 'nb-1', choices: {}, media: {} },
      draft: null,
      review: null,
      result: null,
      loading: true,
      error: null,
      busy: false,
      applyFormId: 'command-composer-form',
      onChange: ignore,
      onPatch: ignore,
      onBack: ignore,
      onOpenAction: ignore,
      onCancel: ignore,
    }))
    expect(html).toContain('vb-sheet-skeleton')
    expect(html).toContain('Loading action…')
  })

  it('shows a media card grid skeleton on initial load and a scan bar while refreshing results', () => {
    const initialHtml = renderToStaticMarkup(createElement(MediaLibraryPanel, {
      disabled: false,
      state: mediaLibraryState({ loading: true, assets: [] }),
      kind: 'all',
      accept: 'image/*,video/*',
      targetBookId: 'book-1',
      onClose: ignore,
      onMode: ignore,
      onDraftQuery: ignore,
      onSearch: ignore,
      onLoadMore: ignore,
      onAttach: ignore,
      onUpload: ignore,
      onReferenceFile: ignore,
      onClearReference: ignore,
      onReferenceStart: ignore,
      onReferenceDuration: ignore,
      onSimilar: ignore,
      onRepairIndexes: ignore,
      onToggleTagFilter: ignore,
      onClearTagFilters: ignore,
      onTagQuery: ignore,
    }))
    expect(initialHtml).toContain('vb-media-library-skeleton-grid')
    expect(initialHtml).toContain('Loading recent media…')

    const refreshingHtml = renderToStaticMarkup(createElement(MediaLibraryPanel, {
      disabled: false,
      state: mediaLibraryState({ loading: true, assets: [sampleAsset] }),
      kind: 'all',
      accept: 'image/*,video/*',
      targetBookId: 'book-1',
      onClose: ignore,
      onMode: ignore,
      onDraftQuery: ignore,
      onSearch: ignore,
      onLoadMore: ignore,
      onAttach: ignore,
      onUpload: ignore,
      onReferenceFile: ignore,
      onClearReference: ignore,
      onReferenceStart: ignore,
      onReferenceDuration: ignore,
      onSimilar: ignore,
      onRepairIndexes: ignore,
      onToggleTagFilter: ignore,
      onClearTagFilters: ignore,
      onTagQuery: ignore,
    }))
    expect(refreshingHtml).toContain('vb-scan-bar')
    expect(refreshingHtml).toContain('data-loading="true"')
  })

  it('wraps image previews in a shimmer frame until loaded', () => {
    const html = renderToStaticMarkup(createElement(MediaLibraryAssetPreview, {
      asset: { type: 'image', mediaUrl: '/files/b/a/img.png', thumbnailUrl: '/files/b/a/thumb.jpg', duration: null },
    }))
    expect(html).toContain('vb-media-preview-frame')
    expect(html).toContain('data-loading="true"')
  })

  it('renders skeletons and spinning refresh icons on Jobs, Settings, Actions, Voices, and Usage surfaces', () => {
    const jobsHtml = renderToStaticMarkup(createElement(JobsScreen, {
      bookName: 'demo',
      jobs: [],
      plans: [],
      assets: [],
      cells: [],
      now: Date.UTC(2026, 11, 11, 6, 0, 0),
      busy: false,
      refreshing: true,
      onRefresh: ignore,
      onCancelJob: ignore,
      onRetryJob: ignore,
      onContinuePlan: ignore,
      onRevisePlan: ignore,
    }))
    expect(jobsHtml).toContain('vb-spin')
    expect(jobsHtml).toContain('vb-rows-skeleton')
    expect(jobsHtml).toContain('Loading jobs…')
    expect(jobsHtml).not.toContain('No jobs recorded')

    const settingsHtml = renderToStaticMarkup(createElement(SettingsScreen, {
      providers: [],
      loading: true,
      error: null,
      refreshed: false,
      storage: null,
      bookId: 'book-1',
      bookName: 'demo',
      connection: initialXConnectionState,
      busy: false,
      onRefresh: noopAsync,
      onSave: noopAsync,
      onConnect: ignore,
      catalog: emptyChatModelCatalog,
      onCatalogChange: () => {},
      selectedChatModel: '',
      onChatModelChange: ignore,
    }))
    expect(settingsHtml).toContain('vb-spin')
    expect(settingsHtml).toContain('Loading models…')
    expect(settingsHtml).toContain('Loading providers…')
    expect(settingsHtml).toContain('Loading storage…')
    expect(settingsHtml).not.toContain('Astra')
    expect(settingsHtml).toContain('vb-rows-skeleton')
    expect(settingsHtml).toContain('vb-metrics-skeleton')

    const actionsHtml = renderToStaticMarkup(createElement(ComposerActionsPanel, {
      actions: [],
      groups: [],
      group: '',
      query: '',
      context: { bookId: 'book-1', notebookId: 'nb-1', choices: {}, media: {} },
      loading: true,
      error: null,
      listId: 'actions-list',
      selectedIndex: 0,
      onGroupChange: ignore,
      onClose: ignore,
      onSelect: ignore,
    }))
    expect(actionsHtml).toContain('vb-rows-skeleton')
    expect(actionsHtml).toContain('Loading actions…')

    const voicesHtml = renderToStaticMarkup(createElement(SpeakCommandPreview, {
      voices: [],
      selectedVoiceId: '',
      playingVoiceId: null,
      warning: null,
      loading: true,
      error: null,
      speakDisabled: true,
      onCategoryChange: ignore,
      onSelect: ignore,
      onTogglePreview: ignore,
      onRefresh: ignore,
      onSpeak: ignore,
      onClose: ignore,
    }))
    expect(voicesHtml).toContain('vb-spin')
    expect(voicesHtml).toContain('vb-rows-skeleton')
    expect(voicesHtml).toContain('Loading voices…')

    const usageHtml = renderToStaticMarkup(createElement(BookUsageCounter, {
      bookName: 'demo',
      enabled: true,
      snapshot: null,
      stale: false,
      onRetry: ignore,
    }))
    expect(usageHtml).toContain('vb-metrics-skeleton')
    expect(usageHtml).toContain('Loading usage…')
  })
})
