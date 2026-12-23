import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import UpcomingList from './UpcomingList'
import type { UpcomingCommitments } from './types'

/**
 * One occurrence moved onto another leaves two lines of one bill on the same
 * date. Only the scheduled date tells them apart, so it is what keys a line.
 */

type Item = UpcomingCommitments['items'][number]

const RENT: Item = {
  commitmentId: 1,
  description: 'Aluguel',
  amount: 900,
  currency: 'BRL',
  category: { id: 1, name: 'Moradia', type: 'EXPENSE' },
  dueDate: '2026-09-10',
  paymentMethod: null,
}

const SAME_DATE: Item[] = [
  { ...RENT, scheduledDate: '2026-08-10' },
  { ...RENT, scheduledDate: '2026-09-10' },
]

/** An offline copy saved before `scheduledDate` existed. */
const OLD_COPY: Item[] = [RENT, { ...RENT, dueDate: '2026-09-17' }]

function duplicateKeys(consoleError: { mock: { calls: unknown[][] } }): unknown[][] {
  return consoleError.mock.calls.filter((call) => String(call[0]).includes('same key'))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each([
  ['duas ocorrências na mesma data', SAME_DATE],
  ['cópia offline sem data agendada', OLD_COPY],
])('chaves das listas de próximos: %s', (_case, items) => {
  it('a lista de recorrentes dá uma chave a cada linha', () => {
    const consoleError = vi.spyOn(console, 'error')

    render(<UpcomingList items={items} />)

    expect(document.querySelectorAll('.upcoming-date-line')).toHaveLength(2)
    expect(duplicateKeys(consoleError)).toEqual([])
  })
})
