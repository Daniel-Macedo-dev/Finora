import { describe, expect, it } from 'vitest'
import { rate } from './fakeApi'
import { summarizePairs } from './pairs'

/**
 * The "latest per pair" header only picks and orders rows the page already
 * holds: the newest date of each pair, and that pair's rates in date order.
 */

describe('summarizePairs', () => {
  it('keeps the row with the newest date of each pair', () => {
    const rows = [
      rate({ id: 1, rateDate: '2026-12-05', rate: '5.4000000000' }),
      rate({ id: 2, from: 'EUR', rateDate: '2026-12-04', rate: '6.2000000000' }),
      rate({ id: 3, rateDate: '2026-12-09', rate: '5.5000000000' }),
      rate({ id: 4, rateDate: '2026-11-30', rate: '5.3000000000' }),
    ]

    const summary = summarizePairs(rows)

    expect(summary.map((pair) => [pair.key, pair.latest.id])).toEqual([
      ['USD>BRL', 3],
      ['EUR>BRL', 2],
    ])
  })

  it('does not rely on the order the rows arrive in', () => {
    const rows = [
      rate({ id: 1, rateDate: '2026-11-01' }),
      rate({ id: 2, rateDate: '2026-12-01' }),
      rate({ id: 3, rateDate: '2026-11-15' }),
    ]

    expect(summarizePairs(rows)[0].latest.id).toBe(2)
  })

  it('lists the pairs in the order they first appear (newest quote first in the list)', () => {
    const rows = [
      rate({ id: 1, from: 'GBP', rateDate: '2026-12-11' }),
      rate({ id: 2, from: 'USD', rateDate: '2026-12-09' }),
      rate({ id: 3, from: 'EUR', rateDate: '2026-11-28' }),
      rate({ id: 4, from: 'GBP', rateDate: '2026-12-10' }),
    ]

    expect(summarizePairs(rows).map((pair) => pair.key)).toEqual([
      'GBP>BRL',
      'USD>BRL',
      'EUR>BRL',
    ])
  })

  it('treats the opposite direction as another pair', () => {
    const rows = [
      rate({ id: 1, from: 'USD', to: 'BRL' }),
      rate({ id: 2, from: 'BRL', to: 'USD', rate: '0.1840000000' }),
    ]

    expect(summarizePairs(rows)).toHaveLength(2)
  })

  it('hands the rates over as the API wrote them, oldest date first', () => {
    const rows = [
      rate({ id: 1, rateDate: '2026-12-09', rate: '5.5000000000' }),
      rate({ id: 2, rateDate: '2026-12-01', rate: '5.1000000000' }),
      rate({ id: 3, rateDate: '2026-12-05', rate: '5.3000000000' }),
    ]

    expect(summarizePairs(rows)[0].series).toEqual([
      '5.1000000000',
      '5.3000000000',
      '5.5000000000',
    ])
  })

  it('hands over the date of the first point of its series', () => {
    const rows = [
      rate({ id: 1, rateDate: '2026-12-09' }),
      rate({ id: 2, rateDate: '2026-11-30' }),
      rate({ id: 3, rateDate: '2026-12-05' }),
      rate({ id: 4, from: 'EUR', rateDate: '2026-12-04' }),
    ]

    expect(summarizePairs(rows).map((pair) => pair.firstRateDate)).toEqual([
      '2026-11-30',
      '2026-12-04',
    ])
  })

  it('has nothing to show for no rows', () => {
    expect(summarizePairs([])).toEqual([])
  })
})
