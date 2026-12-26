import { useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addMonths, currentMonth } from '../lib/month'
import { formatMonth } from '../lib/format'
import './MonthPicker.css'

/** "julho de 2026" -> "Julho de 2026" (capitalize only the month name). */
function capitalizeMonth(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1)
}

interface MonthPickerProps {
  month: string
  onChange: (month: string) => void
}

export default function MonthPicker({ month, onChange }: MonthPickerProps) {
  const isCurrent = month === currentMonth()
  const label = useRef<HTMLSpanElement>(null)
  return (
    <div className="month-picker" role="group" aria-label="Selecionar mês" data-reads-only>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        onClick={() => onChange(addMonths(month, -1))}
        aria-label="Mês anterior"
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <span ref={label} className="month-picker-label" tabIndex={-1}>
        {capitalizeMonth(formatMonth(month))}
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        onClick={() => onChange(addMonths(month, 1))}
        aria-label="Próximo mês"
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      {!isCurrent && (
        <button
          type="button"
          className="btn btn-ghost month-picker-today"
          onClick={() => {
            onChange(currentMonth())
            // This button leaves with the press. The focus goes to the month's name,
            // never to an arrow, where a held Enter would go on changing the month.
            label.current?.focus()
          }}
        >
          Mês atual
        </button>
      )}
    </div>
  )
}
