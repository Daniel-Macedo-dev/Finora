import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ForecastPage from './ForecastPage'
import type { Forecast, ForecastCurrencySummary } from './types'

const BRL_SUMMARY: ForecastCurrencySummary = {
  currency: 'BRL',
  openingBalance: 1500,
  income: 3000,
  accountExpenses: 1200,
  invoiceOutflows: 800,
  closingBalance: 2500,
  lowestBalance: 700,
  lowestBalanceDate: '2026-08-05',
  firstNegativeDate: null,
  unassignedInflows: 0,
  unassignedOutflows: 0,
  assignedEventCount: 2,
  months: [{ month: '2026-08', inflows: 3000, outflows: 2000, net: 1000, endBalance: 2500 }],
}

const BASE_FORECAST: Forecast = {
  from: '2026-07-14',
  to: '2026-10-12',
  accountId: null,
  baseCurrency: 'BRL',
  currency: 'BRL',
  openingBalance: 1500,
  projectedIncome: 3000,
  projectedAccountExpenses: 1200,
  projectedInvoiceOutflows: 800,
  closingBalance: 2500,
  lowestBalance: 700,
  lowestBalanceDate: '2026-08-05',
  firstNegativeDate: null,
  unassignedInflows: 0,
  unassignedOutflows: 0,
  byCurrency: [BRL_SUMMARY],
  events: [
    {
      date: '2026-08-01',
      description: 'Salário',
      amount: 3000,
      currency: 'BRL',
      source: 'RECURRING_ACCOUNT_OCCURRENCE',
      accountId: 10,
      accountName: 'Conta Principal',
      unassigned: false,
      commitmentId: 5,
      transactionId: null,
      invoiceId: null,
      creditCardId: null,
      balanceAfter: 4500,
    },
    {
      date: '2026-08-10',
      description: 'Fatura Cartão Roxo',
      amount: -800,
      currency: 'BRL',
      source: 'CARD_INVOICE',
      accountId: 10,
      accountName: 'Conta Principal',
      unassigned: false,
      commitmentId: null,
      transactionId: null,
      invoiceId: 33,
      creditCardId: 20,
      balanceAfter: 3700,
    },
  ],
  months: [
    { month: '2026-08', inflows: 3000, outflows: 2000, net: 1000, endBalance: 2500 },
  ],
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderForecast(forecast: Forecast) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/forecast')) {
        return jsonResponse(forecast)
      }
      if (url.includes('/accounts')) {
        return jsonResponse([])
      }
      return jsonResponse([])
    }),
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ForecastPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ForecastPage', () => {
  it('shows today, the lowest projected balance and the flows behind it, each as the API sent it', async () => {
    renderForecast(BASE_FORECAST)
    expect(await screen.findByText(/Saldo hoje/)).toBeInTheDocument()
    expect(screen.getByText(/Menor saldo projetado/)).toBeInTheDocument()
    expect(screen.getByText('Menor saldo projetado').closest('div')).toHaveTextContent(/R\$\s*700,00/)
    expect(screen.getByText('Entradas projetadas').closest('div')).toHaveTextContent(/R\$\s*3\.000,00/)
    // Account expenses (1200) and invoice outflows (800) stay apart: the page
    // adds nothing up, it shows what the API calculated.
    expect(screen.getByText('Saídas em conta').closest('div')).toHaveTextContent(/R\$\s*1\.200,00/)
    expect(screen.getByText('Faturas de cartão no vencimento').closest('div')).toHaveTextContent(
      /R\$\s*800,00/,
    )
  })

  it('keeps each currency in its own section with its own balance', async () => {
    const usd: ForecastCurrencySummary = {
      ...BRL_SUMMARY,
      currency: 'USD',
      openingBalance: 950.25,
      income: 0,
      accountExpenses: 0,
      invoiceOutflows: 0,
      closingBalance: 950.25,
      lowestBalance: 950.25,
      months: [],
    }
    renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, usd] })

    expect(await screen.findByRole('heading', { name: 'BRL — Real brasileiro' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'USD — Dólar americano' })).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/não são somados entre moedas/)

    const brl = screen.getByRole('region', { name: 'Previsão em BRL' })
    const dollars = screen.getByRole('region', { name: 'Previsão em USD' })
    expect(brl).toHaveTextContent(/R\$\s*1\.500,00/)
    expect(brl).not.toHaveTextContent('US$')
    expect(dollars).toHaveTextContent(/US\$\s*950,25/)
    expect(dollars).not.toHaveTextContent(/R\$\s*1\.500/)
    // Under a currency heading the section titles are one level deeper.
    expect(
      within(dollars).getByRole('heading', { name: 'Saldo projetado (USD)', level: 3 }),
    ).toBeInTheDocument()
  })

  it('titles the sections directly under the page heading when there is one currency', async () => {
    renderForecast(BASE_FORECAST)
    expect(
      await screen.findByRole('heading', { name: 'Saldo projetado (BRL)', level: 2 }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Resumo mensal (BRL)', level: 2 })).toBeInTheDocument()
  })

  it('lets the person choose the horizon and says which one is on', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Saldo hoje/)
    expect(screen.getByRole('button', { name: '90 dias' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '30 dias' }))
    expect(screen.getByRole('button', { name: '30 dias' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '90 dias' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('gives income an explicit plus sign next to its amount', async () => {
    renderForecast(BASE_FORECAST)
    const salary = (await screen.findByText('Salário')).closest('li')!
    expect(salary).toHaveTextContent(/\+\s*R\$\s*3\.000,00/)
    const invoice = screen.getByRole('link', { name: 'Fatura Cartão Roxo' }).closest('li')!
    expect(invoice).toHaveTextContent(/-R\$\s*800,00/)
    expect(invoice).not.toHaveTextContent('+')
  })

  it('does not warn when the balance never goes negative', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Saldo hoje/)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('warns about the first projected negative-balance date', async () => {
    renderForecast({
      ...BASE_FORECAST,
      lowestBalance: -350,
      firstNegativeDate: '2026-09-02',
      byCurrency: [{ ...BRL_SUMMARY, lowestBalance: -350, firstNegativeDate: '2026-09-02' }],
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/negativo em/i)
    expect(alert).toHaveTextContent('02/09/2026')
  })

  it('discloses unassigned flows separately from the balance', async () => {
    renderForecast({
      ...BASE_FORECAST,
      unassignedInflows: 500,
      unassignedOutflows: 120,
      byCurrency: [{ ...BRL_SUMMARY, unassignedInflows: 500, unassignedOutflows: 120 }],
    })
    await screen.findByText(/Saldo hoje/)
    const status = screen.getByText(/fluxos em BRL sem conta definida/i).closest('[role="status"]')
    expect(status).not.toBeNull()
    expect(status).toHaveTextContent(/500,00/)
    expect(status).toHaveTextContent(/120,00/)
  })

  describe('amounts written inside a sentence use the shared Money element', () => {
    it('the projected balance at the end of the horizon', async () => {
      renderForecast(BASE_FORECAST)
      const story = (await screen.findByText(/o saldo projetado é/)).closest('p')!
      expect(story.querySelector('.money')).toHaveTextContent(/^R\$\s*2\.500,00$/)
    })

    it('the unassigned flows, one element per amount, in the currency of the section', async () => {
      renderForecast({
        ...BASE_FORECAST,
        byCurrency: [{ ...BRL_SUMMARY, unassignedInflows: 500, unassignedOutflows: 120 }],
      })
      await screen.findByText(/Saldo hoje/)
      const status = screen.getByRole('status')
      const amounts = [...status.querySelectorAll('.money')].map((el) => el.textContent)
      expect(amounts).toHaveLength(2)
      expect(amounts[0]).toMatch(/^R\$\s*500,00$/)
      expect(amounts[1]).toMatch(/^R\$\s*120,00$/)
    })

    it('the balance after each event', async () => {
      renderForecast(BASE_FORECAST)
      const salary = (await screen.findByText('Salário')).closest('li')!
      const balance = salary.querySelector('.forecast-event-balance .money')
      expect(balance).toHaveTextContent(/^R\$\s*4\.500,00$/)
    })

    it('the balance that stays when there is nothing to plot', async () => {
      renderForecast({
        ...BASE_FORECAST,
        events: [],
        months: [],
        byCurrency: [{ ...BRL_SUMMARY, months: [] }],
      })
      const note = (await screen.findByText(/Sem eventos projetados no horizonte/)).closest('p')!
      expect(note.querySelector('.money')).toHaveTextContent(/^R\$\s*1\.500,00$/)
    })

    it('keeps the foreign currency symbol on a USD section', async () => {
      const usd: ForecastCurrencySummary = {
        ...BRL_SUMMARY,
        currency: 'USD',
        closingBalance: 950.25,
        unassignedInflows: 10,
        months: [],
      }
      renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, usd] })
      const dollars = await screen.findByRole('region', { name: 'Previsão em USD' })
      const story = within(dollars).getByText(/o saldo projetado é/).closest('p')!
      expect(story.querySelector('.money')).toHaveTextContent(/^US\$\s*950,25$/)
      expect(within(dollars).getByRole('status').querySelector('.money')).toHaveTextContent(/^US\$/)
    })
  })

  it('labels each event with its deterministic source', async () => {
    renderForecast(BASE_FORECAST)
    expect(await screen.findByText(/Recorrente projetado/)).toBeInTheDocument()
    expect(screen.getByText(/Fatura de cartão(?! no vencimento)/)).toBeInTheDocument()
  })

  it('links invoice events to the invoice detail page', async () => {
    renderForecast(BASE_FORECAST)
    const link = await screen.findByRole('link', { name: 'Fatura Cartão Roxo' })
    expect(link).toHaveAttribute('href', '/credit-cards/20/invoices/33')
  })

  it('shows an empty state when there are no projected events', async () => {
    renderForecast({
      ...BASE_FORECAST,
      events: [],
      months: [],
      closingBalance: 1500,
      lowestBalance: 1500,
      byCurrency: [{ ...BRL_SUMMARY, closingBalance: 1500, lowestBalance: 1500, months: [] }],
    })
    expect(await screen.findByText('Nenhum evento no horizonte')).toBeInTheDocument()
    // The empty state names the next step and offers it.
    expect(screen.getByRole('link', { name: 'Cadastrar recorrente' })).toHaveAttribute(
      'href',
      '/commitments',
    )
  })
})

/* ---------- the stylesheet keeps its promises to the design tokens ---------- */

describe('forecast.css', () => {
  // Vitest hands back an empty string for `.css?raw`, so the sheet is read from disk.
  async function loadCss(): Promise<string> {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'forecast.css'), 'utf8')
    expect(css.length).toBeGreaterThan(1000)
    return css
  }

  it('uses tokens only: no raw colours, no pixel font sizes or radii, no undefined tokens', async () => {
    const css = await loadCss()
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    expect(css.match(/font-size:\s*[\d.]+px/g) ?? []).toEqual([])
    expect(css.match(/border-radius:\s*[\d.]+px/g) ?? []).toEqual([])
    expect(css).not.toMatch(/--border-subtle|--text-(xs|sm|md|lg|xl)\b|--space-[1-7]\b/)
  })

  it('makes the links of the event list a real 44px target', async () => {
    const css = await loadCss()
    const rule = css.match(/\.forecast-event-link\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rule).toContain('min-height: var(--target-min)')
  })

  it('draws the chart in only when the person has not asked for reduced motion', async () => {
    const css = await loadCss()
    const gate = css.indexOf('@media (prefers-reduced-motion: no-preference)')
    expect(gate).toBeGreaterThan(-1)
    expect(css.indexOf('@keyframes')).toBeGreaterThan(gate)
    expect(css.indexOf('animation:')).toBeGreaterThan(gate)
    // Nothing animates before the gate.
    expect(css.slice(0, gate)).not.toMatch(/animation|transition/)
  })
})
