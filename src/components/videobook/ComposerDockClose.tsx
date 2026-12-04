import { useContext } from 'react'
import { ComposerDockContext } from './composer-dock-context'
import { DockClose } from './dock/DockHeader'

export function ComposerDockClose({ onClose }: { onClose?: () => void }) {
  const dock = useContext(ComposerDockContext)
  if (!dock) return null
  const close = () => {
    onClose?.()
    dock.hide()
  }
  return <DockClose label={dock.hideLabel} hidesDock onClick={close} />
}
