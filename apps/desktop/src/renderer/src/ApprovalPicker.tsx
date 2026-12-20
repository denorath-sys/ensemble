import type { ApprovalLevel } from '@ensemble/core/types'

const LEVELS: { value: ApprovalLevel; label: string; hint: string }[] = [
  { value: 'auto', label: 'Fully automatic', hint: 'The team works to the end without asking.' },
  { value: 'big_decisions', label: 'Big decisions', hint: 'You are asked when a choice shapes the project.' },
  { value: 'every_step', label: 'Every step', hint: 'You start each part, and are asked about every visible choice.' }
]

interface Props {
  value: ApprovalLevel
  onChange: (value: ApprovalLevel) => void
}

export function ApprovalPicker({ value, onChange }: Props) {
  return (
    <fieldset className="approval">
      <legend>When should the team ask you?</legend>
      <div className="options">
        {LEVELS.map((l) => (
          <label key={l.value} className="option">
            <input type="radio" name="approval" checked={value === l.value} onChange={() => onChange(l.value)} />
            <span className="option-label">{l.label}</span>
            <span className="hint">{l.hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
