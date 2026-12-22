import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { colourOf, colourRules } from '../test/cascade'
import { cssRules, inheritedValue } from './cascadeForTests'
import Money from './Money'

/**
 * Where an amount's colour comes from. The integer carries the figure and takes
 * whatever colour the amount has (its own tone or class, or an ancestor that
 * colours the line); the prefix (sign and symbol, one span) and the cents are
 * recessed. A rule that pinned the integer to the neutral ink would turn every
 * amount that is red by a class or by its line (an overdrawn account, an overrun
 * budget, an overdue invoice) neutral, which says less than the red it replaced.
 * A toned amount's prefix and cents mix from the amount's own colour, so they
 * follow whatever recolours the amount (a cancelled row included).
 */

const NEGATIVE = 'var(--negative)'
const INK = 'var(--ink-primary)'
const SECONDARY = 'var(--ink-secondary)'
const MUTED = 'var(--ink-muted)'
const TONED_PREFIX = 'color-mix(in oklch, currentcolor 78%, var(--ink-muted))'

const rules = colourRules(
  'index.css',
  'features/budgets/budgets.css',
  'features/credit-cards/credit-cards.css',
)

function parts(ui: React.ReactElement) {
  const { container } = render(ui)
  const sign = container.querySelector('.money-sign')
  const int = container.querySelector('.money-int')
  const sym = container.querySelector('.money-sym')
  const dec = container.querySelector('.money-dec')
  if (!int || !sym || !dec) throw new Error('the amount has no integer, symbol or cents')
  return { container, sign, int, sym, dec }
}

