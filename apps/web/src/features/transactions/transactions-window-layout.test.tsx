import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'
import type { CurrencyCode } from '../../lib/money'

/**
 * In the app window the month's sums and count sit in a column beside the
 * entries. The placing is the stylesheet's (see the CSS contract test); this is
 * what the person can do and read with that arrangement.
 */

function totals(amount: number, currency: CurrencyCode) {
  return { baseCurrency: 'BRL', byCurrency: [{ amount, currency }] }
}

const DASHBOARD = {
  baseCurrency: 'BRL',
  income: totals(3000, 'BRL'),
  expense: totals(1250, 'BRL'),
  monthResult: totals(1750, 'BRL'),
}

const ROW: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 10,
  currency: 'BRL',
  description: 'Padaria',
  date: '2026-12-02',
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
  account: null,
  paymentMethod: null,
  legacyCredit: false,
  financiallyActive: true,
  legacyConversionStatus: null,
  generatedCardPurchaseId: null,
  wishlistItemId: null,
  notes: null,
  version: 1,
}

function renderPage(rows: Transaction[] = [ROW], totalElements = 21) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/dashboard')
        ? DASHBOARD
        : url.includes('/transactions')
          ? {
              content: rows,
              page: 0,
              size: 20,
              totalElements: rows.length ? totalElements : 0,
              totalPages: rows.length ? Math.ceil(totalElements / 20) : 0,
            }
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('transações na janela do aplicativo', () => {
  it('o Tab vai das ações ao mês, aos filtros, ao menu da linha e à paginação, sem parar na coluna', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('region', { name: 'Resumo do mês' })

    // These two toggles exist only for narrow screens: the stylesheet takes
    // them out in the window, and jsdom loads no stylesheet.
    const narrowOnly: Element[] = [
      screen.getByRole('button', { name: 'Filtros' }),
      screen.getByRole('button', { name: /^Saldo em BRL/ }),
    ]
    const stops = [
      screen.getByRole('link', { name: 'Importar extrato' }),
      screen.getByRole('button', { name: 'Nova transação' }),
      screen.getByRole('button', { name: 'Mês anterior' }),
      screen.getByRole('button', { name: 'Próximo mês' }),
      screen.getByRole('searchbox', { name: 'Buscar por descrição' }),
      screen.getByRole('combobox', { name: 'Filtrar por tipo' }),
      screen.getByRole('combobox', { name: 'Filtrar por categoria' }),
      screen.getByRole('button', { name: 'Ações de Padaria' }),
      screen.getByRole('button', { name: 'Próxima' }),
    ]
    for (const stop of stops) {
      await user.tab()
      while (narrowOnly.includes(document.activeElement as Element)) await user.tab()
      expect(document.activeElement).toBe(stop)
    }
    // The column can scroll, and a scroller must not turn into a Tab stop.
    expect(screen.getByText('1 de 21 transações').parentElement).toHaveAttribute('tabindex', '-1')
  })

  it('Enter abre o menu da linha, Esc fecha e o foco volta ao botão', async () => {
    const user = userEvent.setup()
    renderPage()
    const button = await screen.findByRole('button', { name: 'Ações de Padaria' })

    button.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('filtrando, as somas saem e a contagem fica', async () => {
    const user = userEvent.setup()
    renderPage([ROW], 1)
    await screen.findByRole('region', { name: 'Resumo do mês' })

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por tipo' }), 'EXPENSE')

    expect(await screen.findByText('1 transação')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
  })

  it('mês sem lançamentos mostra só o convite, sem somas nem contagem', async () => {
    renderPage([])

    expect(await screen.findByRole('button', { name: /^Começar / })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Transações do mês' })).toBeNull()
    expect(screen.queryByText(/transaç(ão|ões)$/)).toBeNull()
  })
})
