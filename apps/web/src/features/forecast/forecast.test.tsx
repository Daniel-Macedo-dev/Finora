import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cssRules, declaredValue } from '../../components/cascadeForTests'
import ForecastPage from './ForecastPage'
import type { Forecast, ForecastCurrencySummary, ForecastEvent } from './types'
import type { Account } from '../shared/types'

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

/** What the accounts list answers: a list, nothing yet, or an error. */
type AccountsAnswer = Account[] | 'pending' | 'failed'

function renderForecast(forecast: Forecast, accounts: AccountsAnswer = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/forecast')) {
        return jsonResponse(forecast)
      }
      if (url.includes('/accounts')) {
        if (accounts === 'pending') return new Promise<Response>(() => {})
        if (accounts === 'failed') return new Response('{}', { status: 500 })
        return jsonResponse(accounts)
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

/** The text an element shows: what is there only for a screen reader is left out. */
function seenText(element: Element): string {
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll('.visually-hidden').forEach((hidden) => hidden.remove())
  return copy.textContent ?? ''
}

function expectHiddenWord(element: Element) {
  expect(element).toHaveTextContent('provisório')
  expect(seenText(element)).not.toContain('provisório')
}

describe('ForecastPage', () => {
  it('answers in one sentence with the lowest balance and its date, then the flows behind it', async () => {
    renderForecast(BASE_FORECAST)
    const answer = (await screen.findByText(/Menor saldo/)).closest('p')!
    expect(answer).toHaveTextContent(
      /^Menor saldo R\$\s*700,00 em 05\/08\/2026 hoje R\$\s*1\.500,00 em 12\/10\/2026 R\$\s*2\.500,00$/,
    )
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
    // The months are the ledger's headings, with no separate monthly table.
    expect(screen.getByRole('heading', { name: /^Agosto de 2026/, level: 3 })).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('lets the person choose the horizon and says which one is on', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Menor saldo/)
    expect(screen.getByRole('button', { name: '90 dias' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '30 dias' }))
    expect(screen.getByRole('button', { name: '30 dias' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '90 dias' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('says in one short line under the title that this is a projection, not a promise', async () => {
    renderForecast(BASE_FORECAST)
    expect(await screen.findByText('Projeção, não garantia de saldo.')).toHaveClass('page-description')
    expect(screen.queryByText(/Movimentação futura/)).not.toBeInTheDocument()
  })

  it('outlines the group of horizons, not each button, and fills only the chosen one', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Menor saldo/)
    const rules = [...cssRules('index.css'), ...cssRules('features/forecast/forecast.css')]
    const group = screen.getByRole('group', { name: 'Horizonte da previsão' })
    expect(declaredValue(group, 'border-color', rules)).toBe('var(--control-border)')
    for (const button of within(group).getAllByRole('button')) {
      expect(declaredValue(button, 'border-color', rules), button.textContent!).toBe('transparent')
    }
    const chosen = within(group).getByRole('button', { name: '90 dias', pressed: true })
    expect(declaredValue(chosen, 'background', rules)).toBe('var(--bg-inset)')
    expect(declaredValue(chosen, 'font-weight', rules)).toBe('600')
    const other = within(group).getByRole('button', { name: '30 dias', pressed: false })
    expect(declaredValue(other, 'background', rules)).toBe('transparent')
    // Hover and the keyboard ring stay the shared ones: nothing here removes them.
    const sheet = cssRules('features/forecast/forecast.css')
    const removed = sheet.filter(
      (rule) =>
        rule.selectors.some((selector) => selector.includes('.forecast-horizon')) &&
        rule.declarations.some(([name, value]) => name === 'outline' && /^(none|0)\b/.test(value)),
    )
    expect(removed).toEqual([])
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
    await screen.findByText(/Menor saldo/)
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
    await screen.findByText(/Menor saldo/)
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
    await screen.findByText(/Menor saldo/)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent(/^Sem conta, fora do saldo: saídas\s*R\$\s*359,70$/)
    expect(status).not.toHaveTextContent('entradas')
    expect(status.querySelectorAll('.money')).toHaveLength(1)
    // The full sentence stays one hover away, with the currency named.
    expect(status).toHaveAttribute('title', expect.stringMatching(/Fluxos em BRL sem conta definida.*saídas R\$\s*359,70/))
  })

  it('shows no unassigned line when both sides are zero', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Menor saldo/)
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
      await screen.findByText(/Menor saldo/)
      const end = document.querySelector('.forecast-answer-end')!
      expect(end.querySelector('.money')).toHaveTextContent(/^R\$\s*2\.500,00$/)
    })

    it('the unassigned flows, one element per amount, in the currency of the section', async () => {
      renderForecast({
        ...BASE_FORECAST,
        byCurrency: [{ ...BRL_SUMMARY, unassignedInflows: 500, unassignedOutflows: 120 }],
      })
      await screen.findByText(/Menor saldo/)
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
      const end = dollars.querySelector('.forecast-answer-end')!
      expect(end.querySelector('.money')).toHaveTextContent(/^US\$\s*950,25$/)
      // The currency has no entry of its own, so its empty state is a second status.
      const unassigned = within(dollars).getByText(/Sem conta, fora do saldo/).closest('[role="status"]')!
      expect(unassigned.querySelector('.money')).toHaveTextContent(/^US\$/)
    })
  })

  it('writes the month figures the API sent in its heading, each named once', async () => {
    renderForecast(BASE_FORECAST)
    const month = (await screen.findByRole('heading', { name: /^Agosto de 2026/ })).parentElement!
    const figures = [...month.querySelectorAll('.forecast-month-figure')]
    expect(figures.map((figure) => figure.textContent?.replace(/\s/g, ' '))).toEqual([
      'entradas R$ 3.000,00',
      'saídas R$ 2.000,00',
      'saldo ao fim R$ 2.500,00',
    ])
  })

  it('keeps the heading of a month with figures and no entry, without pinning it', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [
        {
          ...BRL_SUMMARY,
          months: [...BRL_SUMMARY.months, { month: '2026-09', inflows: 0, outflows: 0, net: 0, endBalance: 2500 }],
        },
      ],
    })
    const september = (await screen.findByRole('heading', { name: 'Setembro de 2026' })).parentElement!
    expect(september).toHaveTextContent(/saldo ao fim\s*R\$\s*2\.500,00/)
    expect(september).toHaveAttribute('data-bare')
    expect(september.nextElementSibling).toBeNull()
  })

  it('goes to the month of the point picked on the chart and leaves the focus on its heading', async () => {
    renderForecast(BASE_FORECAST)
    const chart = await screen.findByRole('img', { name: /Saldo projetado em BRL/ })
    // jsdom draws no plot: the tooltip the chart would show is put in by hand.
    const tooltip = document.createElement('div')
    tooltip.className = 'balance-tooltip'
    tooltip.dataset.date = '2026-08-10'
    chart.append(tooltip)
    await userEvent.click(chart)
    expect(screen.getByRole('heading', { name: /^Agosto de 2026/ })).toHaveFocus()
  })

  it('says a negative balance in words and in the negative colour, in the answer, the month and the row', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [
        {
          ...BRL_SUMMARY,
          lowestBalance: -350,
          months: [{ ...BRL_SUMMARY.months[0], endBalance: -350 }],
        },
      ],
      events: [{ ...BASE_FORECAST.events[1], balanceAfter: -350 }],
    })
    const answer = (await screen.findByText(/Menor saldo/)).closest('p')!
    expect(answer).toHaveTextContent(/Menor saldo negativo -R\$\s*350,00/)
    expect(answer.querySelector('.forecast-negative')).toHaveTextContent(/negativo/)
    const row = screen.getByRole('link', { name: 'Fatura Cartão Roxo' }).closest('li')!
    expect(row.querySelector('.forecast-event-balance')).toHaveClass('forecast-negative')
    expect(row.querySelector('.forecast-event-balance')).toHaveTextContent(/saldo -R\$\s*350,00\s*negativo/)
    const month = screen.getByRole('heading', { name: /^Agosto de 2026/ }).parentElement!
    expect(month.querySelector('[data-col="end"]')).toHaveTextContent(/-R\$\s*350,00\s*negativo/)
  })

  it('counts the rows of a month and, apart, the late ones listed above that its sums include', async () => {
    const [salary, invoice] = BASE_FORECAST.events
    const late = (date: string): ForecastEvent => ({ ...invoice, date, dueDate: '2026-07-05', dueStatus: 'LATE' })
    const month = (name: string) => ({ month: name, inflows: 0, outflows: 0, net: 0, endBalance: 2500 })
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [
        {
          ...BRL_SUMMARY,
          months: ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map(month),
        },
      ],
      events: [
        late('2026-08-01'),
        late('2026-09-01'),
        late('2026-09-02'),
        late('2026-10-01'),
        late('2026-11-01'),
        late('2026-11-02'),
        { ...salary, date: '2026-08-05' },
        { ...salary, date: '2026-09-05' },
      ],
    })
    const heading = (name: string) => screen.getByRole('heading', { level: 3, name })
    await screen.findByRole('heading', { name: /^Agosto de 2026/ })
    expect(heading('Agosto de 2026 1 evento, mais 1 atrasada acima')).toBeInTheDocument()
    expect(heading('Setembro de 2026 1 evento, mais 2 atrasadas acima')).toBeInTheDocument()
    // A month whose only entries are late has no rows of its own to count.
    expect(heading('Outubro de 2026 1 atrasada acima')).toBeInTheDocument()
    expect(heading('Novembro de 2026 2 atrasadas acima')).toBeInTheDocument()
    expect(heading('Dezembro de 2026')).toBeInTheDocument()
  })

  it('words the late rows of a month as entries when one of them is money coming in', async () => {
    const [salary, invoice] = BASE_FORECAST.events
    const late = (event: ForecastEvent, date: string): ForecastEvent => ({
      ...event,
      date,
      dueDate: '2026-07-05',
      dueStatus: 'LATE',
    })
    const month = (name: string) => ({ month: name, inflows: 0, outflows: 0, net: 0, endBalance: 2500 })
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, months: ['2026-08', '2026-09', '2026-10'].map(month) }],
      events: [
        late(invoice, '2026-08-01'),
        late(invoice, '2026-08-02'),
        late(salary, '2026-08-03'),
        late(salary, '2026-09-01'),
        late(invoice, '2026-10-01'),
        { ...salary, date: '2026-08-05' },
      ],
    })
    const heading = (name: string) => screen.getByRole('heading', { level: 3, name })
    await screen.findByRole('heading', { name: /^Agosto de 2026/ })
    expect(heading('Agosto de 2026 1 evento, mais 3 lançamentos atrasados acima')).toBeInTheDocument()
    expect(heading('Setembro de 2026 1 lançamento atrasado acima')).toBeInTheDocument()
    // A month with expenses only keeps the word for bills.
    expect(heading('Outubro de 2026 1 atrasada acima')).toBeInTheDocument()
  })

  it('says nothing about late entries in a month from which none was moved up', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByRole('heading', { name: /^Agosto de 2026/ })
    expect(screen.queryByText(/atrasadas? acima/)).not.toBeInTheDocument()
  })

  it('colours the whole of a negative amount: the symbol and the cents too', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, lowestBalance: -350, months: [{ ...BRL_SUMMARY.months[0], endBalance: -350 }] }],
      events: [{ ...BASE_FORECAST.events[1], balanceAfter: -350 }],
    })
    await screen.findByRole('heading', { name: /^Agosto de 2026/ })
    const rules = [...cssRules('index.css'), ...cssRules('features/forecast/forecast.css')]
    for (const where of ['.forecast-month-figure[data-col="end"]', '.forecast-event-balance', '.forecast-answer-lowest']) {
      const parts = document.querySelectorAll(`${where} :is(.money-sym, .money-dec)`)
      expect(parts.length, where).toBeGreaterThan(0)
      for (const part of parts) expect(declaredValue(part, 'color', rules), where).toBe('inherit')
    }
  })

  describe('late bills', () => {
    const [salary, invoice] = BASE_FORECAST.events
    const late = (over: Partial<ForecastEvent>): ForecastEvent => ({
      ...invoice,
      date: '2026-07-14',
      dueDate: '2026-07-05',
      dueStatus: 'LATE',
      invoiceId: null,
      creditCardId: null,
      commitmentId: 9,
      source: 'RECURRING_ACCOUNT_OCCURRENCE',
      ...over,
    })
    const WITH_LATE: Forecast = {
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, lateCount: 2, lateTotal: -864.37, provisionalFrom: '2026-07-14' }],
      events: [
        late({ description: 'Condomínio', amount: -650, balanceAfter: 850, likelyRecorded: true }),
        late({ description: 'Luz', amount: -214.37, balanceAfter: 635.63 }),
        { ...salary, dueDate: salary.date, dueStatus: 'AHEAD' },
      ],
    }

    it('puts them first, with the count and total of the API and the date each was due', async () => {
      renderForecast(WITH_LATE)
      const heading = await screen.findByRole('heading', { name: /^Atrasadas listadas/ })
      expect(heading).toHaveTextContent(/^Atrasadas listadas: 2 · R\$\s*864,37$/)
      expect(screen.getAllByRole('heading', { level: 3 })[0]).toBe(heading)
      const rows = within(screen.getByRole('list', { name: /^Atrasadas listadas/ })).getAllByRole('listitem')
      expect(rows).toHaveLength(2)
      // The heading already says they are late: the row says only since when.
      expect(rows[0].querySelector('time')).toHaveTextContent(/^venceu 05\/07$/)
      expect(rows[0]).not.toHaveTextContent('atrasada')
      expect(rows[0].querySelector('time')).toHaveClass('forecast-event-late')
      expect(rows[0].querySelector('time')).toHaveAttribute('datetime', '2026-07-05')
      expect(rows[0]).toHaveTextContent('já lançado?')
      expect(rows[1]).not.toHaveTextContent('já lançado?')
      // Listed once: not again under its month.
      expect(screen.getAllByText('Condomínio')).toHaveLength(1)
    })

    it('says in words which balances are provisional, from provisionalFrom on', async () => {
      renderForecast({
        ...WITH_LATE,
        byCurrency: [{ ...WITH_LATE.byCurrency[0], provisionalFrom: '2026-08-01' }],
      })
      const before = (await screen.findByText('Condomínio')).closest('li')!
      expect(before).not.toHaveTextContent('provisório')
      // A row and a month heading say it to a screen reader only.
      expectHiddenWord(screen.getByText('Salário').closest('li')!)
      const month = screen.getByRole('heading', { name: /^Agosto de 2026/ }).parentElement!
      expectHiddenWord(month.querySelector('[data-col="end"]')!)
      // The lowest balance is provisional here, so the answer shows the word there and not again.
      expect(seenText(document.querySelector('.forecast-answer-lowest')!)).toContain('provisório')
      expectHiddenWord(document.querySelector('.forecast-answer-end')!)
      expect(document.querySelector('.forecast-answer-today')).not.toHaveTextContent('provisório')
    })

    it('claims no bill in the heading when the only late money is coming in', async () => {
      renderForecast({
        ...BASE_FORECAST,
        byCurrency: [{ ...BRL_SUMMARY, lateCount: 0, lateTotal: 0 }],
        events: [late({ description: 'Reembolso', amount: 90, balanceAfter: 1590 })],
      })
      const heading = await screen.findByRole('heading', { name: 'Em atraso' })
      expect(heading).not.toHaveTextContent('R$')
      expect(screen.queryByText(/Atrasadas listadas/)).not.toBeInTheDocument()
      const row = screen.getByText('Reembolso').closest('li')!
      expect(row.querySelector('time')).toHaveTextContent(/^venceu 05\/07$/)
      expect(row).not.toHaveTextContent('atrasada')
    })

    it('shows nothing of them on an older offline copy without the late fields', async () => {
      renderForecast(BASE_FORECAST)
      await screen.findByText('Salário')
      expect(screen.queryByText(/atrasad|em atraso|provisório|já lançado|venceu/i)).not.toBeInTheDocument()
      expect(screen.getByText('Salário').closest('li')).toHaveTextContent('01/08')
    })
  })

  it('lists only the entries of the currency on the tab', async () => {
    renderForecast({
      ...BASE_FORECAST,
      byCurrency: [BRL_SUMMARY, USD_SUMMARY],
      events: [
        ...BASE_FORECAST.events,
        { ...BASE_FORECAST.events[0], description: 'Cliente lá fora', currency: 'USD', balanceAfter: 1370 },
      ],
    })
    expect(await screen.findByText('Salário')).toBeInTheDocument()
    expect(screen.queryByText('Cliente lá fora')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'USD' }))
    expect(screen.getByText('Cliente lá fora')).toBeInTheDocument()
    expect(screen.queryByText('Salário')).not.toBeInTheDocument()
  })

  it('keeps the projected recurring source silent and writes every other source', async () => {
    const base = BASE_FORECAST.events[0]
    const from = (source: ForecastEvent['source'], description: string): ForecastEvent => ({
      ...base,
      source,
      description,
    })
    renderForecast({
      ...BASE_FORECAST,
      events: [
        from('RECURRING_ACCOUNT_OCCURRENCE', 'Aluguel'),
        from('ACTUAL_TRANSACTION', 'Presente'),
        from('CARD_INVOICE', 'Fatura Roxa'),
        from('CARD_INVOICE_PAYMENT', 'Pagamento Roxo'),
        from('PROJECTED_RECURRING_CARD_PURCHASE', 'Assinatura'),
      ],
    })
    const row = async (name: string) => (await screen.findByText(name)).closest('li')!
    expect(await row('Aluguel')).not.toHaveTextContent('Recorrente projetado')
    expect(await row('Presente')).toHaveTextContent('Lançamento registrado')
    expect(await row('Fatura Roxa')).toHaveTextContent('Fatura de cartão')
    expect(await row('Pagamento Roxo')).toHaveTextContent('Pagamento de fatura')
    expect(await row('Assinatura')).toHaveTextContent('Compra recorrente projetada')
    expect(screen.queryByText(/Recorrente projetado/)).not.toBeInTheDocument()
  })

  it('sets the lowest balance amount as the one large figure of the answer', async () => {
    renderForecast(BASE_FORECAST)
    await screen.findByText(/Menor saldo/)
    const rules = [...cssRules('index.css'), ...cssRules('features/forecast/forecast.css')]
    const amount = (part: string) => document.querySelector(`.forecast-answer-${part} .money`)!
    expect(declaredValue(amount('lowest'), 'font-size', rules)).toBe('var(--fs-hero)')
    expect(declaredValue(amount('lowest'), 'font-weight', rules)).toBe('600')
    for (const part of ['today', 'end']) {
      expect(declaredValue(amount(part), 'font-size', rules), part).toBeUndefined()
    }
  })

  describe('provisional balances', () => {
    const base = BASE_FORECAST.events[0]
    const entry = (description: string, date: string, over: Partial<ForecastEvent> = {}): ForecastEvent => ({
      ...base,
      description,
      date,
      commitmentId: null,
      ...over,
    })
    const weekly = (date: string) => entry('Feira', date, { amount: -100, commitmentId: 7 })
    const month = (name: string) => ({ month: name, inflows: 0, outflows: 0, net: 0, endBalance: 2500 })
    const from = (provisionalFrom: string, events: ForecastEvent[], months = ['2026-08']): Forecast => ({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, provisionalFrom, months: months.map(month) }],
      events,
    })
    const says = (day: string) =>
      `Saldos provisórios a partir de ${day}: um item com “já lançado?” pode estar contado duas vezes.`
    const notes = () => [...document.querySelectorAll('.forecast-provisional-note')]
    const heading = (name: RegExp) => screen.getByRole('heading', { level: 3, name })
    const precedes = (first: Node, second: Node) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
    /** The items of a month's list, the line among them told apart from the rows. */
    const items = (name: RegExp) =>
      [...screen.getByRole('list', { name }).children].map((item) =>
        item.classList.contains('forecast-provisional-note')
          ? 'line'
          : item.querySelector('.forecast-event-link, .forecast-event-text, .forecast-series-name')!.textContent,
      )

    it('says it once, above the late group when that comes first, and keeps the word off every row', async () => {
      const late = entry('Condomínio', '2026-07-14', { dueDate: '2026-07-05', dueStatus: 'LATE', likelyRecorded: true })
      renderForecast({
        ...from('2026-07-14', [late, entry('Salário', '2026-08-01')]),
        byCurrency: [{ ...BRL_SUMMARY, lateCount: 1, lateTotal: -650, provisionalFrom: '2026-07-14' }],
      })
      await screen.findByText('Salário')
      expect(notes().map((note) => note.textContent)).toEqual([says('14/07')])
      expect(precedes(notes()[0], heading(/^Atrasadas listadas/))).toBe(true)
      // Outside the heading, which stays pinned over the rows.
      expect(notes()[0].closest('.forecast-month-heading')).toBeNull()
      for (const name of ['Condomínio', 'Salário']) expectHiddenWord(screen.getByText(name).closest('li')!)
      expectHiddenWord(heading(/^Agosto de 2026/).parentElement!)
      expect(screen.getByText('Condomínio').closest('li')).toHaveTextContent('já lançado?')
    })

    it('puts it between two rows of a month when the start is in the middle of it', async () => {
      renderForecast(
        from('2026-08-10', [
          entry('Salário', '2026-08-01'),
          entry('Luz', '2026-08-10'),
          entry('Água', '2026-08-20'),
        ]),
      )
      await screen.findByText('Salário')
      expect(items(/^Agosto de 2026/)).toEqual(['Salário', 'line', 'Luz', 'Água'])
      expect(notes()).toHaveLength(1)
      expect(notes()[0].tagName).toBe('LI')
      expect(notes()[0]).toHaveTextContent(says('10/08'))
      expect(screen.getByText('Salário').closest('li')).not.toHaveTextContent('provisório')
      expectHiddenWord(screen.getByText('Luz').closest('li')!)
      // The month closes after the start.
      expectHiddenWord(heading(/^Agosto de 2026/).parentElement!)
    })

    it('puts it above the heading of a later month that starts provisional', async () => {
      renderForecast(
        from('2026-09-01', [entry('Salário', '2026-08-01'), entry('Luz', '2026-09-05')], ['2026-08', '2026-09']),
      )
      await screen.findByText('Salário')
      expect(notes()).toHaveLength(1)
      expect(precedes(screen.getByText('Salário'), notes()[0])).toBe(true)
      expect(precedes(notes()[0], heading(/^Setembro de 2026/))).toBe(true)
      expect(heading(/^Agosto de 2026/).parentElement).not.toHaveTextContent('provisório')
    })

    it('puts it above the month when a collapsed series that is first has a later occurrence', async () => {
      renderForecast(from('2026-08-10', [weekly('2026-08-03'), weekly('2026-08-10'), entry('Luz', '2026-08-20')]))
      await screen.findByText('Feira')
      expect(notes()).toHaveLength(1)
      expect(precedes(notes()[0], heading(/^Agosto de 2026/))).toBe(true)
      // Opened, the series keeps the line where it is and the word off its rows.
      await userEvent.click(screen.getByRole('button', { name: /^Feira/ }))
      const [first, second] = within(screen.getByRole('list', { name: /^Feira: ocorrências/ })).getAllByRole('listitem')
      expect(notes()).toHaveLength(1)
      expect(first).not.toHaveTextContent('provisório')
      expectHiddenWord(second)
    })

    it('puts it before a collapsed series whose later occurrence is the first provisional one', async () => {
      renderForecast(
        from('2026-08-09', [entry('Salário', '2026-08-01'), weekly('2026-08-02'), weekly('2026-08-09')]),
      )
      await screen.findByText('Salário')
      expect(items(/^Agosto de 2026/)).toEqual(['Salário', 'line', 'Feira'])
    })

    it.each([
      ['missing, as on an older offline copy', undefined],
      ['null', null],
    ])('has no line and no word anywhere when the field is %s', async (_case, provisionalFrom) => {
      renderForecast({ ...BASE_FORECAST, byCurrency: [{ ...BRL_SUMMARY, provisionalFrom }] })
      await screen.findByText('Salário')
      expect(notes()).toHaveLength(0)
      expect(document.querySelector('.forecast-currency')).not.toHaveTextContent(/provisóri/i)
    })

    it('gives each currency its own line', async () => {
      renderForecast({
        ...BASE_FORECAST,
        byCurrency: [
          { ...BRL_SUMMARY, provisionalFrom: '2026-08-10' },
          { ...USD_SUMMARY, provisionalFrom: '2026-08-02' },
        ],
        events: [
          entry('Salário', '2026-08-01'),
          entry('Luz', '2026-08-10'),
          entry('Hosting', '2026-08-02', { currency: 'USD' }),
        ],
      })
      await screen.findByText('Salário')
      expect(notes().map((note) => note.textContent)).toEqual([says('10/08')])
      await userEvent.click(screen.getByRole('tab', { name: 'USD' }))
      expect(notes().map((note) => note.textContent)).toEqual([says('02/08')])
    })

    it.each([
      ['beside the lowest balance when its date is provisional', '2026-08-05', 'lowest', 'end'],
      ['beside the end balance when only that one is', '2026-08-06', 'end', 'lowest'],
    ])('shows the word once in the answer, %s', async (_case, provisionalFrom, seen, other) => {
      // The lowest balance is on 05/08 and the horizon ends on 12/10.
      renderForecast(from(provisionalFrom, BASE_FORECAST.events))
      await screen.findByText('Salário')
      const answer = document.querySelector('.forecast-answer')!
      const part = (name: string) => answer.querySelector(`.forecast-answer-${name}`)!
      expect(seenText(answer).match(/provisório/g)).toHaveLength(1)
      expect(seenText(part(seen))).toContain('provisório')
      expect(seenText(part(other))).not.toContain('provisório')
      // The other figure keeps the word for a screen reader when it is provisional too.
      if (other === 'end') expectHiddenWord(part(other))
      else expect(part(other)).not.toHaveTextContent('provisório')
      expect(part('today')).not.toHaveTextContent('provisório')
    })
  })

  describe('the account of a row', () => {
    const account = (id: number, name: string, over: Partial<Account> = {}): Account => ({
      id,
      name,
      type: 'CHECKING',
      openingBalance: 0,
      currentBalance: 0,
      currency: 'BRL',
      archived: false,
      displayOrder: id,
      ...over,
    })
    const MAIN = account(10, 'Conta Principal')
    const WALLET = account(11, 'Carteira')
    const entry = (description: string, of: Account | null, over: Partial<ForecastEvent> = {}): ForecastEvent => ({
      ...BASE_FORECAST.events[0],
      description,
      amount: -50,
      currency: of?.currency ?? 'BRL',
      accountId: of?.id ?? null,
      accountName: of?.name ?? null,
      unassigned: of === null,
      ...over,
    })
    const weekly = (date: string, of: Account) => entry('Feira', of, { date, commitmentId: 7 })
    const withEvents = (events: ForecastEvent[]): Forecast => ({ ...BASE_FORECAST, events })
    const PROJECTED = 'Linha sem origem escrita é a previsão de um recorrente, não um lançamento.'
    const line = () => document.querySelector('.forecast-list-note')?.textContent ?? null
    const row = (name: string) => screen.getByText(name).closest<HTMLElement>('.forecast-event')!
    const accountsLoaded = () => screen.findByRole('option', { name: /^Conta Principal/ })
    const occurrences = async () => {
      await userEvent.click(screen.getByRole('button', { name: /^Feira/ }))
      return within(screen.getByRole('list', { name: /^Feira: ocorrências/ })).getAllByRole('listitem')
    }
    /** A late row, a single row and a series of two, all of the projected recurring source. */
    const list = (single: Account, series: Account, late: Account) => [
      entry('Condomínio', late, { date: '2026-07-14', dueDate: '2026-07-05', dueStatus: 'LATE' }),
      entry('Aluguel', single),
      weekly('2026-08-03', series),
      weekly('2026-08-10', series),
    ]
    const NAMES = ['Condomínio', 'Aluguel', 'Feira']

    it('names the account on every row when the list has two: single row, series and late row', async () => {
      renderForecast(withEvents(list(MAIN, WALLET, MAIN)), [MAIN, WALLET])
      await accountsLoaded()
      expect(row('Aluguel')).toHaveTextContent('Conta Principal')
      expect(row('Condomínio')).toHaveTextContent('Conta Principal')
      expect(row('Feira')).toHaveTextContent('Carteira')
      const opened = await occurrences()
      expect(opened).toHaveLength(2)
      for (const occurrence of opened) expect(occurrence).toHaveTextContent('Carteira')
      expect(line()).toBe(PROJECTED)
    })

    it('names the one account of the list once, at its top, when the person has others open', async () => {
      renderForecast(withEvents(list(MAIN, MAIN, MAIN)), [MAIN, WALLET])
      await accountsLoaded()
      expect(line()).toBe(`Tudo em Conta Principal. ${PROJECTED}`)
      const note = document.querySelector('.forecast-list-note')!
      expect(note.compareDocumentPosition(row('Condomínio')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      for (const name of NAMES) expect(row(name), name).not.toHaveTextContent('Conta Principal')
      for (const occurrence of await occurrences()) expect(occurrence).not.toHaveTextContent('Conta Principal')
      expect(screen.getAllByText(/previsão de um recorrente, não um lançamento/)).toHaveLength(1)
    })

    it('says nothing about the account to a person with a single open one', async () => {
      renderForecast(withEvents(list(MAIN, MAIN, MAIN)), [MAIN, account(11, 'Carteira', { archived: true })])
      await accountsLoaded()
      for (const name of NAMES) expect(row(name), name).not.toHaveTextContent('Conta Principal')
      expect(line()).toBe(PROJECTED)
    })

    it('names an archived account at the top when the single open one is another', async () => {
      renderForecast(withEvents([entry('Aluguel', WALLET)]), [MAIN, account(11, 'Carteira', { archived: true })])
      await accountsLoaded()
      expect(row('Aluguel')).not.toHaveTextContent('Carteira')
      expect(line()).toBe(`Tudo em Carteira. ${PROJECTED}`)
    })

    it('names the account nowhere in the list when it is the filtered one', async () => {
      renderForecast(withEvents([...list(MAIN, MAIN, MAIN), entry('Solto', null)]), [MAIN, WALLET])
      await accountsLoaded()
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por conta' }), '10')
      await screen.findByText('Aluguel')
      for (const name of NAMES) expect(row(name), name).not.toHaveTextContent('Conta Principal')
      expect(row('Solto')).toHaveTextContent('sem conta definida')
      expect(line()).toBe(PROJECTED)
    })

    it('keeps “sem conta definida” on its row and leaves that row out of “tudo”', async () => {
      renderForecast(withEvents([entry('Aluguel', MAIN), entry('Solto', null)]), [MAIN, WALLET])
      await accountsLoaded()
      expect(row('Solto')).toHaveTextContent('sem conta definida')
      expect(row('Aluguel')).not.toHaveTextContent('Conta Principal')
      expect(line()).toBe(`Tudo em Conta Principal, salvo o que está sem conta definida. ${PROJECTED}`)
    })

    it('says only the account when no row has the silent source', async () => {
      renderForecast(withEvents([entry('Presente', MAIN, { source: 'ACTUAL_TRANSACTION' })]), [MAIN, WALLET])
      await accountsLoaded()
      expect(line()).toBe('Tudo em Conta Principal.')
      expect(screen.queryByText(/previsão de um recorrente/)).not.toBeInTheDocument()
    })

    it('writes no line with neither a silent source nor an account to name', async () => {
      renderForecast(
        withEvents([
          entry('Presente', MAIN, { source: 'ACTUAL_TRANSACTION' }),
          entry('Livro', WALLET, { source: 'ACTUAL_TRANSACTION' }),
        ]),
        [MAIN, WALLET],
      )
      await accountsLoaded()
      expect(line()).toBeNull()
    })

    it.each(['pending', 'failed'] as const)(
      'names the one account at the top while the accounts list is %s',
      async (answer) => {
        renderForecast(withEvents(list(MAIN, MAIN, MAIN)), answer)
        await screen.findByText('Aluguel')
        expect(row('Aluguel')).not.toHaveTextContent('Conta Principal')
        expect(line()).toBe(`Tudo em Conta Principal. ${PROJECTED}`)
      },
    )

    it('looks at the list of each currency on its own', async () => {
      const dollars = account(20, 'Wise', { currency: 'USD' })
      renderForecast(
        {
          ...withEvents([entry('Aluguel', MAIN), entry('Presente', WALLET), entry('Hosting', dollars)]),
          byCurrency: [BRL_SUMMARY, USD_SUMMARY],
        },
        [MAIN, WALLET, dollars],
      )
      await accountsLoaded()
      expect(row('Aluguel')).toHaveTextContent('Conta Principal')
      expect(row('Presente')).toHaveTextContent('Carteira')
      expect(line()).toBe(PROJECTED)

      await userEvent.click(screen.getByRole('tab', { name: 'USD' }))
      expect(row('Hosting')).not.toHaveTextContent('Wise')
      expect(line()).toBe(`Tudo em Wise. ${PROJECTED}`)
    })

    it('draws no empty source and marks the row left with a single line', async () => {
      renderForecast(withEvents([weekly('2026-08-03', MAIN), weekly('2026-08-10', MAIN)]), [MAIN, WALLET])
      await accountsLoaded()
      expect(row('Feira').querySelector('.forecast-event-source')).toBeNull()
      expect(row('Feira')).toHaveAttribute('data-single')
      // An occurrence still has its balance on the second line.
      const [first] = await occurrences()
      expect(first.querySelector('.forecast-event-source')).toBeNull()
      expect(first).not.toHaveAttribute('data-single')
      expect(first.querySelector('.forecast-event-balance')).not.toBeNull()
    })
  })

  describe('the rows of the lowest and of the first negative balance', () => {
    const entry = (
      description: string,
      date: string,
      balanceAfter: number,
      over: Partial<ForecastEvent> = {},
    ): ForecastEvent => ({
      ...BASE_FORECAST.events[0],
      description,
      date,
      amount: -100,
      balanceAfter,
      commitmentId: null,
      ...over,
    })
    const weekly = (date: string, balanceAfter: number) => entry('Feira', date, balanceAfter, { commitmentId: 7 })
    const forecast = (summary: Partial<ForecastCurrencySummary>, events: ForecastEvent[]): Forecast => ({
      ...BASE_FORECAST,
      byCurrency: [{ ...BRL_SUMMARY, ...summary }],
      events,
    })
    const lowest = (lowestBalance: number, lowestBalanceDate: string) => ({ lowestBalance, lowestBalanceDate })
    const marks = () => [...document.querySelectorAll('.forecast-event-mark')].map((mark) => mark.textContent)
    const row = (name: string) => screen.getByText(name).closest<HTMLElement>('.forecast-event')!
    const balance = (of: Element) => of.querySelector<HTMLElement>('.forecast-event-balance')!

    it('marks two rows, in place of the word “saldo”, where a screen reader reads it with the balance', async () => {
      renderForecast(
        forecast({ ...lowest(-300, '2026-08-03'), firstNegativeDate: '2026-08-02' }, [
          entry('Salário', '2026-08-01', 500),
          entry('Aluguel', '2026-08-02', -50),
          entry('Luz', '2026-08-03', -300),
          entry('Bônus', '2026-08-04', 900),
        ]),
      )
      await screen.findByText('Salário')
      expect(marks()).toEqual(['primeiro saldo negativo', 'menor saldo'])
      // The mark says “negativo” itself: the row does not say it a second time.
      expect(balance(row('Aluguel'))).toHaveTextContent(/^primeiro saldo negativo -R\$\s*50,00$/)
      expect(balance(row('Aluguel'))).toHaveClass('forecast-negative')
      expect(balance(row('Luz'))).toHaveTextContent(/^menor saldo -R\$\s*300,00\s*negativo$/)
      expect(balance(row('Salário'))).toHaveTextContent(/^saldo R\$\s*500,00$/)
      const rules = [...cssRules('index.css'), ...cssRules('features/forecast/forecast.css')]
      for (const mark of document.querySelectorAll('.forecast-event-mark')) {
        expect(mark.closest('[aria-hidden], .visually-hidden')).toBeNull()
        expect(declaredValue(mark, 'font-weight', rules)).toBe('600')
      }
    })

    it('writes one mark that says both when they fall on the same row', async () => {
      renderForecast(
        forecast({ ...lowest(-300, '2026-08-02'), firstNegativeDate: '2026-08-02' }, [
          entry('Salário', '2026-08-01', 500),
          entry('Aluguel', '2026-08-02', -300),
        ]),
      )
      await screen.findByText('Salário')
      expect(marks()).toEqual(['menor saldo, primeiro negativo'])
      expect(balance(row('Aluguel'))).toHaveTextContent(/^menor saldo, primeiro negativo -R\$\s*300,00$/)
    })

    it.each([
      ['the lowest balance', lowest(100, '2026-08-10'), 100, 'menor saldo', 'menor saldo em 10/08'],
      [
        'the first negative balance',
        { ...lowest(-900, '2026-08-30'), firstNegativeDate: '2026-08-10' },
        -20,
        'primeiro saldo negativo',
        'primeiro saldo negativo em 10/08',
      ],
    ])(
      'carries %s on the closed series, with its date, and on the occurrence once open',
      async (_case, summary, value, onRow, onSeries) => {
        renderForecast(forecast(summary, [weekly('2026-08-03', 700), weekly('2026-08-10', value)]))
        const toggle = await screen.findByRole('button', { name: 'Feira 2 vezes, até 10/08' })
        const series = toggle.closest<HTMLElement>('.forecast-event')!
        expect(marks()).toEqual([onSeries])
        // No amount beside it; the row takes its second line.
        expect(balance(series).textContent).toBe(onSeries)
        expect(balance(series).classList.contains('forecast-negative')).toBe(value < 0)
        expect(series).not.toHaveAttribute('data-single')

        await userEvent.click(toggle)
        const [, second] = within(screen.getByRole('list', { name: /^Feira: ocorrências/ })).getAllByRole('listitem')
        expect(marks()).toEqual([onRow])
        expect(balance(second)).toHaveTextContent(new RegExp(`^${onRow} -?R\\$`))
        expect(series.querySelector('.forecast-event-balance')).toBeNull()
        expect(series).toHaveAttribute('data-single')
      },
    )

    it('carries both marks of one series, each with its date', async () => {
      renderForecast(
        forecast({ ...lowest(-200, '2026-08-17'), firstNegativeDate: '2026-08-10' }, [
          weekly('2026-08-03', 100),
          weekly('2026-08-10', -50),
          weekly('2026-08-17', -200),
        ]),
      )
      await screen.findByRole('button', { name: /^Feira/ })
      expect(marks()).toEqual(['primeiro saldo negativo em 10/08', '· menor saldo em 17/08'])
    })

    it('marks a late row', async () => {
      const late = { dueDate: '2026-07-05', dueStatus: 'LATE' as const }
      renderForecast(
        forecast({ ...lowest(-40, '2026-07-14'), firstNegativeDate: '2026-07-14' }, [
          entry('Condomínio', '2026-07-14', -40, late),
          entry('Salário', '2026-08-01', 500),
        ]),
      )
      await screen.findByText('Salário')
      expect(marks()).toEqual(['menor saldo, primeiro negativo'])
      expect(balance(row('Condomínio'))).toHaveTextContent(/^menor saldo, primeiro negativo -R\$\s*40,00$/)
    })

    it('marks no row when the lowest balance is the opening one', async () => {
      // A later row comes back to the same value: another date, so not the lowest's row.
      renderForecast(
        forecast({ openingBalance: 1500, ...lowest(1500, '2026-07-14') }, [
          entry('Salário', '2026-08-01', 1600),
          entry('Aluguel', '2026-08-02', 1500),
        ]),
      )
      await screen.findByText('Salário')
      expect(marks()).toEqual([])
    })

    it('marks no first negative row when the opening balance is already negative', async () => {
      renderForecast(
        forecast({ openingBalance: -100, ...lowest(-300, '2026-08-02'), firstNegativeDate: '2026-08-01' }, [
          entry('Aluguel', '2026-08-01', -200),
          entry('Luz', '2026-08-02', -300),
        ]),
      )
      await screen.findByText('Aluguel')
      expect(marks()).toEqual(['menor saldo'])
      expect(balance(row('Aluguel'))).toHaveTextContent(/^saldo -R\$\s*200,00\s*negativo$/)
    })

    it('marks only the first of two events of a day that leave the same balance', async () => {
      renderForecast(
        forecast(lowest(300, '2026-08-02'), [
          entry('Aluguel', '2026-08-02', 300),
          entry('Estorno', '2026-08-02', 300, { amount: 0 }),
        ]),
      )
      await screen.findByText('Aluguel')
      expect(marks()).toEqual(['menor saldo'])
      expect(balance(row('Aluguel'))).toHaveTextContent(/^menor saldo/)
    })

    it('marks each currency by its own summary', async () => {
      const usd = { currency: 'USD' as const }
      renderForecast({
        ...BASE_FORECAST,
        byCurrency: [
          { ...BRL_SUMMARY, ...lowest(300, '2026-08-02') },
          { ...USD_SUMMARY, ...lowest(200, '2026-08-03') },
        ],
        events: [
          entry('Aluguel', '2026-08-02', 300),
          entry('Luz', '2026-08-03', 200),
          entry('Domain', '2026-08-02', 300, usd),
          entry('Hosting', '2026-08-03', 200, usd),
        ],
      })
      await screen.findByText('Aluguel')
      expect(marks()).toEqual(['menor saldo'])
      expect(balance(row('Aluguel'))).toHaveTextContent(/^menor saldo R\$/)

      await userEvent.click(screen.getByRole('tab', { name: 'USD' }))
      expect(marks()).toEqual(['menor saldo'])
      expect(balance(row('Hosting'))).toHaveTextContent(/^menor saldo US\$/)
    })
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
    await screen.findByText(/Menor saldo/)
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
      const toggle = await screen.findByRole('button', { name: 'Faxina semanal 4 vezes, até 24/08' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      // The four August occurrences are one row; September's lone one stays a row.
      expect(screen.queryByRole('list', { name: /^Faxina semanal: ocorrências/ })).not.toBeInTheDocument()
      expect(screen.getAllByText('Faxina semanal')).toHaveLength(2)
      // The row shows the amount of one occurrence, never a sum, and no balance while closed.
      const row = toggle.closest('.forecast-event')!
      expect(row.querySelector('.forecast-event-balance')).toBeNull()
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

    it('says on the closed row until when it repeats, and names the button with those words', async () => {
      renderForecast({ ...BASE_FORECAST, events: EVENTS })
      const toggle = await screen.findByRole('button', { name: /^Faxina semanal/ })
      // The last date may fall below later rows: the closed row must say it.
      expect(toggle).toHaveTextContent('4 vezes, até 24/08')
      expect(toggle).toHaveAccessibleName(toggle.textContent!.replace(/\s+/g, ' ').trim())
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

  it('pins the month headings while their rows scroll, under the top bar at any width', async () => {
    const css = await loadCss()
    const heading = css.match(/\.forecast-month-heading\s*\{[^}]*\}/)?.[0] ?? ''
    expect(heading).toContain('position: sticky')
    expect(heading).toContain('top: var(--topbar-height)')
    expect(css).not.toMatch(/\.forecast-month-heading\s*\{\s*top: 0;/)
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

  it('gives the curve a tall plot that follows the window, with a floor in rem for large text', async () => {
    const css = await loadCss()
    expect(css.match(/\.balance-plot\s*\{[^}]*\}/)?.[0] ?? '').toContain('height: clamp(12rem, 36vh, 24rem)')
  })

  it('tells the stretch below zero by stripes in both themes, from the tokens', async () => {
    const css = await loadCss()
    expect(css.match(/\.balance-hatch-ground\s*\{[^}]*\}/)?.[0]).toContain('var(--negative-soft)')
    expect(css.match(/\.balance-hatch-line\s*\{[^}]*\}/)?.[0]).toContain('stroke: var(--negative)')
  })

  it('never cuts a name: description, account and source wrap', async () => {
    const css = await loadCss()
    for (const selector of ['link', 'text', 'meta', 'source', 'title']) {
      for (const [rule] of css.matchAll(new RegExp(`\\.forecast-event-${selector}\\s*\\{[^}]*\\}`, 'g'))) {
        expect(rule, selector).not.toMatch(/ellipsis|nowrap/)
      }
    }
    for (const [rule] of css.matchAll(/\.forecast-series-name\s*\{[^}]*\}/g)) {
      expect(rule).not.toMatch(/ellipsis|nowrap/)
    }
    // The first rule of each selector at the start of a line is its base rule.
    for (const selector of ['\\.forecast-event-link', '\\.forecast-event-meta', '\\.forecast-series-name']) {
      expect(css.match(new RegExp(`^${selector}\\s*\\{[^}]*\\}`, 'm'))?.[0] ?? '').toContain('overflow-wrap: anywhere')
    }
  })

  it('holds a row without a source together: no loose separator, the balance on its own line', async () => {
    const css = await loadCss()
    expect(css).toMatch(/\.forecast-event-date:last-child::after\s*\{\s*content: none;/)
    // With large text the source was what broke the line before the balance.
    const stacked = css.slice(css.indexOf('@container forecast-events'))
    expect(stacked.match(/\.forecast-event-balance\s*\{[^}]*order: 4;[^}]*\}/)?.[0]).toContain('flex: 0 0 100%')
  })

  it('keeps air under the dates of the chart and starts every quiet line where the text of the rows starts', async () => {
    const css = await loadCss()
    expect(css.match(/\.forecast-hero-side > \.balance-chart\s*\{[^}]*\}/)?.[0]).toContain(
      'margin-bottom: var(--space-sm)',
    )
    expect(css.match(/\.forecast-event\s*\{[^}]*\}/)?.[0]).toContain('var(--space-sm) var(--space-sm)')
    for (const line of ['unassigned', 'multi-note', 'list-note', 'provisional-note']) {
      const rule = css.match(new RegExp(`\\.forecast-${line}\\s*\\{[^}]*\\}`))?.[0]
      expect(rule, line).toContain('padding-inline: var(--space-sm)')
    }
  })

  it('sets the amounts and balances of the events in tabular numerals', async () => {
    const css = await loadCss()
    for (const selector of ['\\.forecast-event-amount', '\\.forecast-event-balance']) {
      const rule = css.match(new RegExp(`${selector}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule).toContain('tabular-nums')
    }
  })
})
