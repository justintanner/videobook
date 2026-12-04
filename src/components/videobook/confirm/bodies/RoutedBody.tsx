import type { ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import type { RoutedActionSetting } from '@/videobook/chat-action-review'
import {
  routedReviewSections,
  type RoutedSourceMedia,
} from '@/videobook/routed-review-layout'
import { PromptEcho, RoutedAsk, RoutedSettingGrid, RoutedSpend } from './RoutedSettings'
import { SourceStage } from './SourceStage'
import './RoutedBody.css'

const CHAT_HINT = 'Nothing here is a field. To change a setting, say so in chat.'

function askMedia(preview: ReactNode, source: RoutedSourceMedia | null): ReactNode {
  if (preview) return <div className="confirm-routed-preview">{preview}</div>
  if (source) return <SourceStage className="confirm-routed-source" source={source} />
  return null
}

export function RoutedBody({
  chatHint = CHAT_HINT,
  preview = null,
  previewLayout = 'beside',
  prompt,
  promptLabel = 'You asked',
  settings,
  source = null,
}: {
  chatHint?: string | null
  preview?: ReactNode
  previewLayout?: 'beside' | 'full'
  prompt: string
  promptLabel?: string
  settings: readonly RoutedActionSetting[]
  source?: RoutedSourceMedia | null
}) {
  if (preview && previewLayout === 'full') {
    return (
      <div className="confirm-routed confirm-routed-full-preview">
        <PromptEcho prompt={prompt} />
        <div className="confirm-routed-preview">{preview}</div>
      </div>
    )
  }
  const sections = routedReviewSections(settings)
  const media = askMedia(preview, source)
  const ask = prompt.trim().length > 0 || media !== null
  const columns = [ask ? 'ask' : '', 'run', sections.spend ? 'spend' : ''].join(' ').trim()
  return (
    <div className="confirm-routed" data-columns={columns}>
      {ask && <RoutedAsk label={promptLabel} media={media} prompt={prompt} />}
      <section className="confirm-routed-run" aria-label="What will run">
        <span className="confirm-section-label">What will run</span>
        <RoutedSettingGrid settings={sections.settings} />
        {chatHint && (
          <p className="confirm-routed-hint">
            <MessageSquare size={16} aria-hidden="true" />
            <span>{chatHint}</span>
          </p>
        )}
      </section>
      {sections.spend && <RoutedSpend pricing={sections.pricing} spend={sections.spend} />}
    </div>
  )
}