describe('the colour of an amount reaches its integer', () => {
  it('follows a class on the amount itself (money-negative)', () => {
    const { sign, int } = parts(<Money value={-798.19} currency="BRL" className="money-negative" />)
    expect(colourOf(int, rules)).toBe(NEGATIVE)
    // The sign sits inside the prefix but only inherits, like the integer.
    expect(colourOf(sign!, rules)).toBe(NEGATIVE)
  })

  it('follows the tone, forced or taken from the sign', () => {
    const forced = parts(<Money value={10} currency="BRL" tone="negative" />)
    expect(colourOf(forced.int, rules)).toBe(NEGATIVE)
    const signed = parts(<Money value={-10} currency="BRL" signed />)
    expect(colourOf(signed.int, rules)).toBe(NEGATIVE)
    expect(colourOf(signed.sign!, rules)).toBe(NEGATIVE)
    const gain = parts(<Money value={10} currency="BRL" signed plus />)
    expect(colourOf(gain.int, rules)).toBe('var(--positive)')
    expect(colourOf(gain.sign!, rules)).toBe('var(--positive)')
  })

  it('follows the colour of a cancelled row instead of staying toned', () => {
    const { container } = render(
      <table>
        <tbody>
          <tr className="cc-row-cancelled">
            <td>
              <Money value={-10} currency="BRL" signed />
              <Money value={10} currency="BRL" tone="positive" />
            </td>
          </tr>
        </tbody>
      </table>,
    )
    for (const amount of Array.from(container.querySelectorAll('.money'))) {
      // The row's own rule beats the tone, so the amount and its integer take the muted ink...
      expect(colourOf(amount, rules)).toBe(MUTED)
      expect(colourOf(amount.querySelector('.money-int')!, rules)).toBe(MUTED)
      const sign = amount.querySelector('.money-sign')
      if (sign) expect(colourOf(sign, rules)).toBe(MUTED)
      // ...and the symbol and cents mix from that muted ink, not from a tone.
      expect(colourOf(amount.querySelector('.money-sym')!, rules)).toBe(TONED_PREFIX)
      expect(colourOf(amount.querySelector('.money-dec')!, rules)).toBe(TONED_PREFIX)
    }
  })

  it('carries a forced tone on an amount that has no value', () => {
    const { container } = render(<Money value={null} currency="BRL" tone="negative" />)
    expect(colourOf(container.querySelector('.money')!, rules)).toBe(NEGATIVE)
  })

  it('follows an ancestor that colours the line (budget overrun, hero, overdue card line)', () => {
    const over = parts(
      <p className="budget-remaining budget-over">
        Excedeu em <Money value={500} currency="BRL" />
      </p>,
    )
    expect(colourOf(over.int, rules)).toBe(NEGATIVE)
    const hero = parts(
      <p className="t-display budget-hero-figure budget-hero-figure-over">
        <Money value={-500} currency="BRL" />
      </p>,
    )
    expect(colourOf(hero.int, rules)).toBe(NEGATIVE)
    const line = parts(
      <p className="cc-card-overdue-line">
        <span>
          Venceu em 10/11/2026 · <Money value={500} currency="BRL" />
        </span>
      </p>,
    )
    expect(colourOf(line.int, rules)).toBe(NEGATIVE)
  })

  it('follows the owed class of an overdue invoice row', () => {
    const owed = parts(<Money value={500} currency="BRL" className="cc-owed" />)
    expect(colourOf(owed.int, rules)).toBe(NEGATIVE)
  })

  it('recesses the symbol and the cents, whatever colours the amount', () => {
    for (const ui of [
      <Money key="a" value={-5} currency="BRL" className="money-negative" />,
      <Money key="b" value={5} currency="BRL" tone="positive" />,
    ]) {
      const { sym, dec } = parts(ui)
      expect(colourOf(sym, rules)).toBe(TONED_PREFIX)
      expect(colourOf(dec, rules)).toBe(TONED_PREFIX)
    }
    const plain = parts(<Money value={5} currency="BRL" />)
    expect(colourOf(plain.sym, rules)).toBe(SECONDARY)
    expect(colourOf(plain.dec, rules)).toBe(SECONDARY)
  })

  it('puts the prefix and the cents of a display amount in the muted ink, or the secondary ink on a tray', () => {
    const onCard = parts(<Money value={5} currency="BRL" variant="hero" />)
    expect(colourOf(onCard.sym, rules)).toBe(MUTED)
    expect(colourOf(onCard.dec, rules)).toBe(MUTED)
    const onTray = parts(
      <div data-moment="">
        <Money value={5} currency="BRL" variant="hero" />
      </div>,
    )
    expect(colourOf(onTray.sym, rules)).toBe(SECONDARY)
    expect(colourOf(onTray.dec, rules)).toBe(SECONDARY)
  })

  it('takes the tray ink when the tray is itself the display parent', () => {
    const { sym, dec } = parts(
      <div data-moment="" className="t-display">
        <Money value={5} currency="BRL" />
      </div>,
    )
    expect(colourOf(sym, rules)).toBe(SECONDARY)
    expect(colourOf(dec, rules)).toBe(SECONDARY)
  })

  // A tier or a tray sets the ink of an untoned prefix and cents; it never takes
  // the tone away from a toned amount, however the tone was given.
  const tones = {
    'the money-negative class': { className: 'money-negative' },
    'the money-positive class': { className: 'money-positive' },
    'the negative tone': { tone: 'negative' },
    'the positive tone': { tone: 'positive' },
  } as const
  const places: Record<string, (amount: (hero: boolean) => React.ReactElement) => React.ReactElement> = {
    'a hero amount': (amount) => amount(true),
    'a display parent': (amount) => <p className="t-display">{amount(false)}</p>,
    'a hero amount on a tray': (amount) => <div data-moment="">{amount(true)}</div>,
    'a display parent on a tray': (amount) => (
      <div data-moment="">
        <p className="t-display">{amount(false)}</p>
      </div>
    ),
    'a hero amount in a display parent on a tray': (amount) => (
      <div data-moment="">
        <p className="t-display">{amount(true)}</p>
      </div>
    ),
    'a tray that is itself the display parent': (amount) => (
      <div data-moment="" className="t-display">
        {amount(false)}
      </div>
    ),
  }

  it.each(
    Object.entries(places).flatMap(([place, wrap]) =>
      Object.entries(tones).map(([source, tone]) => [place, source, wrap, tone] as const),
    ),
  )('keeps the tone on the symbol and cents of %s toned by %s', (_place, _source, wrap, tone) => {
    const { sym, dec } = parts(
      wrap((hero) => <Money value={5} currency="BRL" variant={hero ? 'hero' : 'list'} {...tone} />),
    )
    expect(colourOf(sym, rules)).toBe(TONED_PREFIX)
    expect(colourOf(dec, rules)).toBe(TONED_PREFIX)
  })

  it('keeps the default ink on the integer of an amount nothing colours', () => {
    const { sign, int } = parts(<Money value={-150.5} currency="BRL" />)
    expect(colourOf(int, rules)).toBe(INK)
    expect(colourOf(sign!, rules)).toBe(INK)
  })

  it('lets an overrun budget line recolour the sign as well as the integer', () => {
    const { container } = render(
      <p className="budget-remaining budget-over">
        <Money value={-500} currency="BRL" />
      </p>,
    )
    expect(colourOf(container.querySelector('.money-sign')!, rules)).toBe(NEGATIVE)
    expect(colourOf(container.querySelector('.money-int')!, rules)).toBe(NEGATIVE)
  })
})

