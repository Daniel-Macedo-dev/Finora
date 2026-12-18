import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { colourOf, colourRules } from '../test/cascade'
import Money from './Money'

/**
 * Where an amount's colour comes from. The sign and the integer carry the figure
 * and take whatever colour the amount has (its own tone or class, or an ancestor
 * that colours the line); only the symbol and the cents are recessed. A rule that
 * pinned the integer to the neutral ink would turn every amount that is red by a
 * class or by its line (an overdrawn account, an overrun budget, an overdue
 * invoice) neutral, which says less than the red it replaced.
 */

const NEGATIVE = 'var(--negative)'
const INK = 'var(--ink-primary)'
const MUTED = 'var(--ink-muted)'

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

describe('the colour of an amount reaches its sign and integer', () => {
  it('follows a class on the amount itself (money-negative)', () => {
    const { sign, int } = parts(<Money value={-798.19} currency="BRL" className="money-negative" />)
    expect(colourOf(int, rules)).toBe(NEGATIVE)
    expect(colourOf(sign!, rules)).toBe(NEGATIVE)
  })

  it('follows the tone, forced or taken from the sign', () => {
    const forced = parts(<Money value={10} currency="BRL" tone="negative" />)
    expect(colourOf(forced.int, rules)).toBe(NEGATIVE)
    const signed = parts(<Money value={-10} currency="BRL" signed />)
    expect(colourOf(signed.int, rules)).toBe(NEGATIVE)
    expect(colourOf(signed.sign!, rules)).toBe(NEGATIVE)
    const gain = parts(<Money value={10} currency="BRL" signed />)
    expect(colourOf(gain.int, rules)).toBe('var(--positive)')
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

  it('keeps the symbol and the cents recessed, whatever colours the amount', () => {
    for (const ui of [
      <Money key="a" value={-5} currency="BRL" className="money-negative" />,
      <Money key="b" value={5} currency="BRL" tone="positive" />,
      <Money key="c" value={5} currency="BRL" />,
    ]) {
      const { sym, dec } = parts(ui)
      expect(colourOf(sym, rules)).toBe(MUTED)
      expect(colourOf(dec, rules)).toBe(MUTED)
    }
  })

  it('keeps the default ink on an amount nothing colours', () => {
    const { sign, int } = parts(<Money value={-150.5} currency="BRL" />)
    expect(colourOf(int, rules)).toBe(INK)
    expect(colourOf(sign!, rules)).toBe(INK)
  })
})
