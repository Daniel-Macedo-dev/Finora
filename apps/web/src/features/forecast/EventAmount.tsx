import Money from '../../components/Money'
import type { CurrencyCode } from '../../lib/money'

/**
 * A signed amount of one event. A positive amount carries an explicit "+", so
 * the direction is never told by colour alone; the minus of an outflow comes
 * from the formatted value itself.
 */
export default function EventAmount({ amount, currency }: { amount: number; currency: CurrencyCode }) {
  return (
    <>
      {amount > 0 && <span className="forecast-sign">+</span>}
      <Money value={amount} currency={currency} signed />
    </>
  )
}
