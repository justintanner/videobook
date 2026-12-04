import { Check } from 'lucide-react'
import type { NotebookTakeSummary } from '@/videobook/notebook-take-summary'
import type { CellStateFlag } from '@/videobook/cell-state-flag'
import { CellFlag } from '@/components/videobook/CellHeader'

const shownChangeCount = 2

interface CellMediaInfoProps {
  relation: string | null
  value: string | null
  meta: string | null
  model: string | null
  take: NotebookTakeSummary | null
  usedBy: string | null
  flag: CellStateFlag | null
}

function CellUsed({ usedBy }: { usedBy: string }) {
  return (
    <span className="cell-info-used">
      <Check size={11} strokeWidth={3} aria-hidden="true" />
      used → {usedBy}
    </span>
  )
}

function InfoEnd({ meta, usedBy, flag }: { meta: string | null; usedBy: string | null; flag: CellStateFlag | null }) {
  if (flag) return <span className="cell-info-end"><CellFlag flag={flag} /></span>
  if (usedBy) return <span className="cell-info-end"><CellUsed usedBy={usedBy} /></span>
  return meta ? <span className="cell-info-end"><span className="cell-info-meta">{meta}</span></span> : null
}

function TakeInfo({ take, meta, usedBy, flag }: {
  take: NotebookTakeSummary
  meta: string | null
  usedBy: string | null
  flag: CellStateFlag | null
}) {
  return (
    <div className="cell-info cell-info-take">
      {take.model && <span className="cell-info-meta">{take.model}</span>}
      {take.changes.slice(0, shownChangeCount).map((change) => (
        <span key={`${change.label}:${change.value}`} className="cell-info-change">
          <span className="cell-info-label">{change.label}</span>
          <span className="cell-info-delta" data-tone={change.tone} title={change.value}>{change.value}</span>
        </span>
      ))}
      <InfoEnd meta={meta} usedBy={usedBy} flag={flag} />
    </div>
  )
}

export function CellMediaInfo({ relation, value, meta, model, take, usedBy, flag }: CellMediaInfoProps) {
  if (take) return <TakeInfo take={take} meta={meta} usedBy={usedBy} flag={flag} />
  return (
    <div className="cell-info">
      {relation && <span className="cell-info-label">{relation}</span>}
      {value && <span className="cell-info-value">{value}</span>}
      {model && <span className="cell-info-meta cell-info-model">{model}</span>}
      {meta && <span className="cell-info-meta">{meta}</span>}
      <InfoEnd meta={null} usedBy={usedBy} flag={flag} />
    </div>
  )
}
