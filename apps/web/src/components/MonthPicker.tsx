import { useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addMonths, currentMonth } from '../lib/month'
import { formatMonth } from '../lib/format'
import { Button } from './ui/button'
import './MonthPicker.css'

/** "julho de 2026" -> "Julho de 2026" (capitalize only the month name). */
function capitalizeMonth(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1)
}

interface MonthPickerProps {
  month: string
  onChange: (month: string) => void
  /** Added to the group's own class. */
  className?: string
}

export default function MonthPicker({ month, onChange, className }: MonthPickerProps) {
  const isCurrent = month === currentMonth()
  const label = useRef<HTMLSpanElement>(null)
  // An outline, not a border: the 32px arrows fill the 32px group.
  const group = 'month-picker min-h-8 outline-1 -outline-offset-1 outline-input outline-solid'
  return (
    <div
      className={className ? `${group} ${className}` : group}
      role="group"
      aria-label="Selecionar mês"
      data-reads-only
      data-kit=""
    >
      <Button variant="ghost" size="icon" onClick={() => onChange(addMonths(month, -1))} aria-label="Mês anterior">
        <ChevronLeft aria-hidden="true" />
      </Button>
      <span ref={label} className="month-picker-label" tabIndex={-1}>
        {capitalizeMonth(formatMonth(month))}
      </span>
      <Button variant="ghost" size="icon" onClick={() => onChange(addMonths(month, 1))} aria-label="Próximo mês">
        <ChevronRight aria-hidden="true" />
      </Button>
      {!isCurrent && (
        <Button
          variant="ghost"
          className="month-picker-today"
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
