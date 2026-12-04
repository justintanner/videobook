import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, Cloud, Copy, Download, Film, Lock, Pause, Play, Sparkles, TriangleAlert, X } from 'lucide-react'
import type { PostView } from '../../../../../server/src/posts/post-contract'
import type { AssetRecord } from '@/videobook/workspace-responses'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import {
  deliveryCaptionLocked,
  deliveryStatusView,
  icloudShareHint,
  postAwaitingLink,
  postLinkPrompt,
  POST_CAPTION_LIMIT,
  type DeliveryDestination,
  type PostDeliveryReview,
} from '@/videobook/post-delivery-review'
import type { PostDownload } from '../../../../../server/src/posts/post-folder'
import { icloudFolderError } from '../../../../../server/src/posts/post-folder'
import {
  PLATFORM_NAMES,
  PLATFORM_TAG_LIMITS,
  POST_COPY_LANGUAGE_NAMES,
  POST_COPY_LANGUAGES,
  type PostCopyLanguage,
} from '../../../../../server/src/posts/post-copy-format'
import {
  addCopyTag,
  COPY_PLATFORMS,
  COPY_PROMPT_PRESETS,
  copyCaption,
  copyLimitStatus,
  copyProvenance,
  currentCopyVersion,
  editCopyVersion,
  removeCopyTag,
  stepCopyVersion,
  type PostCopyState,
} from '@/videobook/post-copy-review'
import { PostLinkField, type PostLinkArgs } from '../../PostLinkField'
import { DeliveryStatus } from './DeliveryStatus'
import './PostDeliveryBody.css'

const LANGUAGE_LABELS: Readonly<Record<PostCopyLanguage, string>> = { en: 'EN', th: 'TH · ไทย' }
const COPIED_FOR_MS = 1600

type PostDeliveryBodyProps = {
  post: PostView
  asset: AssetRecord | null
  review: PostDeliveryReview
  busy: boolean
  downloadingClip: boolean
  downloadBlocked: string | null
  onCopyChange: (copy: PostCopyState) => void
  onLanguage: (language: PostCopyLanguage) => void
  onRegen: () => void
  onFolderChange: (folder: string) => void
  onDestination: (destination: DeliveryDestination) => void
  onPostToX: () => void
  onCopyCaption: (caption: string) => Promise<boolean>
  onDownloadClip: () => void
  onOpenPost: () => void
  onLink: (args: PostLinkArgs) => Promise<unknown>
}

function mediaFacts(asset: AssetRecord | null): string {
  if (!asset) return 'Media details unavailable'
  const facts = [
    asset.duration ? formatMediaTime(asset.duration) : null,
    asset.width && asset.height ? `${asset.width}×${asset.height}` : null,
  ].filter(Boolean)
  return facts.length ? facts.join(' · ') : asset.type
}

function clipFrame(asset: AssetRecord | null): CSSProperties {
  const ratio = asset?.width && asset.height ? `${asset.width} / ${asset.height}` : '9 / 16'
  return { '--post-delivery-clip-ratio': ratio } as CSSProperties
}

function meterFill(length: number, limit: number): CSSProperties {
  const percent = Math.max(2, Math.min(100, (length / Math.max(1, limit)) * 100))
  return { '--post-delivery-meter': `${percent}%` } as CSSProperties
}

function SectionHeading({ label, meta }: { label: ReactNode; meta?: ReactNode }) {
  return (
    <div className="confirm-section-heading post-delivery-heading">
      <span>{label}</span>
      {meta && <strong>{meta}</strong>}
    </div>
  )
}

function ClipMedia({ post, asset }: Pick<PostDeliveryBodyProps, 'post' | 'asset'>) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const toggle = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play().catch(() => setPlaying(false))
    else video.pause()
  }
  if (!asset?.mediaUrl) return <span className="post-delivery-media-fallback"><Film size={22} aria-hidden="true" /></span>
  if (asset.type === 'image') return <img src={asset.mediaUrl} alt="" />
  return (
    <>
      <video
        ref={videoRef}
        src={asset.mediaUrl}
        poster={asset.thumbnailUrl ?? undefined}
        muted
        loop
        playsInline
        preload="metadata"
        aria-label={`${post.address} clip`}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button type="button" className={`post-delivery-play${playing ? ' post-delivery-playing' : ''}`} aria-label={`${playing ? 'Pause' : 'Play'} the ${post.address} clip`} onClick={toggle}>
        {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
      </button>
    </>
  )
}

