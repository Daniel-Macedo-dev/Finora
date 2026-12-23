import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ForecastPage from './ForecastPage'
import type { Forecast, ForecastCurrencySummary, ForecastEvent } from './types'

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

const USD_SUMMARY: ForecastCurrencySummary = {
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

  it('keeps each currency on its own tab with its own balance', async () => {
    renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, USD_SUMMARY] })

    // The base currency is on screen first; the other one waits behind its tab.
    const brl = await screen.findByRole('tabpanel')
    expect(screen.getByRole('tab', { name: 'BRL' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('note')).toHaveTextContent(/não converte entre moedas/)
    expect(brl).toHaveTextContent(/R\$\s*1\.500,00/)
    expect(brl).not.toHaveTextContent('US$')
    expect(screen.queryByText(/US\$\s*950,25/)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'USD' }))
    const dollars = screen.getByRole('tabpanel')
    expect(dollars).toHaveTextContent(/US\$\s*950,25/)
    expect(dollars).not.toHaveTextContent(/R\$\s*1\.500/)
    // The sections are titled directly under the page heading: the tab names the currency.
    expect(
      within(dollars).getByRole('heading', { name: 'Saldo projetado (USD)', level: 2 }),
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
    const status = screen.getByText(/sem conta, fora do saldo/i).closest('[role="status"]')
    expect(status).not.toBeNull()
    expect(status).toHaveTextContent(/entradas\s*R\$\s*500,00/)
    expect(status).toHaveTextContent(/saídas\s*R\$\s*120,00/)
  })

  it('writes the unassigned flows in a short line and leaves out a side that is zero', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, unassignedInflows: 0, unassignedOutflows: 359.7 }],
    })
    await screen.findByText(/Saldo hoje/)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent(/^Sem conta, fora do saldo: saídas\s*R\$\s*359,70$/)
    expect(status).not.toHaveTextContent('entradas')
    expect(status.querySelectorAll('.money')).toHaveLength(1)
    // The full sentence stays one hover away, with the currency named.
    expect(status).toHaveAttribute('title', expect.stringMatching(/Fluxos em BRL sem conta definida.*saídas R\$\s*359,70/))
  })

  it('shows no unassigned line when both sides are zero', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Saldo hoje/)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('puts the unassigned line and the currency note under the chart, not above it', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, unassignedOutflows: 20 }, { ...USD_SUMMARY }],
    })
    const chart = await screen.findByRole('img', { name: /Saldo projetado em BRL/ })
    const status = screen.getByRole('status')
    const note = screen.getByRole('note')
    expect(chart.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(status.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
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
      await userEvent.click(await screen.findByRole('tab', { name: 'USD' }))
      const dollars = screen.getByRole('tabpanel')
      const story = within(dollars).getByText(/o saldo projetado é/).closest('p')!
      expect(story.querySelector('.money')).toHaveTextContent(/^US\$\s*950,25$/)
      expect(within(dollars).getByRole('status').querySelector('.money')).toHaveTextContent(/^US\$/)
    })
  })

  it('month blocks name every figure once: a row per month, its cells labelled like the columns', async () => {
    renderForecast(BASE_FORECAST)
    const table = await screen.findByRole('table', { name: 'Resumo mensal em BRL' })
    const [head, month] = within(table).getAllByRole('row')
    const columns = within(head).getAllByRole('columnheader')
    expect(columns.map((column) => column.textContent)).toEqual(['Mês', 'Entradas', 'Saídas', 'Saldo ao fim'])
    expect(within(month).getByRole('rowheader')).toHaveTextContent('agosto de 2026')
    const cells = within(month).getAllByRole('cell')
    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual(['Entradas', 'Saídas', 'Saldo ao fim'])
    // The name beside each amount is generated by CSS, never a second copy in the text.
    expect(cells.map((cell) => cell.textContent?.replace(/\s/g, ' '))).toEqual([
      'R$ 3.000,00',
      'R$ 2.000,00',
      'R$ 2.500,00',
    ])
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

  it('says once, in a line, that the projection does not convert between currencies', async () => {
    renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, USD_SUMMARY] })
    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent('A previsão não converte entre moedas.')
    expect(screen.queryByText(/cotações/)).not.toBeInTheDocument()
    expect(screen.queryByText(/fontes determinísticas/)).not.toBeInTheDocument()
  })

  it('shows no tabs and no note for a single currency', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Saldo hoje/)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Previsão em BRL' })).toBeInTheDocument()
  })

  it('writes the negative-balance warning on one line, without the advice', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, lowestBalance: -350, firstNegativeDate: '2026-09-02' }],
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Saldo em BRL fica negativo em 02/09/2026.')
  })

  describe('events by month', () => {
    const base = BASE_FORECAST.events[0]
    function event(over: Partial<ForecastEvent>): ForecastEvent {
      return { ...base, ...over }
    }
    const weekly = (date: string, balanceAfter: number) =>
      event({
        date,
        description: 'Faxina semanal',
        amount: -100,
        balanceAfter,
        commitmentId: 7,
      })
    const EVENTS: ForecastEvent[] = [
      weekly('2026-08-03', 1400),
      weekly('2026-08-10', 1300),
      weekly('2026-08-17', 1200),
      weekly('2026-08-24', 1100),
      event({
        date: '2026-08-28',
        description: 'Fatura Cartão Roxo',
        amount: -800,
        source: 'CARD_INVOICE',
        commitmentId: null,
        invoiceId: 33,
        creditCardId: 20,
        balanceAfter: 300,
      }),
      weekly('2026-09-07', 200),
    ]

    it('puts the events under a heading for their month, with a count of rows', async () => {
      renderForecast({ ...BASE_FORECAST, events: EVENTS })
      const august = await screen.findByRole('heading', { name: /^Agosto de 2026/, level: 3 })
      const september = screen.getByRole('heading', { name: /^Setembro de 2026/, level: 3 })
      expect(august).toHaveTextContent('5 eventos')
      expect(september).toHaveTextContent('1 evento')
      expect(august.compareDocumentPosition(september) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // A count of rows is all the heading says: no amount belongs to it.
      expect(august).not.toHaveTextContent('R$')
      // The list under a heading is named by it.
      expect(screen.getByRole('list', { name: /Agosto de 2026/ })).toBeInTheDocument()
    })

    it('collapses a repeated recurring event into one row that opens', async () => {
      renderForecast({ ...BASE_FORECAST, events: EVENTS })
      const toggle = await screen.findByRole('button', {
        name: /^Faxina semanal ×4, 4 ocorrências, 03\/08 – 24\/08$/,
      })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(toggle).toHaveTextContent('×4')
      // The four August occurrences are one row; September's lone one stays a row.
      expect(screen.queryByRole('list', { name: /^Faxina semanal: ocorrências/ })).not.toBeInTheDocument()
      expect(screen.getAllByText('Faxina semanal')).toHaveLength(2)
      // The row shows the amount of one occurrence, never a sum.
      const row = toggle.closest('.forecast-event')!
      expect(row).toHaveTextContent(/-R\$\s*100,00\s*cada/)
      expect(row).not.toHaveTextContent(/400,00/)

      await userEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      const list = screen.getByRole('list', { name: 'Faxina semanal: ocorrências, 03/08 – 24/08' })
      expect(toggle).toHaveAttribute('aria-controls', list.id)
      const rows = within(list).getAllByRole('listitem')
      expect(rows).toHaveLength(4)
      expect(rows[0]).toHaveTextContent('03/08')
      expect(rows[0].querySelector('.forecast-event-balance .money')).toHaveTextContent(
        /^R\$\s*1\.400,00$/,
      )
      expect(within(rows[3]).getByRole('link', { name: 'Faxina semanal' })).toHaveAttribute(
        'href',
        '/commitments',
      )

      await userEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('list', { name: /^Faxina semanal: ocorrências/ })).not.toBeInTheDocument()
    })

    it('opens a series with the keyboard', async () => {
      renderForecast({ ...BASE_FORECAST, events: EVENTS })
      const toggle = await screen.findByRole('button', { name: /^Faxina semanal/ })
      toggle.focus()
      await userEvent.keyboard('{Enter}')
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await userEvent.keyboard(' ')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
    })

    it('keeps a single event as a plain titled row that is still a link', async () => {
      renderForecast({ ...BASE_FORECAST, events: EVENTS })
      const invoice = await screen.findByRole('link', { name: 'Fatura Cartão Roxo' })
      expect(invoice).toHaveAttribute('href', '/credit-cards/20/invoices/33')
      expect(screen.queryByRole('button', { name: /Fatura Cartão Roxo/ })).not.toBeInTheDocument()
    })
  })

  describe('currency tabs', () => {
    const NEGATIVE_USD: ForecastCurrencySummary = {
      ...USD_SUMMARY,
      lowestBalance: -40,
      firstNegativeDate: '2026-09-03',
    }

    it('is a tablist with the base currency selected and one panel it controls', async () => {
      renderForecast({ ...BASE_FORECAST, byCurrency: [USD_SUMMARY, BRL_SUMMARY] })
      const tablist = await screen.findByRole('tablist', { name: 'Moeda da previsão' })
      const tabs = within(tablist).getAllByRole('tab')
      expect(tabs.map((tab) => tab.textContent)).toEqual(['USD', 'BRL'])

      // BRL is the base currency, so it is selected although USD came first.
      const brl = screen.getByRole('tab', { name: 'BRL' })
      expect(brl).toHaveAttribute('aria-selected', 'true')
      expect(brl).toHaveAttribute('tabindex', '0')
      expect(screen.getByRole('tab', { name: 'USD' })).toHaveAttribute('tabindex', '-1')

      const panel = screen.getByRole('tabpanel')
      expect(brl).toHaveAttribute('aria-controls', panel.id)
      expect(panel).toHaveAttribute('aria-labelledby', brl.id)
      expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    })

    it('moves between tabs with the arrow keys, Home and End, and selects as it goes', async () => {
      renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, USD_SUMMARY] })
      const brl = await screen.findByRole('tab', { name: 'BRL' })
      brl.focus()

      await userEvent.keyboard('{ArrowRight}')
      const usd = screen.getByRole('tab', { name: 'USD' })
      expect(usd).toHaveFocus()
      expect(usd).toHaveAttribute('aria-selected', 'true')
      expect(usd).toHaveAttribute('tabindex', '0')
      expect(brl).toHaveAttribute('aria-selected', 'false')
      expect(brl).toHaveAttribute('tabindex', '-1')
      expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', usd.id)
      expect(screen.getByRole('tabpanel')).toHaveTextContent(/US\$\s*950,25/)

      // Past the last tab it wraps to the first, and the other way round.
      await userEvent.keyboard('{ArrowRight}')
      expect(brl).toHaveFocus()
      await userEvent.keyboard('{ArrowLeft}')
      expect(usd).toHaveFocus()

      await userEvent.keyboard('{Home}')
      expect(brl).toHaveFocus()
      expect(brl).toHaveAttribute('aria-selected', 'true')
      await userEvent.keyboard('{End}')
      expect(usd).toHaveFocus()
      expect(usd).toHaveAttribute('aria-selected', 'true')
    })

    it('leaves the tab list for the panel with Tab, and keeps a single stop in the tablist', async () => {
      renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, USD_SUMMARY] })
      const brl = await screen.findByRole('tab', { name: 'BRL' })
      await userEvent.tab()
      // The first stops are the horizon buttons and the account filter; walk to the tab.
      for (let step = 0; step < 8 && document.activeElement !== brl; step++) {
        await userEvent.tab()
      }
      expect(brl).toHaveFocus()
      await userEvent.tab()
      expect(screen.getByRole('tabpanel')).toHaveFocus()
    })

    it('says in the tab itself that a currency goes negative, since its warning is out of sight', async () => {
      renderForecast({ ...BASE_FORECAST, byCurrency: [BRL_SUMMARY, NEGATIVE_USD] })
      const usd = await screen.findByRole('tab', { name: /^USD/ })
      expect(usd).toHaveAccessibleName('USD, saldo negativo previsto')
      expect(screen.getByRole('tab', { name: 'BRL' })).toBeInTheDocument()
      // The warning itself shows when that tab is opened.
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      await userEvent.click(usd)
      expect(screen.getByRole('alert')).toHaveTextContent('Saldo em USD fica negativo em 03/09/2026.')
    })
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
    // The width floor never exceeds the row: a narrow cell shrinks it instead of overflowing.
    expect(rule).toContain('min-width: min(var(--target-min), 100%)')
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

  it('moves nothing by itself: every transition sits behind the reduced-motion gate', async () => {
    const css = await loadCss()
    const gates = [...css.matchAll(/@media \(prefers-reduced-motion: no-preference\)/g)].map(
      (match) => match.index ?? 0,
    )
    for (const use of css.matchAll(/transition:|animation:/g)) {
      expect(gates.some((gate) => gate < (use.index ?? 0))).toBe(true)
    }
    // And each of those sits inside such a block (the sheet closes it before the next rule).
    const motionBlocks = [...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g)]
    const inside = motionBlocks.reduce(
      (sum, block) => sum + (block[0].match(/transition:|animation:/g)?.length ?? 0),
      0,
    )
    expect(inside).toBe((css.match(/transition:|animation:/g) ?? []).length)
  })

  it('keeps every interactive rule at a 44px target: a height floor and no zero width floor', async () => {
    const css = await loadCss()
    const rules: Record<string, boolean> = {
      '.forecast-event-link': true,
      '.forecast-tab': true,
      '.forecast-horizons .forecast-horizon': true,
      // Full-width block: its width is the row, so only the height floor applies.
      '.forecast-series-toggle': false,
    }
    for (const [selector, needsWidth] of Object.entries(rules)) {
      const rule = css.slice(css.indexOf(`${selector} {`)).match(/\{[^}]*\}/)?.[0] ?? ''
      expect(rule, selector).toContain('min-height: var(--target-min)')
      if (needsWidth) expect(rule, selector).not.toMatch(/min-width:\s*0\s*;/)
      if (needsWidth) expect(rule, selector).toMatch(/min-width:\s*(min\()?var\(--target-min\)/)
    }
  })

  it('gives the currency tabs and the series toggle a 44px target', async () => {
    const css = await loadCss()
    const tab = css.match(/\.forecast-tab\s*\{[^}]*\}/)?.[0] ?? ''
    expect(tab).toContain('min-height: var(--target-min)')
    expect(tab).toContain('min-width: var(--target-min)')
    const toggle = css.match(/\.forecast-series-toggle\s*\{[^}]*\}/)?.[0] ?? ''
    expect(toggle).toContain('min-height: var(--target-min)')
  })

  it('pins the month headings while their rows scroll, under the top bar on a phone', async () => {
    const css = await loadCss()
    const heading = css.match(/\.forecast-month-heading\s*\{[^}]*\}/)?.[0] ?? ''
    expect(heading).toContain('position: sticky')
    expect(heading).toContain('top: var(--topbar-height)')
    expect(css).toMatch(/@media \(min-width: 900px\)\s*\{\s*\.forecast-month-heading\s*\{\s*top: 0;/)
  })

  it('underlines an event title only on hover or keyboard focus', async () => {
    const css = await loadCss()
    const rest = css.match(/\.forecast-event-link\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rest).toContain('text-decoration: none')
    const active = css.match(/\.forecast-event-link:hover,\s*\.forecast-event-link:focus-visible\s*\{[^}]*\}/)?.[0]
    expect(active).toContain('text-decoration: underline')
  })

  it('lets the unassigned line wrap on a phone and keeps it to one line from 640px', async () => {
    const css = await loadCss()
    const base = css.match(/\.forecast-unassigned-text\s*\{[^}]*\}/)?.[0] ?? ''
    expect(base).not.toContain('white-space: nowrap')
    expect(base).not.toContain('text-overflow')
    // One line only where the column is also wide for the text.
    const wide =
      css.match(
        /@media \(min-width: 640px\) \{\s*@container forecast-side \(min-width: 30rem\) \{\s*\.forecast-unassigned-text\s*\{[^}]*\}/,
      )?.[0] ?? ''
    expect(wide).toContain('white-space: nowrap')
    expect(wide).toContain('text-overflow: ellipsis')
  })

  it('wraps the currency tabs instead of overflowing, and keeps focus clear of the sticky heading', async () => {
    const css = await loadCss()
    expect(css.match(/\.forecast-tabs\s*\{[^}]*\}/)?.[0] ?? '').toContain('flex-wrap: wrap')
    const margin = 'scroll-margin-top: calc(var(--topbar-height) + var(--target-min) + var(--space-md))'
    expect(css.match(/\.forecast-event-link\s*\{[^}]*\}/)?.[0] ?? '').toContain(margin)
    expect(css.match(/\.forecast-series-toggle\s*\{[^}]*\}/)?.[0] ?? '').toContain(margin)
    expect(css).toMatch(
      /@media \(min-width: 900px\) \{\s*\.forecast-event-link,\s*\.forecast-series-toggle \{\s*scroll-margin-top: calc\(var\(--target-min\) \+ var\(--space-md\)\)/,
    )
  })

  it('scales the balance down and tightens the header on a phone so the chart is on the first screen', async () => {
    const css = await loadCss()
    const phone = css.match(/@media \(max-width: 639\.98px\) \{\s*\.forecast-balance \{[^}]*\}/)?.[0] ?? ''
    expect(phone).toContain('font-size: calc(var(--fs-display) * 0.72)')
    expect(css).toMatch(/@media \(max-width: 639\.98px\) \{\s*\.forecast-page \.page-header \{\s*margin-bottom: var\(--space-md\)/)
  })

  it('keeps every event row to one meta line: no wrapping, an ellipsis instead', async () => {
    const css = await loadCss()
    const meta = css.match(/\.forecast-event-meta\s*\{[^}]*\}/)?.[0] ?? ''
    expect(meta).toContain('white-space: nowrap')
    expect(meta).toContain('text-overflow: ellipsis')
  })

  it('sets the amounts and balances of the events in tabular numerals', async () => {
    const css = await loadCss()
    for (const selector of ['\\.forecast-event-amount', '\\.forecast-event-balance']) {
      const rule = css.match(new RegExp(`${selector}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule).toContain('tabular-nums')
    }
  })
})
