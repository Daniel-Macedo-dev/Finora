import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AppliedRate,
  ConvertedTotal,
  CurrencyCode,
  CurrencyTotals,
  MissingRate,
} from '../../lib/money'
import { todayIso } from '../../lib/month'
import type { AnnualReport, CategoryReport, MonthReport, ReportTotals } from './types'

/**
 * The annual report screen shows what the API returned and computes nothing.
 * Synthetic data only; the year is the current one because that is the screen's
 * default, and every date is built from it.
 */

const { get, getBlob } = vi.hoisted(() => ({ get: vi.fn(), getBlob: vi.fn() }))

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { get, getBlob } }
})

const { ApiError, NetworkError } = await import('../../lib/api')
const { default: ReportsPage } = await import('./ReportsPage')

const YEAR = Number(todayIso().slice(0, 4))
const DRIFT_NOTE = /a soma das categorias pode diferir do total em centavos/i

// ── fixtures ────────────────────────────────────────────────────────────

function appliedRate(overrides: Partial<AppliedRate> = {}): AppliedRate {
  return {
    from: 'USD',
    to: 'BRL',
    direction: 'DIRECT',
    rate: '5.0000000000',
    rateDate: `${YEAR}-03-01`,
    ageDays: 2,
    stale: false,
    actionableBlocked: false,
    source: 'MANUAL',
    ...overrides,
  }
}

function complete(amount: number, rates: AppliedRate[] = []): ConvertedTotal {
  return { currency: 'BRL', amount, status: 'COMPLETE', appliedRates: rates, missing: [] }
}

function missingUsd(date = `${YEAR}-03-03`): MissingRate {
  return { from: 'USD', to: 'BRL', fromDate: date, toDate: date }
}

function rateMissing(): ConvertedTotal {
  return {
    currency: 'BRL',
    amount: null,
    status: 'RATE_MISSING',
    appliedRates: [],
    missing: [missingUsd()],
  }
}

function partial(): ConvertedTotal {
  return {
    currency: 'BRL',
    amount: null,
    status: 'PARTIAL',
    appliedRates: [appliedRate()],
    missing: [{ from: 'EUR', to: 'BRL', fromDate: `${YEAR}-03-04`, toDate: `${YEAR}-03-04` }],
  }
}

function totalsOf(
  entries: Array<{ currency: CurrencyCode; amount: number }>,
  converted?: ConvertedTotal | null,
): CurrencyTotals {
  const foreign = entries.filter((entry) => entry.currency !== 'BRL')
  const homogeneous = entries.length <= 1
  const baseComplete = foreign.length === 0
  const totals: CurrencyTotals = {
    baseCurrency: 'BRL',
    byCurrency: entries,
    homogeneous,
    homogeneousCurrency: homogeneous ? (entries[0]?.currency ?? 'BRL') : null,
    nativeTotal: homogeneous ? (entries[0]?.amount ?? 0) : null,
    baseComplete,
    baseTotal: baseComplete ? (entries[0]?.amount ?? 0) : null,
    unconvertedCurrencies: foreign.map((entry) => entry.currency),
  }
  if (converted !== undefined) {
    totals.converted = converted
  }
  return totals
}

function category(overrides: Partial<CategoryReport> & Pick<CategoryReport, 'categoryName'>) {
  return {
    categoryId: 1,
    type: 'EXPENSE',
    nativeByCurrency: [],
    converted: complete(0),
    ...overrides,
  } satisfies CategoryReport
}

const NO_TOTALS: ReportTotals = {
  income: totalsOf([], complete(0)),
  expense: totalsOf([], complete(0)),
  monthResult: totalsOf([], complete(0)),
}

function month(number: number, overrides: Partial<MonthReport> = {}): MonthReport {
  return { month: number, byCategory: [], totals: NO_TOTALS, ...overrides }
}