function ClipSection({ post, asset, busy, downloadingClip, downloadBlocked, onDownloadClip, onOpenPost }: Pick<PostDeliveryBodyProps, 'post' | 'asset' | 'busy' | 'downloadingClip' | 'downloadBlocked' | 'onDownloadClip' | 'onOpenPost'>) {
  const frozen = Boolean(post.definition.source?.snapshotArtifactId)
  return (
    <section className={`post-delivery-section post-delivery-clip${frozen ? '' : ' post-delivery-clip-blocked'}`} aria-label={`Clip ${post.address}`}>
      <SectionHeading label="01 · Clip" meta={post.address} />
      <div className="post-delivery-clip-frame" style={clipFrame(asset)}>
        <ClipMedia post={post} asset={asset} />
      </div>
      <div className="post-delivery-clip-side">
        <p className="post-delivery-clip-facts">
          <strong>{asset?.label ?? post.label}</strong>
          <span>{mediaFacts(asset)}</span>
        </p>
        {frozen
          ? <p className="post-delivery-note">Saved {new Date(post.definition.createdAt).toLocaleString()}</p>
          : <p className="post-delivery-warning"><TriangleAlert size={14} aria-hidden="true" />No saved source clip</p>}
        {post.runtime.download?.completedAt && <p className="post-delivery-done"><Check size={14} aria-hidden="true" />Downloaded before; downloading again gives the same files</p>}
        <div className="confirm-actions-row">
          {!frozen && <button type="button" onClick={onOpenPost}>Choose a clip in the Post panel</button>}
          <button
            type="button"
            disabled={busy || Boolean(downloadBlocked)}
            title={downloadBlocked ?? 'Download the clip and caption.txt'}
            onClick={onDownloadClip}
          >
            <Download size={15} aria-hidden="true" />
            {downloadingClip ? 'Preparing…' : 'Download clip'}
          </button>
        </div>
      </div>
    </section>
  )
}

function CopyToolbar({ review, disabled, onCopyChange, onLanguage }: Pick<PostDeliveryBodyProps, 'review' | 'onCopyChange' | 'onLanguage'> & { disabled: boolean }) {
  const copy = review.copy
  return (
    <div className="post-delivery-toolbar">
      <fieldset className="confirm-segmented post-delivery-platforms" aria-label="Platform" disabled={disabled}>
        {COPY_PLATFORMS.map(item => (
          <button key={item.id} type="button" aria-pressed={copy.platform === item.id} onClick={() => onCopyChange({ ...copy, platform: item.id })}>{item.label}</button>
        ))}
      </fieldset>
      <fieldset className="confirm-segmented post-delivery-languages" aria-label="Caption language" disabled={disabled}>
        {POST_COPY_LANGUAGES.map(language => (
          <button key={language} type="button" aria-pressed={copy.language === language} onClick={() => onLanguage(language)}>{LANGUAGE_LABELS[language]}</button>
        ))}
      </fieldset>
    </div>
  )
}

function VersionStepper({ copy, disabled, onCopyChange }: { copy: PostCopyState; disabled: boolean; onCopyChange: (copy: PostCopyState) => void }) {
  const track = copy.tracks[copy.language]
  if (!track || track.versions.length < 2) return null
  return (
    <span className="post-delivery-versions">
      <button type="button" aria-label="Previous caption version" disabled={disabled || track.index === 0} onClick={() => onCopyChange(stepCopyVersion(copy, -1))}><ChevronLeft size={16} aria-hidden="true" /></button>
      <small>v{track.index + 1} / {track.versions.length}</small>
      <button type="button" aria-label="Next caption version" disabled={disabled || track.index === track.versions.length - 1} onClick={() => onCopyChange(stepCopyVersion(copy, 1))}><ChevronRight size={16} aria-hidden="true" /></button>
    </span>
  )
}

function LengthMeter({ length, limit, over }: { length: number; limit: number; over: boolean }) {
  return (
    <span className={`post-delivery-length${over ? ' post-delivery-length-over' : ''}`}>
      <small className={over ? 'confirm-field-error' : undefined}>{length.toLocaleString()} / {limit.toLocaleString()}</small>
      <span className="post-delivery-meter" style={meterFill(length, limit)} aria-hidden="true"><span /></span>
    </span>
  )
}

