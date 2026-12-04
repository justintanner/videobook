import type { EditPreview } from 'videobook-engine'

export function editPreviewError(preview: EditPreview): string | null {
  if (preview.valid) return null
  const conflicts = preview.conflicts.map((conflict) => conflict.message)
  return conflicts.join(' · ') || 'The canonical edit preview is invalid'
}
