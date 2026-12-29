import { cn } from 'cn'
import { Toggle } from './ui/toggle'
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

const TONES = {
  positive: 'bg-success',
  negative: 'bg-destructive',
  neutral: 'bg-muted-foreground',
}

/**
 * A segmented control: a group of the kit's toggle buttons, one of them always
 * pressed. Each is its own Tab stop, chosen with Enter or Space. Its class names
 * are its own: a page sheet has `.segmented` rules for another control.
 */
export default function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: SegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      data-kit=""
      className={cn('kit-segmented flex flex-wrap items-center gap-2', className)}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          variant="outline"
          // The chosen one takes the primary fill and its ink, under the pointer too.
          className="kit-segmented-option flex-1 gap-1.5 aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:not-disabled:hover:bg-primary aria-pressed:not-disabled:hover:text-primary-foreground"
          pressed={option.value === value}
          // A press chooses its option, the chosen one too: none is ever unset.
          onPressedChange={() => onChange(option.value)}
        >
          {option.tone && (
            // On the chosen fill a tone is faint: a ring of the ink sets the dot apart.
            <span
              className={cn('kit-segmented-dot size-1.5 flex-none rounded-full group-aria-pressed/toggle:ring-2 group-aria-pressed/toggle:ring-primary-foreground', TONES[option.tone])}
              aria-hidden="true"
            />
          )}
          {option.label}
        </Toggle>
      ))}
    </div>
  )
}