/** A year whose only movement is March: BRL salary, a USD grocery bill at 5.00 and a brl rent. */
function convertedYear(): AnnualReport {
  const march = month(3, {
    byCategory: [
      category({
        categoryId: 10,
        categoryName: 'Salário',
        type: 'INCOME',
        nativeByCurrency: [{ currency: 'BRL', amount: 1000, converted: complete(1000) }],
        converted: complete(1000),
      }),
      category({
        categoryId: 11,
        categoryName: 'Alimentação',
        nativeByCurrency: [
          { currency: 'BRL', amount: 200, converted: complete(200) },
          { currency: 'USD', amount: 120, converted: complete(600, [appliedRate()]) },
        ],
        converted: complete(800, [appliedRate()]),
      }),
      category({
        categoryId: null,
        categoryName: 'Sem categoria',
        nativeByCurrency: [{ currency: 'BRL', amount: -10, converted: complete(-10) }],
        converted: complete(-10),
      }),
    ],
    totals: {
      income: totalsOf([{ currency: 'BRL', amount: 1000 }], complete(1000)),
      expense: totalsOf(
        [
          { currency: 'BRL', amount: 190 },
          { currency: 'USD', amount: 120 },
        ],
        complete(790, [appliedRate()]),
      ),
      monthResult: totalsOf(
        [
          { currency: 'BRL', amount: 810 },
          { currency: 'USD', amount: -120 },
        ],
        complete(210, [appliedRate()]),
      ),
    },
  })
  return {
    year: YEAR,
    baseCurrency: 'BRL',
    months: Array.from({ length: 12 }, (_, index) => (index === 2 ? march : month(index + 1))),
    yearTotals: march.totals,
  }
}

function emptyYear(): AnnualReport {
  return {
    year: YEAR,
    baseCurrency: 'BRL',
    months: Array.from({ length: 12 }, (_, index) => month(index + 1)),
    yearTotals: NO_TOTALS,
  }
}

// ── harness ─────────────────────────────────────────────────────────────

let clickedLinks: Array<{ download: string; href: string }> = []

beforeEach(() => {
  get.mockReset()
  getBlob.mockReset()
  clickedLinks = []
  URL.createObjectURL = vi.fn(() => 'blob:finora-test') as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clickedLinks.push({ download: this.download, href: this.href })
  })
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(URL, 'createObjectURL')
  Reflect.deleteProperty(URL, 'revokeObjectURL')
  vi.restoreAllMocks()
})

function renderPage(path = '/reports') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ReportsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function serve(report: AnnualReport) {
  get.mockImplementation(async (path: string) => ({
    ...report,
    year: Number(new URL(path, 'http://localhost').searchParams.get('year')),
  }))
}

function file(name: string | null) {
  return { blob: new Blob(['year,month\n'], { type: 'text/csv' }), filename: name }
}

async function monthSection(name: RegExp): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name })
  const section = heading.closest('section')
  if (!section) throw new Error('sem seção do mês')
  return section
}

// ── tests ───────────────────────────────────────────────────────────────

