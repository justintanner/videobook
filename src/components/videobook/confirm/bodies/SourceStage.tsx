import { useEffect, useRef, type ReactNode } from 'react'
import { MediaLibraryAssetPreview } from '@/components/videobook/MediaLibraryAssetPreview'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import type { RoutedSourceMedia } from '@/videobook/routed-review-layout'
import './SourceStage.css'

function SourceFrame({
  label,
  mediaUrl,
  seconds,
}: {
  label: string
  mediaUrl: string
  seconds: number
}) {
  const ref = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    const video = ref.current
    if (video && video.readyState >= 1) video.currentTime = seconds
  }, [seconds])
  return (
    <video
      ref={ref}
      src={mediaUrl}
      preload="auto"
      muted
      playsInline
      aria-label={label}
      onLoadedMetadata={(event) => {
        event.currentTarget.currentTime = seconds
      }}
    />
  )
}

function sourceCaption(source: RoutedSourceMedia): string {
  const duration = source.duration !== null && source.duration > 0
    ? ` · ${formatMediaTime(source.duration)}`
    : ''
  return ` · ${source.type}${duration}`
}

export function SourceStage({
  children = null,
  className,
  frameSeconds = null,
  source,
}: {
  children?: ReactNode
  className: string
  frameSeconds?: number | null
  source: RoutedSourceMedia
}) {
  const frameUrl = frameSeconds !== null && source.type === 'video' ? source.mediaUrl : null
  return (
    <figure className={`confirm-stage confirm-source-stage ${className}`}>
      {frameUrl && frameSeconds !== null
        ? <SourceFrame label={`${source.address} at ${formatMediaTime(frameSeconds)}`} mediaUrl={frameUrl} seconds={frameSeconds} />
        : <MediaLibraryAssetPreview asset={source} eager />}
      <figcaption>
        <span className="confirm-source-stage-address">{source.address}</span>
        {sourceCaption(source)}
      </figcaption>
      {children}
    </figure>
  )
}
