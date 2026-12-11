import type { CSSProperties, ReactNode } from 'react'
import { ChevronRight, Film } from 'lucide-react'
import { SkeletonCodeLines } from '@/components/videobook/LoadingSkeleton'
import {
  defaultXPostScheduledFor,
  xPostIsoDateTimeValue,
  xPostLocalDateTimeValue,
  type XPostDraft,
  type XPostDraftPatch,
} from '@/videobook/x-post-review'
import {
  buildXPostThreadReplies,
  X_POST_EMPTY_THREAD_MESSAGE,
  xPostThreadAttachedImages,
  xPostThreadCreditsText,
  xPostThreadHasDetails,
  xPostThreadPrompt,
  type XPostThreadOptions,
  type XPostThreadReply,
  type XPostThreadReview,
  type XPostThreadStep,
} from '@/videobook/x-post-thread'
import {
  xConnectionAccountDetail,
  xConnectionPresentation,
  xPostMaxCharacters,
  type XConnectionState,
} from '@/videobook/x-connection'
import type { DeliveryDestination } from '@/videobook/post-delivery-review'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import { useConfirmSheetCompact } from '../useConfirmSheetChrome'
import { PromptEcho } from './RoutedSettings'
import './PostToXBody.css'

type PostToXPreviewAsset = {
  type: string
  mediaUrl: string | null
  thumbnailUrl: string | null
  duration?: number | null
}

type XPostOrientation = XPostDraft['orientation']

type PostToXBodyProps = {
  asset: PostToXPreviewAsset | null
  busy: boolean
  connection?: XConnectionState | null
  draft: XPostDraft
  onChange: (patch: XPostDraftPatch) => void
  onConnect?: () => void
  onDestination?: (destination: DeliveryDestination) => void
  onThreadCreditsChange?: (text: string) => void
  onThreadOptionsChange?: (patch: Partial<XPostThreadOptions>) => void
  onThreadPromptChange?: (stepId: string, text: string) => void
  prompt: string
  sourceLabel: string
  threadReview?: XPostThreadReview | null
}

const ORIENTATIONS: ReadonlyArray<{ value: XPostOrientation; label: string }> = [
  { value: null, label: 'Keep source' },
  { value: 'portrait', label: 'Portrait' },
  { value: 'landscape', label: 'Landscape' },
]

function formatCount(count: number): string {
  return count.toLocaleString('en-US')
}

function characterCount(length: number, maxCharacters: number): string {
  return `${formatCount(length)} / ${formatCount(maxCharacters)} characters`
}

function meterStyle(length: number, maxCharacters: number): CSSProperties {
  const percent = Math.min(100, (length / Math.max(1, maxCharacters)) * 100)
  return { '--confirm-post-meter': `${Math.max(1, percent)}%` } as CSSProperties
}

function dateLabel(value: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Choose a time' : date.toLocaleString(undefined, options)
}