describe('relatório anual: dados', () => {
  it('mostra o ano, o resumo e a seção de cada mês com movimento', async () => {
    serve(convertedYear())
    renderPage()

    expect(await screen.findByRole('heading', { level: 1, name: 'Relatório anual' })).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { level: 2, name: `Resumo de ${YEAR}` }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { level: 2, name: new RegExp(`março de ${YEAR}`, 'i') }),
    ).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith(`/reports/annual?year=${YEAR}`)
  })

  it('mostra o valor original de cada moeda da categoria, sempre com a moeda', async () => {
    serve(convertedYear())
    renderPage()

    const march = await monthSection(/março/i)
    const food = within(march).getByRole('row', { name: /Alimentação/ })
    expect(food).toHaveTextContent(/R\$\s*200,00/)
    expect(food).toHaveTextContent(/US\$\s*120,00/)
    expect(food).toHaveTextContent('USD')
    expect(food).toHaveTextContent('BRL')
  })

  it('mostra o valor convertido da linha em dólar e a taxa usada uma só vez no mês', async () => {
    serve(convertedYear())
    renderPage()

    const march = await monthSection(/março/i)
    const food = await within(march).findByRole('row', { name: /Alimentação/ })
    expect(food).toHaveTextContent(/US\$\s*120,00/)
    expect(food).toHaveTextContent(/Convertido:\s*R\$\s*600,00/)
    // The same quotation backs the category, the totals and the result, and is listed once.
    const lines = within(march).getAllByText(`USD para BRL: convertido à taxa 5,00 de 01/03/${YEAR}`)
    expect(lines).toHaveLength(1)
  })

  it('separa receitas de despesas e mostra a categoria "Sem categoria"', async () => {
    serve(convertedYear())
    renderPage()

    const march = await monthSection(/março/i)
    expect(within(march).getByRole('heading', { level: 3, name: 'Receitas' })).toBeInTheDocument()
    expect(within(march).getByRole('heading', { level: 3, name: 'Despesas' })).toBeInTheDocument()
    expect(within(march).getByRole('row', { name: /Salário/ })).toBeInTheDocument()
    expect(within(march).getByRole('row', { name: /Sem categoria/ })).toHaveTextContent(/-R\$\s*10,00|−R\$\s*10,00|R\$\s*-10,00/)
  })

  it('mostra os totais do mês e do ano que a API devolveu', async () => {
    serve(convertedYear())
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    expect(within(summary).getByText('Receitas')).toBeInTheDocument()
    expect(summary).toHaveTextContent(/R\$\s*1\.000,00/)
    expect(summary).toHaveTextContent(/R\$\s*790,00/)
    expect(summary).toHaveTextContent(/R\$\s*210,00/)
    const march = await monthSection(/março/i)
    expect(march).toHaveTextContent(/Total de despesas.*R\$\s*790,00/)
    expect(march).toHaveTextContent(/Resultado do mês.*R\$\s*210,00/)
  })

  it('mostra a nota fixa sobre a diferença de arredondamento por grupo', async () => {
    serve(convertedYear())
    renderPage()

    expect(await screen.findByText(DRIFT_NOTE)).toBeInTheDocument()
  })

  it('lista os meses sem movimento em uma linha, sem seção vazia', async () => {
    serve(convertedYear())
    renderPage()

    expect(await screen.findByText(/Sem movimento em janeiro, fevereiro, abril/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: /janeiro de/i })).not.toBeInTheDocument()
  })
})

