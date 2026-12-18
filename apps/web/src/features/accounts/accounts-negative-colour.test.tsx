import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyTotals } from '../../lib/money'
import { colourOf, colourRules } from '../../test/cascade'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * An overdrawn account keeps the danger colour on its figure, and an account in
 * credit stays neutral: only a negative balance is coloured, and the sign and
 * the integer must show it (not just the symbol and the cents).
 */

const rules = colourRules('index.css', 'features/accounts/accounts.css')

function account(id: number, name: string, balance: number): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 250,
    currentBalance: balance,
    currency: 'BRL',
    archived: false,
    displayOrder: id,
  }
}

const totals: CurrencyTotals = {
  baseCurrency: 'BRL',
  byCurrency: [{ amount: 1000, currency: 'BRL' }],
  homogeneous: true,
  homogeneousCurrency: 'BRL',
  nativeTotal: 1000,
  baseComplete: true,
  baseTotal: 1000,
  unconvertedCurrencies: [],
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('account balance colour', () => {
  it('shows the negative colour on the sign and the integer of an overdrawn account only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
        if (path === '/accounts/overview') {
          return json({
            accounts: [account(1, 'Carteira', -798.19), account(2, 'Poupança', 1798.19)],
            totals,
            archivedTotals: { ...totals, byCurrency: [], nativeTotal: 0, baseTotal: 0 },
          })
        }
        return json({})
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <AccountsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const overdrawn = (await screen.findByRole('heading', { name: 'Carteira' })).closest('li')!
    const balance = overdrawn.querySelector('.account-balance .money')!
    expect(balance).toHaveTextContent(/^-R\$\s798,19$/)
    expect(colourOf(balance.querySelector('.money-sign')!, rules)).toBe('var(--negative)')
    expect(colourOf(balance.querySelector('.money-int')!, rules)).toBe('var(--negative)')

    const credit = screen.getByRole('heading', { name: 'Poupança' }).closest('li')!
    const plain = credit.querySelector('.account-balance .money-int')!
    expect(colourOf(plain, rules)).not.toBe('var(--negative)')
  })
})
