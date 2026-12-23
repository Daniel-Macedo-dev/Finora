import CurrencyTotal from '../../components/CurrencyTotal'
import type { CurrencyTotals } from '../../lib/money'

interface UpcomingTotalsProps {
  /** Absent in copies saved offline by an earlier version: nothing is shown then. */
  expense: CurrencyTotals | undefined
  income: CurrencyTotals | undefined
}

/**
 * What is coming due and what is to receive in an upcoming window, each shown
 * only when it has entries. The two are never added nor netted. Late bills are
 * not part of either, so the wording speaks only of what is still to come due.
 */
export default function UpcomingTotals({ expense, income }: UpcomingTotalsProps) {
  return (
    <>
      {expense && expense.byCurrency.length > 0 && (
        <CurrencyTotal label="A vencer" totals={expense} />
      )}
      {income && income.byCurrency.length > 0 && (
        <CurrencyTotal label="A receber" totals={income} />
      )}
    </>
  )
}