describe('relatório anual: cotação faltando', () => {
  /** The USD line of "Alimentação" is the one the API could not convert. */
  function withMissing(converted: ConvertedTotal): AnnualReport {
    const base = convertedYear()
    const march = base.months[2]
    const food = march.byCategory[1]
    march.byCategory[1] = {
      ...food,
      converted,
      nativeByCurrency: food.nativeByCurrency.map((cell) =>
        cell.currency === 'USD' ? { ...cell, converted } : cell,
      ),
    }
    return base
  }

  it('sem cotação: não mostra valor convertido e lista o par com o link para o Câmbio', async () => {
    serve(withMissing(rateMissing()))
    renderPage()

    const march = await monthSection(/março/i)
    const food = await within(march).findByRole('row', { name: /Alimentação/ })
    expect(food).toHaveTextContent(/Sem total convertido: falta cotação de USD para BRL em 03\/03\//)
    expect(food).not.toHaveTextContent(/R\$\s*800,00/)
    // The native values are still there.
    expect(food).toHaveTextContent(/US\$\s*120,00/)
    const link = within(food).getByRole('link', { name: /Cadastrar cotações de USD para BRL/ })
    expect(link).toHaveAttribute('href', '/exchange-rates')
  })

  it('parcial: diz que o total convertido está incompleto e nunca inventa o valor', async () => {
    serve(withMissing(partial()))
    renderPage()

    const march = await monthSection(/março/i)
    const food = await within(march).findByRole('row', { name: /Alimentação/ })
    expect(food).toHaveTextContent(/Total convertido incompleto: falta cotação de EUR para BRL/)
    expect(food).not.toHaveTextContent(/R\$\s*800,00/)
  })

  it('o resumo do ano também nomeia o par sem cotação quando o ano não converteu', async () => {
    const year = convertedYear()
    year.yearTotals = {
      ...year.yearTotals,
      expense: totalsOf(
        [
          { currency: 'BRL', amount: 190 },
          { currency: 'USD', amount: 120 },
        ],
        rateMissing(),
      ),
    }
    serve(year)
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    expect(summary).toHaveTextContent(/Sem total convertido: falta cotação de USD para BRL/)
  })

  it('sem a chave `converted` (cofre antigo) cai para o valor original, sem erro', async () => {
    const year = convertedYear()
    for (const entry of year.months) {
      for (const cat of entry.byCategory) {
        delete cat.converted
        for (const cell of cat.nativeByCurrency) delete cell.converted
      }
    }
    year.yearTotals = {
      income: totalsOf([{ currency: 'BRL', amount: 1000 }]),
      expense: totalsOf([{ currency: 'BRL', amount: 190 }, { currency: 'USD', amount: 120 }]),
      monthResult: totalsOf([{ currency: 'BRL', amount: 810 }]),
    }
    serve(year)
    renderPage()

    const march = await monthSection(/março/i)
    const food = await within(march).findByRole('row', { name: /Alimentação/ })
    expect(food).toHaveTextContent(/US\$\s*120,00/)
    expect(food).toHaveTextContent('Sem conversão disponível')
  })
})

describe('relatório anual: valores por linha', () => {
  it('mostra o convertido só na linha cuja moeda difere da base, e nunca o mesmo valor duas vezes', async () => {
    serve(convertedYear())
    renderPage()

    const march = await monthSection(/março/i)
    const salary = within(march).getByRole('row', { name: /Salário/ })
    expect(salary).not.toHaveTextContent('Convertido')
    expect(salary.textContent?.match(/R\$\s*1\.000,00/g)).toHaveLength(1)

    const food = within(march).getByRole('row', { name: /Alimentação/ })
    // The BRL line carries no conversion; the USD line does.
    expect(food.textContent?.match(/Convertido:/g)).toHaveLength(1)
    expect(food.textContent?.match(/R\$\s*200,00/g)).toHaveLength(1)
  })

  it('a categoria é uma linha só e não repete rótulos de coluna dentro dela', async () => {
    serve(convertedYear())
    renderPage()

    const march = await monthSection(/março/i)
    const food = within(march).getAllByRole('row', { name: /Alimentação/ })
    expect(food).toHaveLength(1)
    expect(food[0]).not.toHaveTextContent('Valor original')
    expect(food[0]).not.toHaveTextContent('Convertido para')
  })
})

describe('relatório anual: resumo do ano', () => {
  function allIncomplete(): AnnualReport {
    const year = convertedYear()
    const mixed = (converted: ConvertedTotal) =>
      totalsOf(
        [
          { currency: 'BRL', amount: 190 },
          { currency: 'USD', amount: 120 },
        ],
        converted,
      )
    year.yearTotals = {
      income: mixed(rateMissing()),
      expense: mixed(rateMissing()),
      monthResult: mixed(rateMissing()),
    }
    return year
  }

  it('mostra o total na moeda base à frente e as moedas por baixo', async () => {
    serve(convertedYear())
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    const rows = within(summary).getAllByRole('row')
    // Receitas, Despesas (+ BRL and USD lines), Resultado (+ BRL and USD lines): the lead rows come first in each group.
    expect(within(rows[1]).getByRole('rowheader', { name: 'Receitas' })).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent(/R\$\s*1\.000,00/)
    expect(within(summary).getAllByText('Dólar americano').length).toBeGreaterThan(0)
  })

  it('avisa uma vez só que a conversão está incompleta, com um só caminho para cadastrar a cotação', async () => {
    serve(allIncomplete())
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    expect(within(summary).getAllByText(/Sem total convertido: falta cotação de USD para BRL/)).toHaveLength(1)
    expect(within(summary).getAllByRole('link', { name: /Cadastrar cotações/ })).toHaveLength(1)
    expect(within(summary).getAllByText('Total incompleto')).toHaveLength(3)
  })

  it('usa o `converted` do resultado como única fonte do aviso, sem juntar as lacunas de receitas e despesas', async () => {
    const year = convertedYear()
    const mixed = (converted: ConvertedTotal) =>
      totalsOf(
        [
          { currency: 'BRL', amount: 190 },
          { currency: 'USD', amount: 120 },
        ],
        converted,
      )
    const gap = (fromDate: string, toDate = fromDate): MissingRate => ({
      from: 'USD',
      to: 'BRL',
      fromDate,
      toDate,
    })
    const missing = (...gaps: MissingRate[]): ConvertedTotal => ({
      currency: 'BRL',
      amount: null,
      status: 'RATE_MISSING',
      appliedRates: [],
      missing: gaps,
    })
    // USD missing on 10/01 (income) and 15/02 (expense); the API answers for the result with one span.
    year.yearTotals = {
      income: mixed(missing(gap(`${YEAR}-01-10`))),
      expense: mixed(missing(gap(`${YEAR}-02-15`))),
      monthResult: mixed(missing(gap(`${YEAR}-01-10`, `${YEAR}-02-15`))),
    }
    serve(year)
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    const notices = within(summary).getAllByText(/Sem total convertido: falta cotação de/)
    expect(notices).toHaveLength(1)
    expect(notices[0].textContent).toBe(
      `Sem total convertido: falta cotação de USD para BRL de 10/01/${YEAR} a 15/02/${YEAR}.`,
    )
  })

  it('com o resultado convertido e outro total incompleto, mostra o `converted` incompleto como a API mandou', async () => {
    const year = convertedYear()
    year.yearTotals = {
      income: totalsOf([{ currency: 'BRL', amount: 1000 }], complete(1000)),
      expense: totalsOf(
        [
          { currency: 'BRL', amount: 190 },
          { currency: 'USD', amount: 120 },
        ],
        rateMissing(),
      ),
      monthResult: totalsOf([{ currency: 'BRL', amount: 810 }], complete(810)),
    }
    serve(year)
    renderPage()

    const summary = (await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).closest('section')!
    expect(within(summary).getAllByText(/Sem total convertido: falta cotação de/)).toHaveLength(1)
    expect(summary).toHaveTextContent(`USD para BRL em 03/03/${YEAR}.`)
  })
})

describe('relatório anual: cotação defasada', () => {
  function withRates(rates: AppliedRate[]): AnnualReport {
    const year = convertedYear()
    const march = year.months[2]
    march.totals.expense = totalsOf(
      [
        { currency: 'BRL', amount: 190 },
        { currency: 'USD', amount: 120 },
      ],
      complete(790, rates),
    )
    return year
  }

  it('só a marca `stale` da API acende o aviso âmbar, com o texto e a idade', async () => {
    serve(withRates([appliedRate({ stale: true, ageDays: 22 })]))
    renderPage()

    const march = await monthSection(/março/i)
    expect(within(march).getAllByText('Cotação defasada, 22 dias').length).toBeGreaterThan(0)
  })

  it('uma cotação velha que a API não marcou como defasada não ganha aviso', async () => {
    serve(withRates([appliedRate({ stale: false, ageDays: 400 })]))
    renderPage()

    const march = await monthSection(/março/i)
    expect(within(march).queryByText(/Cotação defasada/)).not.toBeInTheDocument()
    expect(within(march).queryByText(/cotações defasadas/)).not.toBeInTheDocument()
  })
})

describe('relatório anual: faixa de meses e meses recolhíveis', () => {
  const scrollIntoView = vi.fn()

  beforeEach(() => {
    scrollIntoView.mockReset()
    Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView
  })

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  /** Salary and groceries in BRL, so the month needs no conversion. */
  function activeMonth(number: number, income: number, expense: number): MonthReport {
    return month(number, {
      byCategory: [
        category({
          categoryId: 10,
          categoryName: 'Salário',
          type: 'INCOME',
          nativeByCurrency: [{ currency: 'BRL', amount: income, converted: complete(income) }],
          converted: complete(income),
        }),
        category({
          categoryId: 11,
          categoryName: 'Alimentação',
          nativeByCurrency: [{ currency: 'BRL', amount: expense, converted: complete(expense) }],
          converted: complete(expense),
        }),
      ],
      totals: {
        income: totalsOf([{ currency: 'BRL', amount: income }], complete(income)),
        expense: totalsOf([{ currency: 'BRL', amount: expense }], complete(expense)),
        monthResult: totalsOf([{ currency: 'BRL', amount: income - expense }], complete(income - expense)),
      },
    })
  }

  /** January to April with movement; April's expense could not be converted. */
  function fourMonths(): AnnualReport {
    const april = activeMonth(4, 4000, 100)
    april.totals.expense = totalsOf(
      [
        { currency: 'BRL', amount: 50 },
        { currency: 'USD', amount: 10 },
      ],
      rateMissing(),
    )
    april.totals.monthResult = totalsOf(
      [
        { currency: 'BRL', amount: 3950 },
        { currency: 'USD', amount: -10 },
      ],
      rateMissing(),
    )
    const months = Array.from({ length: 12 }, (_, index) => month(index + 1))
    months[0] = activeMonth(1, 1000, 400)
    months[1] = activeMonth(2, 2000, 300)
    months[2] = activeMonth(3, 3000, 200)
    months[3] = april
    return { year: YEAR, baseCurrency: 'BRL', months, yearTotals: months[0].totals }
  }

  function monthToggle(name: RegExp) {
    return screen.findByRole('button', { name })
  }

  it('a faixa tem um botão por mês com movimento, com receitas e despesas no nome, e deixa o mês sem movimento de fora', async () => {
    serve(fourMonths())
    renderPage()

    expect(
      await screen.findByRole('button', {
        name: /^Ir para março de \d{4}: receitas R\$\s3\.000,00, despesas R\$\s200,00$/i,
      }),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Ir para / })).toHaveLength(4)
    expect(screen.getByText(/maio de \d{4}: sem movimento/i)).toBeInTheDocument()

    // The two series are named in words (and drawn solid and hatched), never by hue alone.
    const strip = screen.getByRole('region', { name: 'Mês a mês' })
    expect(within(strip).getByText('Receitas')).toBeInTheDocument()
    expect(within(strip).getByText('Despesas')).toBeInTheDocument()
    expect(within(strip).getByText('Total incompleto')).toBeInTheDocument()
  })

  it('um mês cujo total a API não fechou diz "total incompleto" em vez de inventar a barra', async () => {
    serve(fourMonths())
    renderPage()

    const april = await screen.findByRole('button', { name: /^Ir para abril de/i })
    expect(april).toHaveAccessibleName(/despesas total incompleto/)
  })

  it('abre os dois últimos meses com movimento e recolhe os outros, cada um com o resultado no cabeçalho', async () => {
    serve(fourMonths())
    renderPage()

    expect(await monthToggle(/^abril de/i)).toHaveAttribute('aria-expanded', 'true')
    expect(await monthToggle(/^março de/i)).toHaveAttribute('aria-expanded', 'true')
    const february = await monthToggle(/^fevereiro de/i)
    expect(february).toHaveAttribute('aria-expanded', 'false')
    // The collapsed heading still reads as a ledger line: the API's result for the month.
    expect(february).toHaveTextContent(/Resultado\s*R\$\s*1\.700,00/)
    expect(february).toHaveAttribute('aria-controls', 'report-month-2-region')
    expect(document.getElementById('report-month-2-region')).toHaveAttribute('hidden')
  })

  it('o cabeçalho do mês abre e fecha o mês', async () => {
    const user = userEvent.setup()
    serve(fourMonths())
    renderPage()

    const january = await monthToggle(/^janeiro de/i)
    await user.click(january)
    expect(january).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('report-month-1-region')).not.toHaveAttribute('hidden')

    await user.click(january)
    expect(january).toHaveAttribute('aria-expanded', 'false')
  })

  it('o botão da faixa abre o mês fechado, leva a tela até ele e põe o foco no cabeçalho', async () => {
    const user = userEvent.setup()
    serve(fourMonths())
    renderPage()

    const january = await monthToggle(/^janeiro de/i)
    expect(january).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: /^Ir para janeiro de/i }))

    expect(january).toHaveAttribute('aria-expanded', 'true')
    expect(january).toHaveFocus()
    expect(scrollIntoView).toHaveBeenCalled()
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(january.closest('section'))
  })

  it('"Expandir tudo" abre todos os meses e vira "Recolher tudo"', async () => {
    const user = userEvent.setup()
    serve(fourMonths())
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Expandir tudo' }))
    for (const name of [/^janeiro de/i, /^fevereiro de/i, /^março de/i, /^abril de/i]) {
      expect(await monthToggle(name)).toHaveAttribute('aria-expanded', 'true')
    }

    await user.click(screen.getByRole('button', { name: 'Recolher tudo' }))
    for (const name of [/^janeiro de/i, /^abril de/i]) {
      expect(await monthToggle(name)).toHaveAttribute('aria-expanded', 'false')
    }
    expect(screen.getByRole('button', { name: 'Expandir tudo' })).toBeInTheDocument()
  })

  it('lista os meses do mais novo para o mais antigo', async () => {
    serve(fourMonths())
    renderPage()

    await monthToggle(/^abril de/i)
    const order = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent ?? '')
      .filter((text) => /^(janeiro|fevereiro|março|abril) de/i.test(text))
    expect(order.map((text) => text.split(' ')[0].toLowerCase())).toEqual([
      'abril',
      'março',
      'fevereiro',
      'janeiro',
    ])
  })
})