function TagEditor({ copy, disabled, onCopyChange }: { copy: PostCopyState; disabled: boolean; onCopyChange: (copy: PostCopyState) => void }) {
  const [draft, setDraft] = useState('')
  const tags = currentCopyVersion(copy)?.tags ?? []
  const commit = () => {
    if (!draft.trim()) return
    onCopyChange(addCopyTag(copy, draft))
    setDraft('')
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      commit()
    } else if (event.key === 'Backspace' && !draft && tags.length) {
      onCopyChange(removeCopyTag(copy, tags[tags.length - 1]))
    }
  }
  return (
    <div className="post-delivery-tags" lang={copy.language}>
      <span className="post-delivery-tags-label">
        <label htmlFor="post-delivery-tag">Tags</label>
        <small>· after the caption</small>
      </span>
      {tags.map(tag => (
        <span key={tag} className="post-delivery-tag">
          #{tag}
          <button type="button" aria-label={`Remove tag ${tag}`} disabled={disabled} onClick={() => onCopyChange(removeCopyTag(copy, tag))}><X size={14} aria-hidden="true" /></button>
        </span>
      ))}
      <input
        id="post-delivery-tag"
        type="text"
        value={draft}
        disabled={disabled}
        spellCheck={false}
        placeholder={tags.length ? '+ tag' : 'Add a tag, then Enter'}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={commit}
      />
      <small>{tags.length} of {PLATFORM_TAG_LIMITS[copy.platform]} recommended</small>
    </div>
  )
}

function RegenPanel({ copy, disabled, onCopyChange, onRegen }: { copy: PostCopyState; disabled: boolean; onCopyChange: (copy: PostCopyState) => void; onRegen: () => void }) {
  const addPreset = (preset: string) => onCopyChange({ ...copy, prompt: copy.prompt.trim() ? `${copy.prompt.trim()}, ${preset.toLowerCase()}` : preset })
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey) return
    event.preventDefault()
    if (!disabled) onRegen()
  }
  return (
    <div className="post-delivery-regen">
      <div className="confirm-actions-row post-delivery-regen-row">
        <label className="sr-only" htmlFor="post-delivery-astra">Regen with Astra</label>
        <input
          id="post-delivery-astra"
          type="text"
          value={copy.prompt}
          disabled={disabled}
          maxLength={1000}
          placeholder="Tell Astra how to rewrite — punchier hook, mention the rain, 3 tags…"
          aria-describedby="post-delivery-astra-context"
          onChange={event => onCopyChange({ ...copy, prompt: event.target.value })}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="post-delivery-button-primary" disabled={disabled} onClick={onRegen}>
          <Sparkles size={14} aria-hidden="true" />Regen with Astra
        </button>
      </div>
      <div className="confirm-chips post-delivery-presets">
        {COPY_PROMPT_PRESETS.map(preset => (
          <button key={preset} type="button" disabled={disabled} onClick={() => addPreset(preset)}>+ {preset}</button>
        ))}
      </div>
      <small id="post-delivery-astra-context">video analysis + your note · {PLATFORM_NAMES[copy.platform]} · {POST_COPY_LANGUAGE_NAMES[copy.language]}</small>
    </div>
  )
}

function CopyCaptionButton({ caption, disabled, onCopyCaption }: { caption: string; disabled: boolean; onCopyCaption: (caption: string) => Promise<boolean> }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  const copy = async () => {
    if (!(await onCopyCaption(caption))) return
    setCopied(true)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), COPIED_FOR_MS)
  }
  return (
    <button
      type="button"
      className={copied ? 'post-delivery-button-done' : undefined}
      disabled={disabled || !caption.trim()}
      onClick={() => void copy()}
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      <span aria-live="polite">{copied ? 'Copied' : 'Copy caption'}</span>
    </button>
  )
}

function CaptionMeta({ post, copy, locked }: { post: PostView; copy: PostCopyState; locked: boolean }) {
  const target = `${PLATFORM_NAMES[locked ? post.definition.platform : copy.platform]} · ${POST_COPY_LANGUAGE_NAMES[copy.language]}`
  if (!locked) return target
  return <>{target} · <span className="post-delivery-locked"><Lock size={12} aria-hidden="true" />Locked</span></>
}

function CaptionProvenance({ post, copy, locked }: { post: PostView; copy: PostCopyState; locked: boolean }) {
  return (
    <p className="post-delivery-note post-delivery-provenance">
      {locked && <Lock size={12} aria-hidden="true" />}
      {locked
        ? 'Frozen at the first delivery. Create a new Post to change it.'
        : `${copyProvenance(copy)} · Saved to ${post.address} and written to caption.txt${post.definition.credits ? ' with its credits' : ''}.`}
    </p>
  )
}

