import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import type { Sequence } from 'videobook-engine'
import type { CanonicalPlaybackAsset, CanonicalSequenceGraphics } from '@/remotion/CanonicalSequenceComposition'
import { CanonicalSequencePlayer } from './CanonicalSequencePlayer'
import type { CanonicalSequencePlayerHandle } from './CanonicalSequencePlayer'
import { MediaLoadingOverlay } from './LoadingSkeleton'
import { captureDismissedComposerFocus } from '@/videobook/command-composer-focus'

export type WorkspaceMediaPreview = {
  label: string
  assetId: string
  type: string
  url: string | null
  thumbnailUrl?: string | null
  files: { name: string; url: string }[]
  initialFile?: string
  opener: HTMLElement | null
}

type Props = {
  media?: WorkspaceMediaPreview
  sequence?: Sequence
  sequenceGraphics?: CanonicalSequenceGraphics | null
  assets: CanonicalPlaybackAsset[]
  opener: HTMLElement | null
  initialFrame?: number
  onActions: () => void
  onClose: () => void
  composerPortalRef?: (element: HTMLDivElement | null) => void
  actionsOpen?: boolean
}

export function WorkspacePreviewDialog({ media, sequence, sequenceGraphics = null, assets, opener, initialFrame = 0, onActions, onClose, composerPortalRef, actionsOpen = false }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const playerRef = useRef<CanonicalSequencePlayerHandle>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [filename, setFilename] = useState(media?.initialFile ?? '')
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [buffering, setBuffering] = useState(false)
  const file = media?.files.find((entry) => entry.name === filename)
  const url = file?.url ?? media?.url
  const type = file ? /\.(?:mp4|webm|mov)$/iu.test(file.name) ? 'video' : /\.(?:wav|mp3|m4a|weba|ogg)$/iu.test(file.name) ? 'audio' : /\.(?:png|jpg|jpeg|webp|gif)$/iu.test(file.name) ? 'image' : 'file' : media?.type
  const isVisualMedia = Boolean(url) && (type === 'image' || type === 'video' || type === 'final')
  const mediaLoading = isVisualMedia && (loadedUrl !== url || buffering)
  const close = () => { const restore = captureDismissedComposerFocus(opener); onClose(); restore() }

  useEffect(() => {
    if (!url || !isVisualMedia) return
    if (type === 'image') {
      const image = imageRef.current
      if (!image || !image.complete || image.naturalWidth <= 0) return
      const frame = window.requestAnimationFrame(() => setLoadedUrl(url))
      return () => window.cancelAnimationFrame(frame)
    }
    const video = videoRef.current
    if (!video || video.readyState < 2) return
    const frame = window.requestAnimationFrame(() => {
      setLoadedUrl(url)
      setBuffering(false)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [isVisualMedia, type, url])

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    playerRef.current?.seekTo(initialFrame)
    return () => dialog?.close()
  }, [initialFrame])

  return createPortal(<dialog ref={dialogRef} className="workspace-actions-dialog workspace-preview-dialog" aria-label={media?.label ?? 'Sequence preview'}
    onCancel={(event) => { event.preventDefault(); close() }}>
    <header><h2>{media?.label ?? 'Sequence preview'}</h2><button type="button" aria-label="Close preview" onClick={close}><X size={18} /></button></header>
    <div className="workspace-preview-content" aria-busy={mediaLoading || undefined}>
      {media && <label>Version or file<select value={filename} onChange={(event) => { setBuffering(false); setFilename(event.target.value) }}>
        <option value="">Current media</option>{media.files.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
      </select></label>}
      {sequence && <CanonicalSequencePlayer ref={playerRef} sequence={sequence} assets={assets} graphics={sequenceGraphics} editingEnabled={false} onFrameUpdate={() => undefined} onKeyboardAction={() => undefined} />}
      {media && !url && <p role="status">This media has no playable file yet. Its cell on the board shows the processing status.</p>}
      {url && type === 'image' && (
        <img
          ref={imageRef}
          src={url}
          alt={media?.label ?? 'Media preview'}
          onLoad={() => setLoadedUrl(url)}
          onError={() => setLoadedUrl(url)}
        />
      )}
      {url && (type === 'video' || type === 'final') && (
        <video
          ref={videoRef}
          src={url}
          poster={media?.thumbnailUrl ?? undefined}
          controls
          playsInline
          preload="metadata"
          onLoadedData={() => { setLoadedUrl(url); setBuffering(false) }}
          onCanPlay={() => { setLoadedUrl(url); setBuffering(false) }}
          onPlaying={() => { setLoadedUrl(url); setBuffering(false) }}
          onWaiting={() => setBuffering(true)}
          onError={() => { setLoadedUrl(url); setBuffering(false) }}
        />
      )}
      {url && type === 'audio' && <audio src={url} controls preload="metadata" />}
      {mediaLoading && <MediaLoadingOverlay label={type === 'image' ? 'Loading image…' : buffering ? 'Buffering video…' : 'Loading video…'} />}
      {url && <a href={url} target="_blank" rel="noreferrer">Open current file</a>}
      <button type="button" onClick={onActions}>More actions</button>
    </div>
    {actionsOpen && <div className="workspace-preview-composer-host" ref={composerPortalRef} />}
  </dialog>, document.body)
}