function whenLabel(scheduledFor: string | null): string {
  if (scheduledFor === null) return 'now'
  return dateLabel(scheduledFor, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

function publishLabel(scheduledFor: string | null): string {
  if (scheduledFor === null) return 'Now'
  return dateLabel(scheduledFor, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function orientationLabel(orientation: XPostOrientation): string {
  return ORIENTATIONS.find((option) => option.value === orientation)?.label ?? 'Keep source'
}

function accountInitials(username: string | null): string {
  return username ? username.slice(0, 2).toLowerCase() : 'X'
}

function videoAsset(asset: PostToXPreviewAsset | null): boolean {
  return asset?.type === 'video' || asset?.type === 'final'
}

function replyCountLabel(count: number): string {
  if (count === 0) return 'nothing to post'
  return `posts as ${count} ${count === 1 ? 'reply' : 'replies'}`
}

function repliesLabel(count: number): string {
  return `${count} ${count === 1 ? 'reply' : 'replies'}`
}

function attachedImagesLabel(step: XPostThreadStep): string {
  const attached = xPostThreadAttachedImages(step.images).length
  if (attached === step.images.length) return 'Input images'
  return `Input images · first ${attached} of ${step.images.length} attach`
}

function replyOrdinal(replies: readonly XPostThreadReply[], stepId: string | null): number {
  return replies.findIndex((reply) => reply.stepId === stepId) + 1
}

function threadSummary(review: XPostThreadReview, replies: readonly XPostThreadReply[]): string {
  if (review.loading) return 'Loading'
  if (!review.options.enabled) return 'Off'
  return repliesLabel(replies.length)
}

function postCountLabel(replies: number): string {
  if (replies === 0) return '1 post'
  return `1 post + ${repliesLabel(replies)}`
}

function OptionGroup({
  children,
  compact,
  label,
  value,
}: {
  children: ReactNode
  compact: boolean
  label: string
  value: string
}) {
  if (compact) {
    return (
      <details className="confirm-post-row">
        <summary>
          <span>{label}</span>
          <strong>{value}</strong>
          <ChevronRight size={16} aria-hidden="true" />
        </summary>
        <div className="confirm-post-row-body">{children}</div>
      </details>
    )
  }
  return (
    <div className="confirm-post-option">
      <span className="dock-section-label" aria-hidden="true">{label}</span>
      {children}
    </div>
  )
}

function DestinationSwitch({
  busy,
  handle,
  onDestination,
}: {
  busy: boolean
  handle: string | null
  onDestination: (destination: DeliveryDestination) => void
}) {
  return (
    <div className="confirm-post-destinations">
      <span className="dock-section-label" aria-hidden="true">Send to</span>
      <div className="confirm-post-destination-list" role="group" aria-label="Destination">
        <button type="button" aria-pressed={true} disabled={busy}>
          <b className="confirm-post-destination-mark" aria-hidden="true">X</b>
          X
          {handle && <small aria-hidden="true">@{handle}</small>}
        </button>
        <button type="button" aria-pressed={false} disabled={busy} onClick={() => onDestination('icloud')}>
          iCloud · iPhone
          <ChevronRight size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-pressed={false} disabled={busy} onClick={() => onDestination('download')}>
          Download
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

function PublishTiming({
  busy,
  draft,
  onChange,
}: {
  busy: boolean
  draft: XPostDraft
  onChange: (patch: XPostDraftPatch) => void
}) {
  const scheduled = draft.scheduledFor !== null
  return (
    <>
      <fieldset className="dock-segmented" aria-label="Publish timing" disabled={busy}>
        <button type="button" aria-pressed={!scheduled} onClick={() => scheduled && onChange({ scheduledFor: null })}>
          Now
        </button>
        <button
          type="button"
          aria-pressed={scheduled}
          onClick={() => !scheduled && onChange({ scheduledFor: defaultXPostScheduledFor() })}
        >
          Schedule
        </button>
      </fieldset>
      {scheduled && (
        <label className="dock-field">
          <span>Date and time</span>
          <input
            aria-label="Schedule date and time"
            disabled={busy}
            required
            type="datetime-local"
            value={xPostLocalDateTimeValue(draft.scheduledFor ?? '')}
            onChange={(event) => onChange({
              scheduledFor: xPostIsoDateTimeValue(event.target.value),
            })}
          />
          <small>Uses your local timezone</small>
        </label>
      )}
    </>
  )
}

function VideoOrientation({
  busy,
  image,
  orientation,
  onChange,
}: {
  busy: boolean
  image: boolean
  orientation: XPostOrientation
  onChange: (patch: XPostDraftPatch) => void
}) {
  return (
    <>
      <fieldset className="dock-segmented" aria-label="Video orientation" disabled={busy || image}>
        {ORIENTATIONS.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={orientation === option.value}
            onClick={() => orientation !== option.value && onChange({ orientation: option.value })}
          >
            {option.label}
          </button>
        ))}
      </fieldset>
      {image && <small className="dock-help">Video posts only</small>}
    </>
  )
}

function PostOptions({
  asset,
  busy,
  compact,
  draft,
  onChange,
}: {
  asset: PostToXPreviewAsset | null
  busy: boolean
  compact: boolean
  draft: XPostDraft
  onChange: (patch: XPostDraftPatch) => void
}) {
  return (
    <div className="confirm-post-options" role="group" aria-label="Post options">
      <OptionGroup compact={compact} label="Publish" value={publishLabel(draft.scheduledFor)}>
        <PublishTiming busy={busy} draft={draft} onChange={onChange} />
      </OptionGroup>
      <OptionGroup compact={compact} label="Orientation" value={orientationLabel(draft.orientation)}>
        <VideoOrientation
          busy={busy}
          image={asset?.type === 'image'}
          orientation={draft.orientation}
          onChange={onChange}
        />
      </OptionGroup>
    </div>
  )
}

function ConnectionNotice({
  busy,
  connection,
  onConnect,
}: {
  busy: boolean
  connection: XConnectionState | null
  onConnect?: () => void
}) {
  if (!connection?.status) return null
  const notice = xConnectionPresentation(connection.status, { connecting: connection.connecting })
  if (notice.tone === 'connected') return null
  const action = onConnect && (notice.actionLabel || connection.connecting)
  return (
    <div
      className={`confirm-post-connection confirm-post-connection-${notice.tone}`}
      role="status"
      aria-label="X connection"
    >
      <div>
        <strong>{notice.label}</strong>
        <span>{notice.detail}</span>
        {connection.connecting && connection.authorizeUrl && (
          <a href={connection.authorizeUrl} target="_blank" rel="noopener noreferrer">
            Open the X authorization page
          </a>
        )}
      </div>
      {action && (
        <button type="button" disabled={busy || connection.connecting} onClick={onConnect}>
          {connection.connecting ? 'Waiting…' : notice.actionLabel}
        </button>
      )}
    </div>
  )
}

function PostMedia({ asset, sourceLabel }: { asset: PostToXPreviewAsset | null; sourceLabel: string }) {
  const imageUrl = asset?.type === 'image' ? asset.mediaUrl ?? asset.thumbnailUrl : null
  if (videoAsset(asset) && asset?.mediaUrl) {
    return (
      <div className="confirm-post-media">
        <video
          src={asset.mediaUrl}
          poster={asset.thumbnailUrl ?? undefined}
          controls
          playsInline
          preload="metadata"
        />
      </div>
    )
  }
  if (imageUrl) {
    return (
      <div className="confirm-post-media">
        <img src={imageUrl} alt={`${sourceLabel} post preview`} />
      </div>
    )
  }
  return (
    <div className="confirm-post-media confirm-post-media-empty">
      <Film size={28} aria-hidden="true" />
      <span>Media preview unavailable</span>
    </div>
  )
}

function PostCard({
  asset,
  busy,
  connection,
  draft,
  onChange,
  onConnect,
  sourceLabel,
}: {
  asset: PostToXPreviewAsset | null
  busy: boolean
  connection: XConnectionState | null
  draft: XPostDraft
  onChange: (patch: XPostDraftPatch) => void
  onConnect?: () => void
  sourceLabel: string
}) {
  const maxCharacters = xPostMaxCharacters(connection?.status ?? null)
  const username = connection?.status?.account?.username ?? null
  const untitled = draft.postText.trim() === ''
  const tooLong = draft.postText.length > maxCharacters
  const invalid = untitled || tooLong
  const when = whenLabel(draft.scheduledFor)
  return (
    <article className="confirm-post-card" aria-label="X post preview">
      <header className="confirm-post-author">
        <span className="confirm-post-avatar" aria-hidden="true">{accountInitials(username)}</span>
        <span>
          <strong>{username ?? 'Post preview'}</strong>
          <small>{username ? `@${username}` : sourceLabel} · {when}</small>
        </span>
      </header>
      <ConnectionNotice busy={busy} connection={connection} onConnect={onConnect} />
      <div className="confirm-post-text">
        <label className="sr-only" htmlFor="x-post-title">Title</label>
        <textarea
          id="x-post-title"
          aria-invalid={invalid}
          disabled={busy}
          placeholder="Title (required)"
          required
          rows={3}
          value={draft.postText}
          onChange={(event) => onChange({ postText: event.target.value })}
        />
        <div className={`confirm-post-count${invalid ? ' confirm-post-count-error' : ''}`}>
          <small className={invalid ? 'dock-field-error' : undefined}>
            {untitled ? 'A title is required' : characterCount(draft.postText.length, maxCharacters)}
          </small>
          <span className="confirm-post-meter" style={meterStyle(draft.postText.length, maxCharacters)} aria-hidden="true">
            <span />
          </span>
        </div>
      </div>
      <PostMedia asset={asset} sourceLabel={sourceLabel} />
    </article>
  )
}

function ThreadStep({
  busy,
  index,
  maxCharacters,
  onPromptChange,
  ordinal,
  prompt,
  reply,
  step,
  stepCount,
}: {
  busy: boolean
  index: number
  maxCharacters: number
  onPromptChange?: (stepId: string, text: string) => void
  ordinal: number
  prompt: string
  reply: XPostThreadReply | null
  step: XPostThreadStep
  stepCount: number
}) {
  const promptId = `x-post-thread-prompt-${index}`
  const replyLength = reply?.text.length ?? 0
  const tooLong = replyLength > maxCharacters
  return (
    <article
      className="confirm-post-reply"
      aria-label={stepCount > 1 ? `Generation step ${index + 1}` : 'Generation step'}
    >
      <div className="confirm-post-reply-head">
        {ordinal > 0 && <span>Reply {ordinal} ·</span>}
        <label htmlFor={promptId}>Prompt</label>
        {step.model && (
          <p className="confirm-post-reply-model">
            {step.model.label}
            {step.model.provider && <small>via {step.model.provider}</small>}
          </p>
        )}
        {stepCount > 1 && <small className="confirm-post-reply-step">Step {index + 1} of {stepCount}</small>}
      </div>
      <textarea
        id={promptId}
        aria-invalid={tooLong}
        disabled={busy}
        rows={3}
        value={prompt}
        onChange={(event) => onPromptChange?.(step.id, event.target.value)}
      />
      <small className={tooLong ? 'dock-field-error' : 'confirm-post-reply-meta'}>
        {characterCount(replyLength, maxCharacters)} with heading · {replyCountLabel(reply ? 1 : 0)}
      </small>
      {step.images.length > 0 && (
        <div className="confirm-post-reply-images">
          <span>{attachedImagesLabel(step)}</span>
          <div>
            {step.images.map((image) => (
              <figure key={image.assetId}>
                <img src={image.thumbnailUrl ?? image.mediaUrl ?? undefined} alt={image.label} loading="lazy" decoding="async" />
                <figcaption>{image.label}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </article>
  )
}

function ThreadCredits({
  busy,
  maxCharacters,
  onChange,
  ordinal,
  replyCount,
  text,
}: {
  busy: boolean
  maxCharacters: number
  onChange?: (text: string) => void
  ordinal: number
  replyCount: number
  text: string
}) {
  const tooLong = text.length > maxCharacters
  return (
    <article className="confirm-post-reply" aria-label="Credits">
      <div className="confirm-post-reply-head">
        {ordinal > 0 && <span>Reply {ordinal} ·</span>}
        <label htmlFor="x-post-thread-credits">Credits</label>
      </div>
      <textarea
        id="x-post-thread-credits"
        aria-invalid={tooLong}
        disabled={busy}
        rows={2}
        value={text}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <small className={tooLong ? 'dock-field-error' : 'confirm-post-reply-meta'}>
        {characterCount(text.length, maxCharacters)} · {replyCountLabel(replyCount)}
      </small>
    </article>
  )
}

function ThreadReplies({
  busy,
  maxCharacters,
  onThreadCreditsChange,
  onThreadPromptChange,
  replies,
  review,
}: {
  busy: boolean
  maxCharacters: number
  onThreadCreditsChange?: (text: string) => void
  onThreadPromptChange?: (stepId: string, text: string) => void
  replies: readonly XPostThreadReply[]
  review: XPostThreadReview
}) {
  return (
    <div className="confirm-post-replies">
      {review.context.steps.map((step, index) => (
        <ThreadStep
          key={step.id}
          busy={busy}
          index={index}
          maxCharacters={maxCharacters}
          ordinal={replyOrdinal(replies, step.id)}
          prompt={xPostThreadPrompt(review, step)}
          reply={replies.find((reply) => reply.stepId === step.id) ?? null}
          step={step}
          stepCount={review.context.steps.length}
          onPromptChange={onThreadPromptChange}
        />
      ))}
      {review.context.credits.length > 0 && (
        <ThreadCredits
          busy={busy}
          maxCharacters={maxCharacters}
          ordinal={replyOrdinal(replies, null)}
          replyCount={replies.filter((reply) => reply.stepId === null).length}
          text={xPostThreadCreditsText(review)}
          onChange={onThreadCreditsChange}
        />
      )}
      {replies.length === 0 && (
        <small className="dock-field-error">{X_POST_EMPTY_THREAD_MESSAGE}</small>
      )}
    </div>
  )
}

function ThreadStatus({
  available,
  children,
  review,
}: {
  available: boolean
  children: ReactNode
  review: XPostThreadReview
}) {
  if (review.loading) return <SkeletonCodeLines lines={2} label="Loading generation details…" />
  if (review.error) return <small className="dock-field-error">{review.error}</small>
  if (!available) return <small className="dock-help">No generation details were found.</small>
  return review.options.enabled ? children : null
}

function ThreadSection({
  busy,
  compact,
  maxCharacters,
  onThreadCreditsChange,
  onThreadOptionsChange,
  onThreadPromptChange,
  review,
}: {
  busy: boolean
  compact: boolean
  maxCharacters: number
  onThreadCreditsChange?: (text: string) => void
  onThreadOptionsChange?: (patch: Partial<XPostThreadOptions>) => void
  onThreadPromptChange?: (stepId: string, text: string) => void
  review: XPostThreadReview
}) {
  const replies = buildXPostThreadReplies(review)
  const available = xPostThreadHasDetails(review.context)
  const content = (
    <>
      <label className="confirm-post-thread-toggle">
        <span>
          <strong>Add how-it-was-made thread</strong>
          <small>Reply with the prompt and input images, then thank the original video</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={review.options.enabled}
          disabled={busy || review.loading || !available}
          onChange={(event) => onThreadOptionsChange?.({ enabled: event.target.checked })}
        />
      </label>
      <ThreadStatus available={available} review={review}>
        <ThreadReplies
          busy={busy}
          maxCharacters={maxCharacters}
          replies={replies}
          review={review}
          onThreadCreditsChange={onThreadCreditsChange}
          onThreadPromptChange={onThreadPromptChange}
        />
      </ThreadStatus>
    </>
  )
  return (
    <section className="confirm-post-thread" aria-label="How it was made thread">
      {compact
        ? (
            <OptionGroup compact label="How-it-was-made thread" value={threadSummary(review, replies)}>
              {content}
            </OptionGroup>
          )
        : content}
    </section>
  )
}

export function PostToXSummary({
  asset,
  threadReview,
}: {
  asset: PostToXPreviewAsset | null
  threadReview?: XPostThreadReview | null
}) {
  const video = videoAsset(asset)
  const replies = video && threadReview ? buildXPostThreadReplies(threadReview).length : 0
  const duration = video && asset?.duration ? ` · video ${formatMediaTime(asset.duration)}` : ''
  return <span className="confirm-post-summary">{postCountLabel(replies)}{duration}</span>
}

export function PostToXBody({
  asset,
  busy,
  connection = null,
  draft,
  onChange,
  onConnect,
  onDestination,
  onThreadCreditsChange,
  onThreadOptionsChange,
  onThreadPromptChange,
  prompt,
  sourceLabel,
  threadReview = null,
}: PostToXBodyProps) {
  const compact = useConfirmSheetCompact()
  const maxCharacters = xPostMaxCharacters(connection?.status ?? null)
  const accountDetail = connection?.status ? xConnectionAccountDetail(connection.status) : null
  const thread = videoAsset(asset) && threadReview ? threadReview : null
  return (
    <div className={`confirm-post${compact ? ' confirm-post-compact' : ''}`}>
      <div className={`confirm-post-layout${thread ? '' : ' confirm-post-layout-solo'}`}>
        <PromptEcho prompt={prompt} />
        {onDestination && (
          <DestinationSwitch
            busy={busy}
            handle={connection?.status?.account?.username ?? null}
            onDestination={onDestination}
          />
        )}
        <PostOptions asset={asset} busy={busy} compact={compact} draft={draft} onChange={onChange} />
        {accountDetail && <p className="confirm-post-account">{accountDetail}</p>}
        <PostCard
          asset={asset}
          busy={busy}
          connection={connection}
          draft={draft}
          sourceLabel={sourceLabel}
          onChange={onChange}
          onConnect={onConnect}
        />
        {thread && (
          <ThreadSection
            busy={busy}
            compact={compact}
            maxCharacters={maxCharacters}
            review={thread}
            onThreadCreditsChange={onThreadCreditsChange}
            onThreadOptionsChange={onThreadOptionsChange}
            onThreadPromptChange={onThreadPromptChange}
          />
        )}
      </div>
    </div>
  )
}
