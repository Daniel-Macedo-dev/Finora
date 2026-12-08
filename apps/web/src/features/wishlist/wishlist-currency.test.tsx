import { describe, expect, it } from 'vitest'

/**
 * Folder guard: nothing in the wishlist feature may print money without saying
 * which currency it is in.
 *
 * <p>Two ways to regress, both silent: reaching for the BRL-only `formatBRL`,
 * and rendering `<Money>` without a `currency`, which falls back to reais and
 * mislabels any dollar or yen amount. Each component has its own behavioural
 * test; this one watches the whole folder, so a file added next month is held to
 * the same rule without anyone remembering to extend a list.
 */

/**
 * Every `<Money ...>` element in a source, from its opening `<Money` to the
 * `>` that closes the tag.
 *
 * <p>Props span lines and hold expressions (`value={a > b ? 1 : 2}`, arrow
 * functions), so the end of the tag is found by scanning with brace depth and
 * string state rather than by the first `>`. `\b` keeps `<MoneyInput` out.
 */
function moneyElements(source: string): string[] {
  const found: string[] = []
  const opener = /<Money\b/g
  let match = opener.exec(source)
  while (match) {
    let depth = 0
    let quote: string | null = null
    let end = match.index + match[0].length
    for (; end < source.length; end += 1) {
      const char = source[end]
      if (quote) {
        if (char === quote && source[end - 1] !== '\\') {
          quote = null
        }
        continue
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char
      } else if (char === '{') {
        depth += 1
      } else if (char === '}') {
        depth -= 1
      } else if (char === '>' && depth === 0) {
        break
      }
    }
    found.push(source.slice(match.index, end + 1))
    match = opener.exec(source)
  }
  return found
}

/** A `<Money>` element that does not carry a `currency` prop. */
function moneyWithoutCurrency(source: string): string[] {
  return moneyElements(source).filter((element) => !/\bcurrency\s*=/.test(element))
}

describe('the Money matcher itself', () => {
  it('flags a Money element with no currency', () => {
    expect(moneyWithoutCurrency('<Money value={1} />')).toEqual(['<Money value={1} />'])
  })

  it('flags a Money element whose only currency is in a neighbour', () => {
    const source = '<Money value={a} /><span currency="USD" />'
    expect(moneyWithoutCurrency(source)).toEqual(['<Money value={a} />'])
  })

  it('accepts a Money element with a currency, on one line or several', () => {
    expect(moneyWithoutCurrency('<Money value={1} currency="USD" />')).toEqual([])
    expect(
      moneyWithoutCurrency(
        [
          '<Money',
          '  value={item.bestNominalCost > 0 ? item.bestNominalCost : null}',
          '  signed',
          '  currency={item.currency}',
          '/>',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('does not stop at a > inside a prop expression', () => {
    const source = '<Money value={a > b ? a : b} />'
    expect(moneyElements(source)).toEqual([source])
    expect(moneyWithoutCurrency(source)).toEqual([source])
  })

  it('does not mistake MoneyInput for Money', () => {
    expect(moneyElements('<MoneyInput value="1" />')).toEqual([])
  })
})

describe('currency helpers', () => {
  it('prints no money without its currency anywhere in the wishlist feature', async () => {
    const modules = {
      ...import.meta.glob('./*.tsx', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./*.ts', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./price-history/*.tsx', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./price-history/*.ts', { query: '?raw', import: 'default' }),
    }
    const scanned: string[] = []
    const formatBrlOffenders: string[] = []
    const moneyOffenders: string[] = []
    let inspected = 0

    for (const [path, load] of Object.entries(modules)) {
      if (path.includes('.test.')) {
        continue
      }
      scanned.push(path)
      const source = (await load()) as string
      if (/\bformatBRL\b/.test(source)) {
        formatBrlOffenders.push(path)
      }
      inspected += moneyElements(source).length
      for (const element of moneyWithoutCurrency(source)) {
        moneyOffenders.push(`${path}: ${element.replace(/\s+/g, ' ')}`)
      }
    }

    expect(formatBrlOffenders).toEqual([])
    expect(moneyOffenders).toEqual([])

    // A glob that matched nothing, or a matcher that finds no element, would
    // pass the two checks above forever without looking at a single amount.
    expect(scanned).toContain('./WishlistItemPage.tsx')
    expect(scanned).toContain('./WishlistPage.tsx')
    expect(scanned).toContain('./ExecutePurchaseDialog.tsx')
    expect(scanned).toContain('./price-history/PriceHistorySection.tsx')
    expect(scanned).toContain('./price-history/PriceHistoryChart.tsx')
    expect(inspected).toBeGreaterThanOrEqual(5)
  })
})
