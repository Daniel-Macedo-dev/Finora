import type { ReactNode } from 'react'
import EndMarker from '../../components/EndMarker'
import Money from '../../components/Money'
import { ArcoFechado, Regua } from '../../components/signature'
import { formatDate } from '../../lib/format'
import { todayIso } from '../../lib/month'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import type { InvoiceSummary } from './types'
import './invoice-equation.css'

/** "2026-12-03" as day-of-calendar number; a date, never a sum of money. */
function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number)
  return Date.UTC(year, month - 1, day) / 86_400_000
}

/** "2026-12-03" as "03/12". */
function shortDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
}

function alignOf(position: number): 'start' | 'center' | 'end' {
  return position <= 15 ? 'start' : position >= 85 ? 'end' : 'center'
}

/** About the width of "Venceu 30/10" in percent of the line in the sums column. */
const LABEL_SPAN = 33

/** The stretch a label covers, in percent of the line, given where it is anchored. */
function extentOf(position: number): [number, number] {
  const align = alignOf(position)
  if (align === 'start') return [position, position + LABEL_SPAN]
  if (align === 'end') return [position - LABEL_SPAN, position]
  return [position - LABEL_SPAN / 2, position + LABEL_SPAN / 2]
}

interface TimelineProps {
  closingDate: string
  dueDate: string
  today: string
  /** Whether anything is still owed: only then can the invoice be late. */
  owing: boolean
}

/**
 * The closing-to-due line: a thin line from the day the invoice closes to the
 * day it is due, continued as a dashed run when today is already past the due
 * date. The signature sits on today: a ring and a thin drop line. While the
 * invoice has not closed yet the line starts today, so the marker never stands
 * on the closing date. Dates only; the horizontal scale is days, not money.
 */
function Timeline({ closingDate, dueDate, today, owing }: TimelineProps) {
  const closing = dayNumber(closingDate)
  const due = dayNumber(dueDate)
  const now = dayNumber(today)
  const start = Math.min(closing, now)
  const span = Math.max(due, now) - start || 1
  const xOf = (day: number) => ((day - start) / span) * 100
  const closingX = xOf(closing)
  const dueX = xOf(due)
  const nowX = xOf(now)
  const overdue = now > due
  // The two dates under the line take a second row when one row would overlap them.
  const stacked = extentOf(closingX)[1] > extentOf(dueX)[0]
  const todayText = `Hoje ${shortDate(today)}`
  // The verbs follow the calendar: a date that has passed is said in the past.
  const closingVerb = now > closing ? 'Fechou' : 'Fecha'
  const dueVerb = overdue ? 'Venceu' : 'Vence'

  return (
    <div
      className="eq-timeline"
      role="img"
      aria-label={`${closingVerb} em ${formatDate(closingDate)}, ${dueVerb.toLowerCase()} em ${formatDate(dueDate)}, hoje é ${formatDate(today)}`}
    >
      <div className="eq-labels eq-labels-top" aria-hidden="true">
        <span className={`eq-tl eq-tl-${alignOf(nowX)}`} style={{ left: `${nowX}%` }}>
          {todayText}
        </span>
      </div>
      <div className="eq-track" aria-hidden="true">
        {/* The calibrated rule under the whole span, drawn first and painted under
            the graphite and crimson runs. */}
        <Regua className="eq-regua" sweep />
        <span className="eq-line" style={{ left: `${closingX}%`, width: `${dueX - closingX}%` }} />
        {overdue && owing && (
          <span
            className="eq-line eq-line-dashed"
            data-tone="negative"
            style={{ left: `${dueX}%`, right: 0 }}
          />
        )}
        <span className="eq-tick" style={{ left: `${dueX}%` }} />
        <EndMarker left={nowX} top={50} dropTo={100} delay="320ms" stem="dashed" />
      </div>
      <div
        className="eq-labels eq-labels-bottom"
        data-stacked={stacked ? '' : undefined}
        aria-hidden="true"
      >
        <span className={`eq-tl eq-tl-${alignOf(closingX)}`} style={{ left: `${closingX}%` }}>
          {closingVerb} {shortDate(closingDate)}
        </span>
        <span className={`eq-tl eq-tl-${alignOf(dueX)}`} style={{ left: `${dueX}%` }}>
          {dueVerb} {shortDate(dueDate)}
        </span>
      </div>
    </div>
  )
}

interface InvoiceEquationProps {
  invoice: InvoiceSummary
  /** The invoice's buttons, at the foot of the sum they act on. */
  actions?: ReactNode
}

/**
 * The invoice as a sum, read from top to bottom: purchases, plus adjustments,
 * equals the invoice total; the total, minus what was paid, equals what is
 * outstanding. The five figures are the API's own fields; the operators are
 * text, and nothing here adds or subtracts. The due date, the state, the
 * closing-to-due line and the invoice's actions share the column.
 */
export default function InvoiceEquation({ invoice, actions }: InvoiceEquationProps) {
  const currency = invoice.currency
  const terms = [
    { key: 'purchase', label: 'Compras', value: invoice.purchaseTotal, op: null, spoken: '' },
    { key: 'adjustments', label: 'Ajustes', value: invoice.adjustmentsNet, op: '+', spoken: 'mais' },
    { key: 'total', label: 'Total da fatura', value: invoice.invoiceTotal, op: '=', spoken: 'igual a' },
    { key: 'paid', label: 'Pago', value: invoice.amountPaid, op: '−', spoken: 'menos' },
    { key: 'outstanding', label: 'Em aberto', value: invoice.outstandingAmount, op: '=', spoken: 'igual a' },
  ] as const

  // Whether anything is still owed is the API's own figure, only compared with zero.
  const owing = invoice.outstandingAmount > 0

  return (
    <section className="eq" aria-labelledby="eq-heading">
      <h2 id="eq-heading" className="visually-hidden">
        Resumo da fatura
      </h2>
      <ul className="eq-terms">
        {terms.map((term) => {
          const climax = term.key === 'outstanding'
          return (
            <li
              key={term.key}
              className="eq-item"
              data-key={term.key}
              data-emphasis={term.key === 'total' || climax ? '' : undefined}
              data-owing={climax ? (owing ? 'true' : 'false') : undefined}
            >
              {term.op && (
                <span className="eq-op" aria-hidden="true">
                  {term.op}
                </span>
              )}
              {term.spoken && <span className="visually-hidden">{term.spoken}</span>}
              <div className="eq-term">
                {climax && <span className="eq-crest" aria-hidden="true" />}
                <span className="eq-label">
                  {term.label}
                  {climax && !owing && <ArcoFechado size={20} />}
                </span>
                <Money
                  className="eq-value"
                  variant={climax ? 'hero' : 'list'}
                  value={term.value}
                  currency={currency}
                />
              </div>
            </li>
          )
        })}
      </ul>
      <div className="eq-foot">
        <p className="eq-due">
          <span className="eq-label">Vencimento</span>
          <time dateTime={invoice.dueDate}>{formatDate(invoice.dueDate)}</time>
        </p>
        <InvoiceStatusBadge status={invoice.status} />
      </div>
      <Timeline
        closingDate={invoice.closingDate}
        dueDate={invoice.dueDate}
        today={todayIso()}
        owing={owing}
      />
      {actions && <div className="eq-actions">{actions}</div>}
    </section>
  )
}
