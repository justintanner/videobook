import { useState } from 'react'
import { asChatModelCatalog, type ChatModelCatalog } from './chat-models'
import type { PostToolCall } from './use-post-actions'

export function useAnalysisModel(call: PostToolCall | undefined, onChange: (catalog: ChatModelCatalog) => void) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(model: string) {
    if (!call || saving) return
    setSaving(true)
    setError(null)
    try {
      const catalog = asChatModelCatalog(await call('set_analysis_model', { model }))
      if (catalog.analysis?.selected !== model) throw new Error('Could not confirm the analysis model. Refresh Settings to check it.')
      onChange(catalog)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return { save, saving, error }
}
