export type GraphicsPanel = 'text' | 'layer' | 'look' | 'frame'

const PANEL_LABELS: Record<GraphicsPanel, string> = { text: 'Text', layer: 'Layer', look: 'Templates', frame: 'Frame' }
const EDITOR_PANELS: readonly GraphicsPanel[] = ['text', 'layer', 'look', 'frame']
const WATERMARK_PANELS: readonly GraphicsPanel[] = ['text', 'layer', 'look']

export function GraphicsPanelSwitch({ watermark, value, onChange }: {
  watermark: boolean
  value: GraphicsPanel
  onChange: (panel: GraphicsPanel) => void
}) {
  return (
    <div className="confirm-segmented graphics-panel-switch" role="group" aria-label="Editor panel">
      {(watermark ? WATERMARK_PANELS : EDITOR_PANELS).map((panel) => (
        <button key={panel} type="button" data-panel={panel} aria-pressed={panel === value} onClick={() => onChange(panel)}>
          {PANEL_LABELS[panel]}
        </button>
      ))}
    </div>
  )
}
