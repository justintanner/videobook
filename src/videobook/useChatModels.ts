import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  asChatModelCatalog,
  emptyChatModelCatalog,
  resolveChatModelSelection,
  type ChatModelCatalog,
} from './chat-models'

const CHAT_MODEL_STORAGE_KEY = 'videobook.chat-model'

function readSavedChatModel(): string {
  try {
    return window.localStorage.getItem(CHAT_MODEL_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeSavedChatModel(value: string): void {
  if (!value) return
  try {
    window.localStorage.setItem(CHAT_MODEL_STORAGE_KEY, value)
  } catch {
    return
  }
}

type UseChatModelsOptions = {
  initialCatalog: ChatModelCatalog | undefined
  ready: boolean
  call: (tool: string, args: Record<string, unknown>, options?: { background?: boolean }) => Promise<unknown>
}

export function useChatModels({ initialCatalog, ready, call }: UseChatModelsOptions) {
  const startingCatalog = initialCatalog ?? emptyChatModelCatalog
  const [catalog, setCatalog] = useState<ChatModelCatalog>(() => startingCatalog)
  const [selected, setSelected] = useState<string>(() => resolveChatModelSelection(startingCatalog, readSavedChatModel()))
  const catalogRef = useRef(catalog)
  const hydratedRef = useRef(startingCatalog.models.length > 0)
  const wasReadyRef = useRef(false)

  useEffect(() => {
    catalogRef.current = catalog
  }, [catalog])

  const applyCatalog = useCallback((nextCatalog: ChatModelCatalog) => {
    catalogRef.current = nextCatalog
    if (nextCatalog.models.length > 0) hydratedRef.current = true
    setCatalog(nextCatalog)
    const persisted = readSavedChatModel()
    setSelected((current) => {
      const next = resolveChatModelSelection(nextCatalog, persisted || current)
      if (nextCatalog.models.length > 0 && next) writeSavedChatModel(next)
      return next
    })
  }, [])

  const refresh = useCallback(async (background = false) => {
    const nextCatalog = asChatModelCatalog(await call('list_chat_models', {}, background ? { background: true } : undefined))
    applyCatalog(nextCatalog)
    return nextCatalog
  }, [applyCatalog, call])

  const select = useCallback((model: string) => {
    const next = resolveChatModelSelection(catalogRef.current, model)
    setSelected(next)
    writeSavedChatModel(next)
  }, [])

  const syncLive = useEffectEvent(() => {
    void refresh(true).catch(() => undefined)
  })

  useEffect(() => {
    if (!ready) {
      wasReadyRef.current = false
      return
    }
    const reconnected = !wasReadyRef.current && hydratedRef.current
    wasReadyRef.current = true
    if (!hydratedRef.current || reconnected) syncLive()
    const handleFocus = () => syncLive()
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== CHAT_MODEL_STORAGE_KEY) return
      setSelected(resolveChatModelSelection(catalogRef.current, event.newValue ?? ''))
    }
    window.addEventListener('focus', handleFocus)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('storage', handleStorage)
    }
  }, [ready])

  return {
    catalog,
    selected,
    refresh,
    select,
    replace: applyCatalog,
  }
}
