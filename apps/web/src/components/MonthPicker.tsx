import { useRef, type ComponentProps, type ComponentType } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addMonths, currentMonth } from '../lib/month'
import { formatMonth } from '../lib/format'
import './MonthPicker.css'

/** "julho de 2026" -> "Julho de 2026" (capitalize only the month name). */
function capitalizeMonth(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export type MonthPickerButtonProps = ComponentProps<'button'> & {
  /** An arrow of the stepper, or "Mês atual". */
  part: 'step' | 'today'
}

function PickerButton({ part, ...props }: MonthPickerButtonProps) {
  return (
    <button
      type="button"
      className={part === 'step' ? 'btn btn-ghost btn-icon' : 'btn btn-ghost month-picker-today'}
      {...props}
    />
  )
}

interface MonthPickerProps {
  month: string
  onChange: (month: string) => void
  /** Added to the group's own class. */
  className?: string
  /** Draws the three buttons in a page that uses other parts. */
  button?: ComponentType<MonthPickerButtonProps>
}

export default function MonthPicker({
  month,
  onChange,
  className,
  button: Button = PickerButton,
}: MonthPickerProps) {
  const isCurrent = month === currentMonth()
  const label = useRef<HTMLSpanElement>(null)
  return (
    <div
      className={className ? `month-picker ${className}` : 'month-picker'}
      role="group"
      aria-label="Selecionar mês"
      data-reads-only
    >
      <Button part="step" onClick={() => onChange(addMonths(month, -1))} aria-label="Mês anterior">
        <ChevronLeft size={18} aria-hidden="true" />
      </Button>
      <span ref={label} className="month-picker-label" tabIndex={-1}>
        {capitalizeMonth(formatMonth(month))}
      </span>
      <Button part="step" onClick={() => onChange(addMonths(month, 1))} aria-label="Próximo mês">
        <ChevronRight size={18} aria-hidden="true" />
      </Button>
      {!isCurrent && (
        <Button
          part="today"
          onClick={() => {
            onChange(currentMonth())
            // This button leaves with the press. The focus goes to the month's name,
            // never to an arrow, where a held Enter would go on changing the month.
            label.current?.focus()
          }}
        >
          Mês atual
        </Button>
      )}
    </div>
  )
}