// --ink-secondary is stronger than --ink-muted: on a muted line it would lift the
// symbol and the cents above the integer, which carries the figure.
describe('an untoned amount on a muted line', () => {
  const NARROW_CARD = 'cc-host (max-width: 639.98px)'
  const sheets = [
    'index.css',
    'features/dashboard/dashboard.css',
    'features/credit-cards/credit-cards.css',
    'features/accounts/accounts.css',
    'features/forecast/forecast.css',
    'features/statement-imports/statement-imports.css',
  ]

  type Line = (amount: React.ReactElement) => React.ReactElement
  const row = (rowClass: string, tableClass: string, amount: React.ReactElement, cellClass = '') => (
    <table className={tableClass}>
      <tbody>
        <tr className={rowClass}>
          <td className={cellClass} data-secondary={cellClass ? '' : undefined}>
            {amount}
          </td>
        </tr>
      </tbody>
    </table>
  )
  const totalCell: Line = (amount) => row('', 'data cc-table', amount, 'cc-total-cell')

  // Every muted container that holds an amount: the class, and the markup its page prints.
  const muted: Array<[string, Line, string[]]> = [
    ['.stat-footnote', (amount) => <p className="stat-footnote">Total projetado: {amount}</p>, []],
    [
      '.stat-footnote (a list per currency)',
      (amount) => (
        <div className="stat-footnote currency-total-grouped">
          <ul className="currency-total-list">
            <li>{amount}</li>
          </ul>
        </div>
      ),
      [],
    ],
    ['.dash-note', (amount) => <p className="dash-note">Próximo recorrente: {amount}</p>, []],
    ['.dash-of', (amount) => <span className="dash-of">de {amount}</span>, []],
    ['.cc-featured-total', (amount) => <p className="cc-featured-total">Total da fatura {amount}</p>, []],
    ['.account-opening', (amount) => <p className="account-opening">Saldo inicial: {amount}</p>, []],
    ['.forecast-event-balance', (amount) => <span className="forecast-event-balance">saldo {amount}</span>, []],
    ['.cc-row-cancelled', (amount) => row('cc-row-cancelled', 'data cc-table', amount), []],
    ['.si-row-excluded', (amount) => row('si-row-excluded', 'data reflow si-table', amount), []],
    ['.cc-total-cell in a narrow card', totalCell, [NARROW_CARD]],
  ]

  const inks = (ui: React.ReactElement, media: string[] = []) => {
    const applied = sheets.flatMap((path) => cssRules(path, media))
    const { int, sym, dec } = parts(ui)
    const ink = (element: Element) => inheritedValue(element, 'color', applied)
    return { int: ink(int), sym: ink(sym), dec: ink(dec) }
  }

  it.each(muted)('is no stronger than its integer in %s', (_name, line, media) => {
    expect(inks(line(<Money value={612.4} currency="BRL" />), media)).toEqual({ int: MUTED, sym: MUTED, dec: MUTED })
  })

  it.each(muted)('keeps the tone mix of a toned amount in %s', (_name, line, media) => {
    const { sym, dec } = inks(line(<Money value={612.4} currency="BRL" tone="positive" />), media)
    expect({ sym, dec }).toEqual({ sym: TONED_PREFIX, dec: TONED_PREFIX })
  })

  const untouched: Array<[string, Line]> = [
    ['a normal line', (amount) => <p>Total: {amount}</p>],
    ['the total cell of a wide table', totalCell],
  ]

  it.each(untouched)('leaves %s with the secondary symbol and cents', (_name, line) => {
    expect(inks(line(<Money value={612.4} currency="BRL" />))).toEqual({ int: INK, sym: SECONDARY, dec: SECONDARY })
  })

  // These lines are muted, but a rule of their own puts the amount back in full ink.
  it.each([
    ['.cc-usage', 'cc-usage', 't-figure'],
    ['.cc-utilization-legend', 'cc-utilization-legend', 'cc-available'],
  ])('leaves the amount %s re-colours as it was', (_name, lineClass, amountClass) => {
    const ui = (
      <p className={lineClass}>
        <Money value={612.4} currency="BRL" className={amountClass} />
      </p>
    )
    expect(inks(ui)).toEqual({ int: INK, sym: SECONDARY, dec: SECONDARY })
  })

  it('leaves a display amount with the muted symbol and cents', () => {
    const ui = <Money value={612.4} currency="BRL" variant="hero" />
    expect(inks(ui)).toEqual({ int: INK, sym: MUTED, dec: MUTED })
  })
})
