import type { CSSProperties } from 'react'
import './Segmented.css'

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  /** A small dot before the label, in the tone of the choice (an expense, an income). */
  tone?: 'positive' | 'negative' | 'neutral'
}

interface SegmentedProps<T extends string> {
  /** The accessible name of the group ("Tipo da transação"). */
  label: string
  options: ReadonlyArray<SegmentedOption<T>>
  value: T
  onChange: (value: T) => void
  className?: string
}

/**
 * A segmented control: equal choices on a quiet track, the chosen one raised.
 * Under the track, a calibrated rule runs across and a solid-core brass datum
 * sits under the chosen option and slides to the next one. It is a group of
 * buttons, each with `aria-pressed`, so every choice is a 44px target reached
 * with Tab and chosen with Enter or Space.
 */
export default function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className = '',
}: SegmentedProps<T>) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  )
  const style = { '--segmented-count': options.length, '--segmented-index': index } as CSSProperties
  return (
    <div role="group" aria-label={label} className={`segmented ${className}`.trim()} data-datum="" style={style}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="segmented-option"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.tone && <span className="segmented-dot" data-tone={option.tone} aria-hidden="true" />}
          {option.label}
        </button>
      ))}
      <span className="segmented-rule" aria-hidden="true" />
      <span className="segmented-datum" aria-hidden="true">
        <span className="segmented-datum-core" />
      </span>
    </div>
  )
}
