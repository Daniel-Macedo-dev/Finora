import { describe, expect, it } from 'vitest'
import { groupEventsByMonth, monthOf } from './eventGroups'
import type { ForecastEvent } from './types'

function event(over: Partial<ForecastEvent>): ForecastEvent {
  return {
    date: '2026-08-03',
    description: 'Faxina semanal',
    amount: -100,
    currency: 'BRL',
    source: 'RECURRING_ACCOUNT_OCCURRENCE',
    accountId: 10,
    accountName: 'Conta Principal',
    unassigned: false,
    commitmentId: 7,
    transactionId: null,
    invoiceId: null,
    creditCardId: null,
    balanceAfter: 900,
    ...over,
  }
}

describe('monthOf', () => {
  it('reads the month of an ISO date', () => {
    expect(monthOf(event({ date: '2026-08-31' }))).toBe('2026-08')
  })

  it('gives an empty month to a date that is not a date', () => {
    expect(monthOf(event({ date: 'em breve' }))).toBe('')
  })
})

describe('groupEventsByMonth', () => {
  it('groups by month in calendar order and counts every event of the month', () => {
    const groups = groupEventsByMonth([
      event({ date: '2026-09-02', description: 'B', source: 'ACTUAL_TRANSACTION' }),
      event({ date: '2026-08-02', description: 'A', source: 'ACTUAL_TRANSACTION' }),
      event({ date: '2026-08-20', description: 'C', source: 'ACTUAL_TRANSACTION' }),
    ])
    expect(groups.map((group) => [group.month, group.eventCount])).toEqual([
      ['2026-08', 2],
      ['2026-09', 1],
    ])
    // Inside a month the order the API sent is kept.
    expect(groups[0].rows.map((row) => (row.kind === 'event' ? row.event.description : '?'))).toEqual(
      ['A', 'C'],
    )
  })

  it('collapses the same recurring event repeated in a month into one series row', () => {
    const [august] = groupEventsByMonth([
      event({ date: '2026-08-03' }),
      event({ date: '2026-08-04', description: 'Mercado', source: 'ACTUAL_TRANSACTION', commitmentId: null }),
      event({ date: '2026-08-10' }),
      event({ date: '2026-08-17' }),
    ])
    expect(august.eventCount).toBe(4)
    expect(august.rows).toHaveLength(2)
    const [series, single] = august.rows
    expect(series.kind).toBe('series')
    if (series.kind !== 'series') throw new Error('expected a series')
    expect(series.events.map((e) => e.date)).toEqual(['2026-08-03', '2026-08-10', '2026-08-17'])
    expect(series.first.date).toBe('2026-08-03')
    expect(series.last.date).toBe('2026-08-17')
    expect(single.kind).toBe('event')
  })

  it('puts the series where its first occurrence was', () => {
    const [august] = groupEventsByMonth([
      event({ date: '2026-08-01', description: 'Salário', source: 'ACTUAL_TRANSACTION', commitmentId: null }),
      event({ date: '2026-08-03' }),
      event({ date: '2026-08-05', description: 'Aluguel', source: 'ACTUAL_TRANSACTION', commitmentId: null }),
      event({ date: '2026-08-10' }),
    ])
    expect(august.rows.map((row) => row.kind)).toEqual(['event', 'series', 'event'])
  })

  it('leaves one occurrence alone: there is nothing to collapse', () => {
    const [august] = groupEventsByMonth([event({ date: '2026-08-03' })])
    expect(august.rows.map((row) => row.kind)).toEqual(['event'])
  })

  it('does not join occurrences across two months', () => {
    const groups = groupEventsByMonth([
      event({ date: '2026-08-31' }),
      event({ date: '2026-09-07' }),
    ])
    expect(groups.map((group) => group.rows.map((row) => row.kind))).toEqual([['event'], ['event']])
  })

  it.each([
    ['another title', { description: 'Faxina quinzenal' }],
    ['another recurring definition', { commitmentId: 8 }],
    ['another account', { accountId: 11, accountName: 'Outra conta' }],
    ['another currency', { currency: 'USD' as const }],
    ['another amount', { amount: -120 }],
    ['another source', { source: 'PROJECTED_RECURRING_CARD_PURCHASE' as const }],
    ['no account', { unassigned: true, accountId: null, accountName: null, balanceAfter: null }],
  ])('keeps %s apart from the series', (_label, other) => {
    const [august] = groupEventsByMonth([
      event({ date: '2026-08-03' }),
      event({ date: '2026-08-10' }),
      event({ date: '2026-08-17', ...other }),
    ])
    expect(august.rows.map((row) => row.kind)).toEqual(['series', 'event'])
  })

  it('never collapses events that do not come from a recurring definition', () => {
    const [august] = groupEventsByMonth([
      event({ date: '2026-08-03', source: 'ACTUAL_TRANSACTION', commitmentId: null }),
      event({ date: '2026-08-10', source: 'ACTUAL_TRANSACTION', commitmentId: null }),
      event({ date: '2026-08-12', source: 'CARD_INVOICE', commitmentId: null }),
      event({ date: '2026-08-13', source: 'CARD_INVOICE', commitmentId: null }),
    ])
    expect(august.rows.map((row) => row.kind)).toEqual(['event', 'event', 'event', 'event'])
  })

  it('puts an unreadable date in a last group of its own', () => {
    const groups = groupEventsByMonth([
      event({ date: 'sem data', source: 'ACTUAL_TRANSACTION' }),
      event({ date: '2026-08-02', source: 'ACTUAL_TRANSACTION' }),
    ])
    expect(groups.map((group) => group.month)).toEqual(['2026-08', ''])
  })

  it('gives no group for no events', () => {
    expect(groupEventsByMonth([])).toEqual([])
  })

  it('does not change the events it was given', () => {
    const events = [event({ date: '2026-08-03' }), event({ date: '2026-08-10' })]
    const copy = JSON.stringify(events)
    groupEventsByMonth(events)
    expect(JSON.stringify(events)).toBe(copy)
  })
})
