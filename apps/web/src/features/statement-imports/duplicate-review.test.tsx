import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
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

  it.each([
    ['2026-06-05', 'com a mesma data, valor e descrição equivalente'],
    ['2026-06-04', 'com data próxima, mesmo valor e descrição equivalente'],
  ])('says what the dates share when the transaction is of %s', (date, shared) => {
    open({ duplicateStatus: 'POSSIBLE_DUPLICATE', matchedTransaction: { ...MATCH, date } })

    expect(
      screen.getByText(
        `Encontramos uma transação existente ${shared}. Compare os dois lados e decida.`,
      ),
    ).toBeInTheDocument()
  })
})

describe('review of a row that matches an invoice payment', () => {
  const PAYMENT = { cardName: 'Cartão da casa', date: '2026-06-04', amount: 5, currency: 'BRL' as const }
  const paid = { duplicateStatus: 'POSSIBLE_DUPLICATE', matchedInvoicePayment: PAYMENT } as const

  it('shows the payment as the second side and says the money already left', () => {
    open(paid)

    const side = screen.getByRole('region', { name: 'Pagamento de fatura já registrado' })
    expect(within(side).getByText('Cartão da casa')).toBeInTheDocument()
    expect(within(side).getByText('04/06/2026')).toBeInTheDocument()
    expect(side).toHaveTextContent(/-R\$\s5,00/)
    expect(
      screen.getByText(
        'Este valor já saiu desta conta como pagamento da fatura. Se for o mesmo, pule este lançamento; importar contaria a saída duas vezes. Se for outro gasto, confira antes se ele já não foi importado.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Um lançamento igual já foi importado/)).not.toBeInTheDocument()
    expect(screen.queryByText('Transação existente no Finora')).not.toBeInTheDocument()
  })

  it('shows a payment in dollars as dollars', () => {
    open({
      duplicateStatus: 'POSSIBLE_DUPLICATE',
      currency: 'USD',
      matchedInvoicePayment: { ...PAYMENT, amount: 100.5, currency: 'USD' },
    })

    const side = screen.getByRole('region', { name: 'Pagamento de fatura já registrado' })
    expect(side).toHaveTextContent(/-US\$\s100,50/)
    expect(side).not.toHaveTextContent('R$')
  })

  it.each([
    ['Pular este lançamento', { included: false }],
    ['Importar mesmo assim', { duplicateOverride: true, included: true }],
  ])('leaves the decision to the person: %s', async (name, patch) => {
    const { patches, onClose } = open(paid)

    expect(buttons()).toEqual(['Fechar', 'Pular este lançamento', 'Importar mesmo assim'])
    await userEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(patches).toEqual([patch])
  })
})
