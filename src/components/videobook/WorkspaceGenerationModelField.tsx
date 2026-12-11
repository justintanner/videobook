import { Fragment } from 'react'
import type { ActionChoice } from '@/videobook/workspace-actions'
import {
  generationModelChoices,
  generationModelIdForChange,
  generationProviderChoices,
} from '@/videobook/generation-frontier'

type WorkspaceGenerationModelFieldProps = {
  media: string
  values: Record<string, unknown>
  value: string
  choices: readonly ActionChoice[]
  required?: boolean
  disabled?: boolean
  hint?: string
  onChange: (value: string | undefined) => void
  onRememberProvider?: (familyId: string, provider: string) => void
}

function optionGroups(options: readonly ActionChoice[]): string[] {
  return [...new Set(options.map(option => option.group ?? ''))]
}

function ChoiceOptions({ options }: { options: readonly ActionChoice[] }) {
  return optionGroups(options).map(group => {
    const entries = options.filter(option => (option.group ?? '') === group).map(option => (
      <option key={option.value} value={option.value} disabled={option.available === false}>{option.label}</option>
    ))
    return group
      ? <optgroup key={group} label={group}>{entries}</optgroup>
      : <Fragment key="ungrouped">{entries}</Fragment>
  })
}

function emptyModelLabel(provider: string, models: readonly ActionChoice[], required: boolean): string {
  if (provider) return models.length ? 'Choose model' : 'No model available'
  return required ? 'Choose provider first' : 'Use default'
}

export function WorkspaceGenerationModelField({
  media,
  values,
  value,
  choices,
  required = false,
  disabled = false,
  hint,
  onChange,
  onRememberProvider,
}: WorkspaceGenerationModelFieldProps) {
  const draft = value ? { ...values, model: value } : values
  const provider = choices.find(choice => choice.value === value)?.provider ?? ''
  const providers = generationProviderChoices(choices, media, draft)
  const models = generationModelChoices(choices, media, draft, provider)
  const listed = models.some(option => option.value === value)
  const changeProvider = (next: string) => {
    const modelId = generationModelIdForChange(choices, media, draft, { provider: next })
    const familyId = choices.find(choice => choice.value === modelId)?.family?.id
    if (familyId) onRememberProvider?.(familyId, next)
    onChange(modelId)
  }

  return (
    <div className="workspace-action-field workspace-action-wide workspace-generation-models">
      {hint && <p className="workspace-action-hint">{hint}</p>}
      <label>
        <span>Provider{required && <span aria-hidden="true"> *</span>}</span>
        <select
          aria-label="Generation provider"
          required={required}
          disabled={disabled || providers.length === 0}
          value={provider}
          onChange={(event) => changeProvider(event.target.value)}
        >
          {(!provider || !required) && <option value="">{required ? 'Choose provider' : 'Use default'}</option>}
          {providers.map(option => (
            <option key={option.value} value={option.value} disabled={option.available === false && option.value !== provider}>{option.label}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Model{required && <span aria-hidden="true"> *</span>}</span>
        <select
          aria-label="Generation model"
          required={required}
          disabled={disabled || !provider || models.length === 0}
          value={listed ? value : ''}
          onChange={(event) => onChange(generationModelIdForChange(choices, media, draft, { modelId: event.target.value }))}
        >
          {!listed && <option value="">{emptyModelLabel(provider, models, required)}</option>}
          <ChoiceOptions options={models} />
        </select>
      </label>
    </div>
  )
}
