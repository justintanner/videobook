import {
  generationEstimateView,
  type GenerationEstimateView,
  type GenerationPreviewState,
} from '@/videobook/provider-payload-preview'

type GenerationEstimatePlacement = 'payload' | 'footer'

type GenerationEstimateProps = GenerationPreviewState & {
  preview: unknown
  placement: GenerationEstimatePlacement
}

function footerQualifier(view: GenerationEstimateView): string {
  if (view.qualifier) return view.qualifier
  return view.historical ? 'avg' : 'est.'
}

function footerUnit(view: GenerationEstimateView): string | null {
  return view.historical ? 'per call' : view.currency
}

export function GenerationEstimate({ preview, loading, stale, error, placement }: GenerationEstimateProps) {
  const view = generationEstimateView(preview, { loading, stale, error })
  const footer = placement === 'footer'
  const qualifier = footer ? footerQualifier(view) : view.qualifier
  const unit = footer ? footerUnit(view) : view.currency
  return (
    <span className="generation-review-estimate" data-placement={placement} aria-label="Estimate" title={view.note}>
      {qualifier && <small>{qualifier}</small>}
      <strong>{view.amount}</strong>
      {unit && <small className="generation-review-estimate-unit">{unit}</small>}
      {!footer && view.caption && <em>{view.caption}</em>}
    </span>
  )
}
