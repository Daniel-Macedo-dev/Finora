import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DuplicateReview from './DuplicateReview'
import type { StatementItem } from './types'

const FARE = {
  id: 7,
  sourceIndex: 2,
  externalId: null,
  postedDate: '2026-06-05',
  amount: 5,
  currency: 'BRL',
  type: 'EXPENSE',
  description: 'Passagem de ônibus',
  included: true,
  duplicateStatus: 'DUPLICATE_WITHIN_FILE',
  duplicateOverride: false,
  matchedTransaction: null,
  status: 'READY',
} as unknown as StatementItem

const MATCH: NonNullable<StatementItem['matchedTransaction']> = {
  id: 90,
  date: '2026-06-04',
  description: 'Ônibus',
  amount: 5,
  currency: 'BRL',
  type: 'EXPENSE',
  categoryName: 'Transporte',
}

const REPEATED_ROW =
  'Este lançamento aparece mais de uma vez no arquivo. Se foram dois lançamentos de verdade, pode importar todos. Se for repetição, pule este.'

function open(changes: Partial<StatementItem> = {}) {
  const item = { ...FARE, ...changes }
  const patches: unknown[] = []
  const onClose = vi.fn()
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      patches.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(item), { headers: { 'Content-Type': 'application/json' } })
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DuplicateReview batchId={1} item={item} accountName="Conta Corrente" onClose={onClose} />
    </QueryClientProvider>,
  )
  return { patches, onClose }
}

/** The actions written out in the footer; the header's close icon has no text. */
const buttons = () =>
  ['Fechar', 'Pular este lançamento', 'Importar mesmo assim'].filter((name) =>
    screen.queryByText(name, { selector: 'button' }),
  )

afterEach(() => vi.unstubAllGlobals())

describe('review of a repeated row without a bank id', () => {
  it('says both can be imported and offers only to skip this one', async () => {
    const { patches, onClose } = open()

    expect(screen.getByText(REPEATED_ROW)).toBeInTheDocument()
    expect(buttons()).toEqual(['Fechar', 'Pular este lançamento'])

    await userEvent.click(screen.getByRole('button', { name: 'Pular este lançamento' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(patches).toEqual([{ included: false }])
  })

  it.each(['IMPORTED', 'UNDONE'] as const)('offers nothing to skip once the row is %s', (status) => {
    open({ status })

    expect(buttons()).toEqual(['Fechar'])
  })

  it('offers nothing to skip once the row is already left out', () => {
    open({ included: false })

    expect(buttons()).toEqual(['Fechar'])
  })
})

it('keeps the text and the single button for a repeated bank id', () => {
  open({ externalId: 'FIT-1' })

  expect(
    screen.getByText(
      'Este lançamento se repete dentro do próprio arquivo. Apenas a primeira ocorrência pode ser importada.',
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText(REPEATED_ROW)).not.toBeInTheDocument()
  expect(buttons()).toEqual(['Fechar'])
})

describe('review of a possible duplicate', () => {
  it('compares both sides when a transaction was matched', () => {
    open({ duplicateStatus: 'POSSIBLE_DUPLICATE', matchedTransaction: MATCH })

    expect(screen.getByText(/^Encontramos uma transação existente/)).toBeInTheDocument()
    expect(screen.getByText('Transação existente no Finora')).toBeInTheDocument()
    expect(buttons()).toEqual(['Fechar', 'Pular este lançamento', 'Importar mesmo assim'])
  })

  it('does not say one was found side by side when none was matched', () => {
    open({ duplicateStatus: 'POSSIBLE_DUPLICATE' })

    expect(
      screen.getByText('Um lançamento igual já foi importado nesta conta. Decida se este é outro.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Encontramos uma transação existente/)).not.toBeInTheDocument()
    expect(screen.queryByText('Transação existente no Finora')).not.toBeInTheDocument()
    expect(buttons()).toEqual(['Fechar', 'Pular este lançamento', 'Importar mesmo assim'])
  })
})