function CaptionSection({ post, review, busy, onCopyChange, onLanguage, onRegen, onCopyCaption }: Pick<PostDeliveryBodyProps, 'post' | 'review' | 'busy' | 'onCopyChange' | 'onLanguage' | 'onRegen' | 'onCopyCaption'>) {
  const locked = deliveryCaptionLocked(post)
  const copy = review.copy
  const drafting = copy.drafting?.language === copy.language
  const disabled = busy || locked
  const status = copyLimitStatus(copy)
  const version = currentCopyVersion(copy)
  const auto = version && version.origin !== 'saved' && version.origin !== 'edited'
  const caption = locked ? post.definition.caption : copyCaption(copy)
  return (
    <section className="post-delivery-section post-delivery-caption" aria-label="Post copy">
      <SectionHeading
        label={<>02 · <label htmlFor="post-delivery-caption">Caption</label></>}
        meta={<CaptionMeta post={post} copy={copy} locked={locked} />}
      />
      {!locked && <CopyToolbar review={review} disabled={disabled || Boolean(copy.drafting)} onCopyChange={onCopyChange} onLanguage={onLanguage} />}
      <div className={`post-delivery-caption-card${locked ? ' post-delivery-caption-locked' : ''}`}>
        <div className="post-delivery-caption-head">
          {auto && <span className="post-delivery-badge"><Sparkles size={12} aria-hidden="true" />Auto · from video analysis</span>}
          <VersionStepper copy={copy} disabled={disabled || Boolean(copy.drafting)} onCopyChange={onCopyChange} />
        </div>
        {drafting
          ? <div className="post-delivery-drafting" role="status">Astra is writing the {POST_COPY_LANGUAGE_NAMES[copy.language]} caption for {PLATFORM_NAMES[copy.platform]}…</div>
          : (
            <textarea
              id="post-delivery-caption"
              lang={copy.language}
              value={locked ? post.definition.caption : version?.body ?? ''}
              disabled={busy}
              readOnly={locked}
              placeholder="Write the caption that ships with this clip…"
              onChange={event => onCopyChange(editCopyVersion(copy, { body: event.target.value }))}
            />
          )}
        {copy.error && <small className="confirm-field-error">{copy.error}</small>}
        <div className="confirm-actions-row post-delivery-caption-foot">
          <LengthMeter length={status.length} limit={status.limit} over={status.over || status.length > POST_CAPTION_LIMIT} />
          <CopyCaptionButton caption={caption} disabled={busy || drafting} onCopyCaption={onCopyCaption} />
        </div>
      </div>
      <CaptionProvenance post={post} copy={copy} locked={locked} />
      {!locked && <TagEditor copy={copy} disabled={disabled || drafting} onCopyChange={onCopyChange} />}
      {!locked && <RegenPanel copy={copy} disabled={busy || Boolean(copy.drafting)} onCopyChange={onCopyChange} onRegen={onRegen} />}
    </section>
  )
}

function DownloadLinks({ download }: { download: PostDownload }) {
  return (
    <div className="post-delivery-downloads">
      <a href={download.clip_url} download={download.filename}><Download size={14} aria-hidden="true" />{download.filename}</a>
      <a href={download.caption_url} download><Download size={14} aria-hidden="true" />caption.txt</a>
    </div>
  )
}

function icloudFolderLabel(folder: string): string {
  const trimmed = folder.trim().replace(/\/+$/u, '')
  return trimmed || '…'
}

function IcloudDestination({ review, busy, onFolderChange }: Pick<PostDeliveryBodyProps, 'review' | 'busy' | 'onFolderChange'>) {
  const folder = review.icloudFolder
  const folderError = icloudFolderError(folder)
  const share = icloudShareHint(review.icloud)
  const unshared = review.icloud?.shared === false
  return (
    <>
      {share && <p className={unshared ? 'post-delivery-warning' : 'post-delivery-done'}>{unshared ? <TriangleAlert size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}{share}</p>}
      <div className="post-delivery-folder">
        <label htmlFor="post-delivery-folder">Folder</label>
        <input
          id="post-delivery-folder"
          type="text"
          value={folder}
          disabled={busy}
          spellCheck={false}
          aria-invalid={folderError ? true : undefined}
          onChange={event => onFolderChange(event.target.value)}
        />
        <small className="post-delivery-note">Appears on iPhone in Files › Shared › Videobook › {icloudFolderLabel(folder)}</small>
      </div>
    </>
  )
}

