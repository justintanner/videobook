import {
  AudioLines,
  Download,
  GitMerge,
  Languages,
  Scissors,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import {
  normalizeNotebookReference,
  scanNotebookMentions,
} from 'videobook-engine/notebook-mentions'
import type { RoutedActionSetting } from './chat-action-review'
import type { ConfirmSheetTone } from './confirm-sheet-chrome'

export interface RoutedToolBadge {
  icon: LucideIcon
  tone: ConfirmSheetTone
}

const TOOL_BADGES: Readonly<Record<string, RoutedToolBadge>> = {
  chain: { icon: Workflow, tone: 'neutral' },
  download_video: { icon: Download, tone: 'video' },
  dub_video: { icon: Languages, tone: 'audio' },
  extract_audio: { icon: AudioLines, tone: 'audio' },
  replace_video_audio: { icon: AudioLines, tone: 'audio' },
  splice_video: { icon: GitMerge, tone: 'video' },
  trim_video: { icon: Scissors, tone: 'video' },
}

export function routedToolBadge(tool: string): RoutedToolBadge | null {
  return TOOL_BADGES[tool] ?? null
}

const SPEND_LABEL = 'Estimated cost'
const PRICING_LABEL = 'Pricing'
const ASIDE_SEPARATOR = ' · '
const QUALIFIED_AMOUNT = /^(.*\S)\s+(\$\d[\d,]*(?:\.\d+)?)$/u

export interface RoutedReviewSections {
  settings: RoutedActionSetting[]
  spend: RoutedActionSetting | null
  pricing: RoutedActionSetting | null
}

export interface RoutedSettingValueParts {
  main: string
  aside: string | null
}

export interface SpendParts {
  qualifier: string | null
  amount: string
}

export interface PromptSegment {
  text: string
  mention: boolean
}

export interface RoutedSourceMedia {
  address: string
  type: string
  mediaUrl: string | null
  thumbnailUrl: string | null
  duration: number | null
}

interface RoutedSourceCandidate {
  artifactId: string
  cellAddress: string
  type: string
  mediaUrl: string | null
  thumbnailUrl: string | null
  duration: number | null
}

export function routedSpendSetting(
  settings: readonly RoutedActionSetting[],
): RoutedActionSetting | null {
  return settings.find((setting) => setting.label === SPEND_LABEL) ?? null
}

export function routedReviewSections(
  settings: readonly RoutedActionSetting[],
): RoutedReviewSections {
  const spend = routedSpendSetting(settings)
  const pricing = spend
    ? settings.find((setting) => setting.label === PRICING_LABEL) ?? null
    : null
  return {
    settings: settings.filter((setting) => setting !== spend && setting !== pricing),
    spend,
    pricing,
  }
}

export function routedSettingValueParts(value: string): RoutedSettingValueParts {
  const index = value.indexOf(ASIDE_SEPARATOR)
  if (index <= 0) return { main: value, aside: null }
  return { main: value.slice(0, index), aside: value.slice(index) }
}

export function spendParts(value: string): SpendParts {
  const match = QUALIFIED_AMOUNT.exec(value)
  if (!match) return { qualifier: null, amount: value }
  return { qualifier: match[1], amount: match[2] }
}

export function promptSegments(prompt: string): PromptSegment[] {
  const segments: PromptSegment[] = []
  let cursor = 0
  for (const mention of scanNotebookMentions(prompt)) {
    if (mention.index > cursor) segments.push({ text: prompt.slice(cursor, mention.index), mention: false })
    segments.push({ text: prompt.slice(mention.index, mention.end), mention: true })
    cursor = mention.end
  }
  if (cursor < prompt.length) segments.push({ text: prompt.slice(cursor), mention: false })
  return segments
}

function matchingCandidate(
  reference: string,
  candidates: readonly RoutedSourceCandidate[],
): RoutedSourceCandidate | null {
  const byArtifact = candidates.find((candidate) => candidate.artifactId === reference)
  if (byArtifact) return byArtifact
  const address = normalizeNotebookReference(reference)
  return candidates.find((candidate) => candidate.cellAddress.toLowerCase() === address) ?? null
}

export function routedSourceMedia(
  reference: unknown,
  candidates: readonly RoutedSourceCandidate[],
): RoutedSourceMedia | null {
  if (typeof reference !== 'string' || !reference.trim()) return null
  const match = matchingCandidate(reference.trim(), candidates)
  if (!match) return null
  return {
    address: `@${match.cellAddress}`,
    type: match.type,
    mediaUrl: match.mediaUrl,
    thumbnailUrl: match.thumbnailUrl,
    duration: match.duration,
  }
}
