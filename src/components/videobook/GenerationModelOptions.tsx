import { Fragment } from 'react'
import type { ActionChoice } from '@/videobook/workspace-actions'

function optionGroups(options: readonly ActionChoice[]): string[] {
  return [...new Set(options.map(option => option.group ?? ''))]
}

export function GenerationModelOptions({ options }: { options: readonly ActionChoice[] }) {
  return optionGroups(options).map(group => {
    const entries = options.filter(option => (option.group ?? '') === group).map(option => (
      <option key={option.value} value={option.value} disabled={option.available === false}>{option.label}</option>
    ))
    return group
      ? <optgroup key={group} label={group}>{entries}</optgroup>
      : <Fragment key="ungrouped">{entries}</Fragment>
  })
}