describe('relatório anual: estados', () => {
  it('mostra o esqueleto de carregamento antes da resposta', async () => {
    get.mockReturnValue(new Promise(() => undefined))
    renderPage()

    expect(await screen.findByText('Carregando…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Baixar CSV' })).not.toBeInTheDocument()
  })

  it('ano sem lançamento: convida a agir e não oferece CSV', async () => {
    serve(emptyYear())
    renderPage()

    expect(await screen.findByRole('heading', { name: `Nenhum lançamento em ${YEAR}` })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ver transações' })).toHaveAttribute('href', '/transactions')
    expect(screen.queryByRole('button', { name: 'Baixar CSV' })).not.toBeInTheDocument()
  })

  it('erro: diz o que houve e permite tentar de novo', async () => {
    const user = userEvent.setup()
    get.mockRejectedValueOnce(new NetworkError())
    renderPage()

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os dados')
    serve(convertedYear())
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(await screen.findByRole('heading', { name: `Resumo de ${YEAR}` })).toBeInTheDocument()
  })
})

describe('relatório anual: ano', () => {
  it('abre no ano corrente e oferece do ano corrente até 2000', async () => {
    serve(emptyYear())
    renderPage()

    const select = await screen.findByRole('combobox', { name: 'Ano' })
    expect(select).toHaveValue(String(YEAR))
    const options = within(select).getAllByRole('option').map((option) => option.textContent)
    expect(options[0]).toBe(String(YEAR))
    expect(options.at(-1)).toBe('2000')
  })

  it('trocar o ano pede aquele ano à API', async () => {
    const user = userEvent.setup()
    serve(emptyYear())
    renderPage()

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Ano' }), String(YEAR - 1))

    await waitFor(() => expect(get).toHaveBeenCalledWith(`/reports/annual?year=${YEAR - 1}`))
  })

  it('lê o ano do endereço e ignora um ano inválido', async () => {
    serve(emptyYear())
    renderPage(`/reports?year=${YEAR - 2}`)
    expect(await screen.findByRole('combobox', { name: 'Ano' })).toHaveValue(String(YEAR - 2))
  })

  it('um ano fora da faixa volta ao ano corrente', async () => {
    serve(emptyYear())
    renderPage('/reports?year=1850')
    expect(await screen.findByRole('combobox', { name: 'Ano' })).toHaveValue(String(YEAR))
    expect(get).toHaveBeenCalledWith(`/reports/annual?year=${YEAR}`)
  })
})

