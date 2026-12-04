import { useEffect, useRef, useState } from 'react'
import { Check, Download, Smartphone, Send } from 'lucide-react'
import { POST_PLATFORMS } from '../../../server/src/posts/post-contract'
import type { PostPlatform, PostView } from '../../../server/src/posts/post-contract'
import { PLATFORM_NAMES } from '../../../server/src/posts/post-copy-format'
import { postPreviewAspect, postProgressCurrent, postProgressSteps } from '@/videobook/post-progress'
import type { AssetRecord } from '@/videobook/workspace-responses'

function centerCurrentStep(list: HTMLOListElement | null) {
  const step = list?.querySelector<HTMLElement>('[aria-current="step"]')
  if (!list || !step) return
  list.scrollLeft = step.offsetLeft - (list.clientWidth - step.offsetWidth) / 2
}

export function PostProgress({ post }: { post: PostView }) {
  const steps = postProgressSteps(post)
  const current = postProgressCurrent(steps)
  const listRef = useRef<HTMLOListElement>(null)
  useEffect(() => centerCurrentStep(listRef.current), [current])
  return <ol ref={listRef} className="post-progress" aria-label="Post progress">
    {steps.map(step => <li key={step.key} className={step.done ? 'is-done' : step.key === current ? 'is-current' : undefined} aria-current={step.key === current ? 'step' : undefined}>
      {step.done && <Check className="post-progress-mark" size={12} strokeWidth={3} aria-hidden="true" />}
      <span>{step.label}</span>
    </li>)}
  </ol>
}

function PreviewMedia({ asset }: { asset?: AssetRecord }) {
  if (!asset?.mediaUrl) return <div className="post-preview-empty">No clip yet</div>
  if (asset.type === 'image') return <img src={asset.mediaUrl} alt="Frozen publication media" />
  return <video src={asset.mediaUrl} controls preload="metadata" poster={asset.thumbnailUrl ?? undefined} />
}

export function PostPreview({ post, asset, caption, credits, account, eyebrow }: {
  post: PostView
  asset?: AssetRecord
  caption: string
  credits: string
  account: string
  eyebrow: string
}) {
  const [overlay, setOverlay] = useState(true)
  const platform = PLATFORM_NAMES[post.definition.platform]
  return <section className="post-preview" aria-label="Post preview">
    <div className="post-preview-head">
      <span className="post-label">{eyebrow}</span>
      <div className="dock-segmented dock-segmented-compact post-preview-toggle" role="group" aria-label="Preview overlay">
        <button type="button" aria-pressed={overlay} onClick={() => setOverlay(true)}>{platform}</button>
        <button type="button" aria-pressed={!overlay} onClick={() => setOverlay(false)}>Clean</button>
      </div>
    </div>
    <div className="post-preview-frame" style={{ aspectRatio: postPreviewAspect(asset?.width, asset?.height) }}>
      <PreviewMedia asset={asset} />
      {overlay && <div className="post-preview-overlay" aria-hidden="true">
        <strong>{account.trim() || '@account'}</strong>
        <p>{caption.trim() || 'No caption yet'}</p>
        {credits.trim() && <small>{credits}</small>}
      </div>}
    </div>
  </section>
}

export function PlatformPicker({ value, disabled, onChange }: { value: PostPlatform; disabled: boolean; onChange: (platform: PostPlatform) => void }) {
  return <fieldset className="post-field post-platforms" disabled={disabled}>
    <legend className="post-label">Platform</legend>
    <div className="dock-segmented post-platform-options">
      {POST_PLATFORMS.map(name => <label key={name} className={name === value ? 'is-selected' : undefined}>
        <input type="radio" name="post-platform" value={name} checked={name === value} onChange={() => onChange(name)} />
        <span>{name === 'youtube' ? 'YouTube' : PLATFORM_NAMES[name]}</span>
      </label>)}
    </div>
  </fieldset>
}

export function DeliveryIcon({ to }: { to: 'icloud' | 'download' | 'x' }) {
  if (to === 'icloud') return <Smartphone aria-hidden="true" />
  if (to === 'download') return <Download aria-hidden="true" />
  return <Send aria-hidden="true" />
}
