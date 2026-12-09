import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import LegacyCardMappingDialog from './LegacyCardMappingDialog'
import type { Commitment } from './types'
import type { CreditCard } from '../credit-cards/types'
import type { CurrencyCode } from '../../lib/money'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function cardOf(id: number, name: string, currency: CurrencyCode): CreditCard {
  return {
    id,
    name,
    currency,
    archived: false,
    limit: {
      creditLimit: 5000,
      usedLimit: 0,
      availableLimit: 5000,
      utilizationPercent: 0,
    },
  } as unknown as CreditCard
}

function legacyCommitment(currency: CurrencyCode): Commitment {
  return {
    id: 7,
    description: 'Streaming antigo',
    amount: 39.9,
    currency,
    category: { id: 1, name: 'Assinaturas', type: 'EXPENSE' },
    cadence: 'MONTHLY',
    dueDay: 5,
    startDate: '2025-01-05',
    endDate: null,
    active: true,
    paymentMethod: 'CREDIT',
    nextDueDate: null,
    executionMode: 'MANUAL',
    targetKind: 'PROJECTION_ONLY',
    accountId: null,
    accountName: null,
    creditCardId: null,
    creditCardName: null,
    installmentCount: 1,
    legacyProjectionOnly: true,
    failedOccurrences: 0,
  }
}

function renderDialog(commitment: Commitment, cards: CreditCard[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse(cards)),
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <LegacyCardMappingDialog commitment={commitment} onClose={() => undefined} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LegacyCardMappingDialog currency', () => {
  const brlCard = cardOf(1, 'Cartão Real', 'BRL')
  const usdCard = cardOf(2, 'Cartão Dólar', 'USD')

  it('renders no "Passo N de M" counter', async () => {
    renderDialog(legacyCommitment('BRL'), [brlCard])
    await screen.findByRole('option', { name: /Cartão Real/ })
    expect(document.body.textContent).not.toMatch(/Passo \d+ de \d+/)
  })

  it('keeps a BRL card visible but disabled, with the reason, for a USD commitment', async () => {
    renderDialog(legacyCommitment('USD'), [brlCard, usdCard])

    const dollar = await screen.findByRole('option', { name: /Cartão Dólar/ })
    expect(dollar).toBeEnabled()

    const real = screen.getByRole('option', { name: /Cartão Real/ })
    expect(real).toBeDisabled()
    expect(real.textContent).toContain('cartão em BRL; a compra é em USD')
  })

  it('still enables the BRL card and disables the USD card for a BRL commitment', async () => {
    renderDialog(legacyCommitment('BRL'), [brlCard, usdCard])

    expect(await screen.findByRole('option', { name: /Cartão Real/ })).toBeEnabled()
    const dollar = screen.getByRole('option', { name: /Cartão Dólar/ })
    expect(dollar).toBeDisabled()
    expect(dollar.textContent).toContain('cartão em USD; a compra é em BRL')
  })
})