describe('relatório anual: baixar CSV', () => {
  it('pede o CSV do ano mostrado e entrega o arquivo ao navegador', async () => {
    const user = userEvent.setup()
    serve(convertedYear())
    getBlob.mockResolvedValue(file(`finora-relatorio-anual-${YEAR}.csv`))
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Baixar CSV' }))

    await waitFor(() => expect(getBlob).toHaveBeenCalledWith(`/reports/annual.csv?year=${YEAR}`))
    await waitFor(() => expect(clickedLinks).toHaveLength(1))
    expect(clickedLinks[0].download).toBe(`finora-relatorio-anual-${YEAR}.csv`)
    expect(clickedLinks[0].href).toBe('blob:finora-test')
    expect(await screen.findByText(`Arquivo baixado: finora-relatorio-anual-${YEAR}.csv`)).toBeInTheDocument()
  })

  it('usa um nome próprio quando o servidor não manda nenhum', async () => {
    const user = userEvent.setup()
    serve(convertedYear())
    getBlob.mockResolvedValue(file(null))
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Baixar CSV' }))

    await waitFor(() => expect(clickedLinks).toHaveLength(1))
    expect(clickedLinks[0].download).toBe(`finora-relatorio-anual-${YEAR}.csv`)
  })

  it('dois cliques rápidos geram um só arquivo e o botão diz que está gerando', async () => {
    const user = userEvent.setup()
    serve(convertedYear())
    let finish: (value: ReturnType<typeof file>) => void = () => undefined
    getBlob.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderPage()

    const button = await screen.findByRole('button', { name: 'Baixar CSV' })
    await user.click(button)
    await user.click(screen.getByRole('button', { name: 'Gerando…' }))
    expect(getBlob).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Gerando…' })).toHaveAttribute('aria-disabled', 'true')

    finish(file(`finora-relatorio-anual-${YEAR}.csv`))
    await waitFor(() => expect(clickedLinks).toHaveLength(1))
    expect(await screen.findByRole('button', { name: 'Baixar CSV' })).toBeInTheDocument()
  })

  it('falha de conexão: avisa em um alerta e não baixa nada', async () => {
    const user = userEvent.setup()
    serve(convertedYear())
    getBlob.mockRejectedValue(new NetworkError())
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Baixar CSV' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('só funciona quando o Finora está respondendo')
    expect(clickedLinks).toHaveLength(0)
  })

  it('sessão expirada: diz para entrar de novo', async () => {
    const user = userEvent.setup()
    serve(convertedYear())
    getBlob.mockRejectedValue(new ApiError(401, 'Não autenticado', 'Entre.', undefined, []))
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Baixar CSV' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Sua sessão expirou')
  })
})