function DestinationSwitch({ icloud, busy, onDestination, onPostToX }: { icloud: boolean; busy: boolean; onDestination: (destination: DeliveryDestination) => void; onPostToX: () => void }) {
  return (
    <div className="post-delivery-destinations" role="group" aria-label="Destination">
      <button type="button" aria-pressed={icloud} disabled={busy} onClick={() => onDestination('icloud')}><Cloud size={16} aria-hidden="true" />iCloud · iPhone</button>
      <button type="button" aria-pressed={!icloud} disabled={busy} onClick={() => onDestination('download')}><Download size={16} aria-hidden="true" />Download</button>
      <button type="button" className="post-delivery-destination-x" aria-pressed={false} disabled={busy} onClick={onPostToX}>Post to X<ChevronRight size={16} aria-hidden="true" /></button>
    </div>
  )
}

function LinkPanel({ post, review, busy, onLink }: Pick<PostDeliveryBodyProps, 'post' | 'review' | 'busy' | 'onLink'>) {
  return (
    <section className="post-delivery-link-panel" aria-label="Published link">
      <SectionHeading label="04 · Link" meta="Next" />
      <PostLinkField post={post} disabled={busy || Boolean(review.copy.drafting)} className="post-delivery-link" onLink={onLink} />
    </section>
  )
}

function LinkDisclosure({ post, review, busy, onLink }: Pick<PostDeliveryBodyProps, 'post' | 'review' | 'busy' | 'onLink'>) {
  return (
    <details className="post-delivery-link-details">
      <summary><span>04 · {postLinkPrompt(post)}</span><ChevronRight size={16} aria-hidden="true" /></summary>
      <PostLinkField post={post} disabled={busy || Boolean(review.copy.drafting)} className="post-delivery-link" onLink={onLink} />
    </details>
  )
}

function DeliverSection(props: PostDeliveryBodyProps) {
  const icloud = props.review.destination === 'icloud'
  const status = icloud ? deliveryStatusView(props.review, props.busy, Boolean(props.post.runtime.icloud?.completedAt)) : null
  const unavailable = icloud && props.review.icloud && !props.review.icloud.available ? (props.review.icloud.reason ?? "iCloud Drive isn't available on this Mac.") : null
  const awaitingLink = postAwaitingLink(props.post)
  const linkPending = !props.post.runtime.url && !awaitingLink
  return (
    <section className="post-delivery-section post-delivery-deliver" aria-label="Delivery">
      <SectionHeading label="03 · Deliver" meta={icloud ? 'iCloud · shared folder' : 'This computer · Downloads'} />
      <DestinationSwitch icloud={icloud} busy={props.busy} onDestination={props.onDestination} onPostToX={props.onPostToX} />
      {unavailable && <p className="post-delivery-warning"><TriangleAlert size={14} aria-hidden="true" />{unavailable}</p>}
      {icloud
        ? <IcloudDestination review={props.review} busy={props.busy} onFolderChange={props.onFolderChange} />
        : <p className="post-delivery-note">Downloads the clip and caption.txt to this computer for a manual upload.</p>}
      {status && <DeliveryStatus view={status} />}
      {!icloud && props.review.receipt && <p className="post-delivery-done">{props.review.receipt}</p>}
      {!icloud && props.review.download && <DownloadLinks download={props.review.download} />}
      {linkPending && <LinkDisclosure post={props.post} review={props.review} busy={props.busy} onLink={props.onLink} />}
      {awaitingLink && <LinkPanel post={props.post} review={props.review} busy={props.busy} onLink={props.onLink} />}
    </section>
  )
}

export function PostDeliveryBody(props: PostDeliveryBodyProps) {
  return (
    <div className="post-delivery-body">
      <div className="post-delivery-layout">
        <ClipSection
          post={props.post}
          asset={props.asset}
          busy={props.busy}
          downloadingClip={props.downloadingClip}
          downloadBlocked={props.downloadBlocked}
          onDownloadClip={props.onDownloadClip}
          onOpenPost={props.onOpenPost}
        />
        <CaptionSection
          post={props.post}
          review={props.review}
          busy={props.busy}
          onCopyChange={props.onCopyChange}
          onLanguage={props.onLanguage}
          onRegen={props.onRegen}
          onCopyCaption={props.onCopyCaption}
        />
        <DeliverSection {...props} />
      </div>
    </div>
  )
}
