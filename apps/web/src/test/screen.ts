import {
  screen as baseScreen,
  within as baseWithin,
  type BoundFunctions,
  type Matcher,
  type queries,
} from '@testing-library/react'
import { money } from './money'

/**
 * `screen` and `within` for pages that print amounts through `Money`.
 *
 * `Money` sets one amount in several spans (sign, symbol, integer, cents), so the
 * amount is no single text node. These wrappers behave like the originals, with
 * one difference: a text query given a plain amount ("R$ 1.250,00", "-US$ 80,00",
 * "JP¥ 1.500") finds the `data-money` element whose whole text is that amount,
 * and nothing else. Every other matcher goes through untouched.
 */
type Bound = BoundFunctions<typeof queries>

const AMOUNT = /^[-+]?(?:R\$|US\$|CA\$|A\$|JP¥|¥|€|£|CHF|[A-Z]{3} \$)\s?[\d.]+(?:,\d+)?$/

function asAmount(matcher: Matcher): Matcher {
  if (typeof matcher === 'string' && AMOUNT.test(matcher.replace(/\u00a0/g, ' '))) {
    return money(matcher)
  }
  return matcher
}

const TEXT_QUERIES = [
  'getByText',
  'getAllByText',
  'queryByText',
  'queryAllByText',
  'findByText',
  'findAllByText',
] as const

function withAmounts<T extends Bound>(bound: T): T {
  const wrapped: Record<string, unknown> = { ...bound }
  for (const name of TEXT_QUERIES) {
    const query = bound[name] as (matcher: Matcher, ...rest: unknown[]) => unknown
    wrapped[name] = (matcher: Matcher, ...rest: unknown[]) => query(asAmount(matcher), ...rest)
  }
  return wrapped as T
}

export const screen = withAmounts(baseScreen)

export function within(element: HTMLElement): Bound {
  return withAmounts(baseWithin(element))
}
