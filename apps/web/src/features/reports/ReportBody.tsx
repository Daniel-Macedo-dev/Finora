import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { WRAPS } from '../../components/buttonClasses'
import MonthSection from './MonthSection'
import MonthStrip from './MonthStrip'
import { monthName } from './months'
import SummaryLedger from './SummaryLedger'
import type { AnnualReport } from './types'

/** How many of the latest months with movement start open; the rest start closed. */
const OPEN_BY_DEFAULT = 2

function toggled(set: ReadonlySet<number>, month: number): Set<number> {
  const next = new Set(set)
  if (next.has(month)) {
    next.delete(month)
  } else {
    next.add(month)
  }
  return next
}

/**
 * The report of a year that has movement: the summary, the twelve-month strip
 * and the months with movement, newest first and collapsible. Rendered with the
 * year as its key, so a new year starts from the defaults again.
 */
export default function ReportBody({ data }: { data: AnnualReport }) {
  const withMovement = data.months
    .filter((month) => month.byCategory.length > 0)
    .sort((a, b) => b.month - a.month)
  const quiet = data.months.filter((month) => month.byCategory.length === 0)

  const [open, setOpen] = useState<ReadonlySet<number>>(
    () => new Set(withMovement.slice(0, OPEN_BY_DEFAULT).map((month) => month.month)),
  )
  const [jump, setJump] = useState<{ month: number; nonce: number } | null>(null)

  // After the strip opens a month: bring it into view and put focus on its
  // heading, so a keyboard or screen-reader user lands where the page went.
  useEffect(() => {
    if (!jump) {
      return
    }
    const toggle = document.getElementById(`report-month-${jump.month}-toggle`)
    toggle?.closest('section')?.scrollIntoView?.({ block: 'start' })
    toggle?.focus({ preventScroll: true })
  }, [jump])

  const allOpen = withMovement.every((month) => open.has(month.month))

  function select(month: number) {
    setOpen((current) => new Set(current).add(month))
    setJump((current) => ({ month, nonce: (current?.nonce ?? 0) + 1 }))
  }

  return (
    <>
      <SummaryLedger data={data} />

      <MonthStrip
        year={data.year}
        baseCurrency={data.baseCurrency}
        months={data.months}
        onSelect={select}
      />

      <div className="report-months-bar">
        <h2 className="report-months-title">Detalhe por mês</h2>
        <div className="contents" data-kit="">
          <Button
            type="button"
            variant="outline"
            className={WRAPS}
            onClick={() => setOpen(allOpen ? new Set() : new Set(withMovement.map((month) => month.month)))}
          >
            {allOpen ? 'Recolher tudo' : 'Expandir tudo'}
          </Button>
        </div>
      </div>

      {withMovement.map((month) => (
        <MonthSection
          key={month.month}
          year={data.year}
          baseCurrency={data.baseCurrency}
          report={month}
          open={open.has(month.month)}
          onToggle={() => setOpen((current) => toggled(current, month.month))}
        />
      ))}

      {quiet.length > 0 && (
        <p className="report-quiet">
          Sem movimento em {quiet.map((month) => monthName(data.year, month.month)).join(', ')}.
        </p>
      )}
    </>
  )
}
