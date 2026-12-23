import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConvertedTotal, CurrencyTotals } from '../../lib/money'
import { screen, within } from '../../test/screen'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * The accounts overview with converted balances (FX-S5): the active and the
 * archived panels each show their own converted figure, and fall back to the
 * native presentation when the payload has no `converted`.
 */

function account(id: number, name: string, currency: 'BRL' | 'USD', balance: number, archived = false): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: balance,
    currentBalance: balance,
    currency,
    archived,
    displayOrder: id,
  }
}

function mixedTotals(converted?: ConvertedTotal | null): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [
      { amount: 8000, currency: 'BRL' },
      { amount: 1200, currency: 'USD' },
    ],
    homogeneous: false,
    homogeneousCurrency: null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['USD'],
    ...(converted === undefined ? {} : { converted }),
  }
}

function usdOnlyTotals(converted?: ConvertedTotal | null): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [{ amount: 300, currency: 'USD' }],
    homogeneous: true,
    homogeneousCurrency: 'USD',
    nativeTotal: 300,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['USD'],
    ...(converted === undefined ? {} : { converted }),
  }
}

const COMPLETE: ConvertedTotal = {
  currency: 'BRL',
  amount: 14240,
  status: 'COMPLETE',
  appliedRates: [
    {
      from: 'USD',
      to: 'BRL',
      direction: 'DIRECT',
      rate: '5.2',
      rateDate: '2026-12-09',
      ageDays: 0,
      stale: false,
      actionableBlocked: false,
      source: 'MANUAL',
    },
  ],
  missing: [],
}

const MISSING: ConvertedTotal = {
  currency: 'BRL',
  amount: null,
  status: 'RATE_MISSING',
  appliedRates: [],
  missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-12-09', toDate: '2026-12-09' }],
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderOverview(totals: CurrencyTotals, archivedTotals: CurrencyTotals) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
      if (path === '/auth/csrf') return json({})
      if (path === '/accounts/overview') {
        return json({
          accounts: [
            account(1, 'Conta corrente', 'BRL', 8000),
            account(2, 'Conta nos EUA', 'USD', 1200),
            account(3, 'Poupança antiga', 'USD', 300, true),
          ],
          totals,
          archivedTotals,
        })
      }
      return json([])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The subtotal in a currency group's heading. */
function groupTotal(panel: HTMLElement, currency: 'BRL' | 'USD'): Element | null {
  return within(panel)
    .getByRole('group', { name: `Contas em ${currency}` })
    .querySelector('.accounts-group-total')
}

describe('AccountsPage converted balances', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the active balance converted, with the quotation used', async () => {
    renderOverview(mixedTotals(COMPLETE), usdOnlyTotals(MISSING))
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(within(panel).getByText('R$ 14.240,00')).toBeInTheDocument()
    expect(within(panel).getByText(/convertido à taxa 5,20 de 09\/12\/2026/)).toBeInTheDocument()
  })

  it('says a completely converted total once, after the currency groups', async () => {
    renderOverview(mixedTotals(COMPLETE), usdOnlyTotals(MISSING))
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(panel.textContent?.match(/14\.240,00/g)).toHaveLength(1)
    expect(panel.lastElementChild).toHaveTextContent(/Total estimado em BRL R\$\s14\.240,00/)
  })

  it.each([
    ['PARTIAL', { ...COMPLETE, amount: 7000, status: 'PARTIAL' as const }],
    ['RATE_MISSING', MISSING],
  ])('shows no converted figure when the converted total is %s', async (_status, converted) => {
    renderOverview(mixedTotals(converted), usdOnlyTotals(MISSING))
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(panel).not.toHaveTextContent(/Total estimado/)
    expect(panel).not.toHaveTextContent(/7\.000,00/)
  })

  it('keeps the archived panel on its own native amount and links to the quotations', async () => {
    renderOverview(mixedTotals(COMPLETE), usdOnlyTotals(MISSING))
    // The archived section is closed until asked for.
    await userEvent.click(await screen.findByRole('button', { name: 'Contas arquivadas (1)' }))
    const panel = await screen.findByRole('region', { name: 'Saldo das contas arquivadas' })
    expect(groupTotal(panel, 'USD')).toHaveTextContent(/^total US\$\s300,00$/)
    expect(within(panel).getByText(/Valor em USD, não em BRL/)).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: /Cadastrar cotações/ })).toHaveAttribute(
      'href',
      '/exchange-rates',
    )
    expect(within(panel).getByRole('note')).toHaveTextContent(/falta cotação de USD para BRL/)
    expect(within(panel).queryByText(/convertido à taxa/)).not.toBeInTheDocument()
  })

  it('keeps the native presentation when the overview has no converted block', async () => {
    renderOverview(mixedTotals(), usdOnlyTotals())
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(groupTotal(panel, 'BRL')).toHaveTextContent(/^total R\$\s8\.000,00$/)
    expect(groupTotal(panel, 'USD')).toHaveTextContent(/^total US\$\s1\.200,00$/)
    expect(within(panel).getByRole('note')).toHaveTextContent(/Sem total consolidado/)
    expect(within(panel).queryByRole('link')).not.toBeInTheDocument()
  })
})
