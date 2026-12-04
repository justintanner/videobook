import {
  AudioWaveform,
  BookOpen,
  Combine,
  Film,
  Image as ImageIcon,
  Merge,
  Scan,
  ScanSearch,
  Scissors,
  Send,
  Target,
  UserRound,
  Video,
  type LucideIcon,
} from 'lucide-react'
import type { NotebookCellType } from 'videobook-engine'

const ICON_BY_CELL_TYPE: Readonly<Partial<Record<NotebookCellType, LucideIcon>>> = {
  analysis: Scan,
  analyze: ScanSearch,
  audio: AudioWaveform,
  character: UserRound,
  concat: Combine,
  extract_audio: AudioWaveform,
  generate_audio: AudioWaveform,
  generate_image: ImageIcon,
  generate_video: Video,
  goal: Target,
  image: ImageIcon,
  post: Send,
  prompt: BookOpen,
  splice: Merge,
  split_video: Scissors,
  video: Video,
}

export function dockCellIcon(type: NotebookCellType): LucideIcon {
  return ICON_BY_CELL_TYPE[type] ?? Film
}
