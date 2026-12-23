import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amount } from '../../test/money'
import { screen } from '../../test/screen'
import LegacyConversionsPage from './LegacyConversionsPage'
import type { ConversionInventoryItem, ConversionInventorySummary } from './types'

/**
 * The page as a list that empties: one sentence with what is left, filters folded
 * behind "Filtrar", an action bar that stays, and what happens to the ticked rows.
 */

function item(transactionId: number, description: string): ConversionInventoryItem {
  return {
    transactionId,
    description,
    amount: 100,
    currency: 'BRL',
    date: '2025-11-20',
    category: { id: 1, name: 'Compras' },
    accountName: null,
    state: 'ELIGIBLE',
    stateReasonCode: null,
    stateMessage: null,
    conversionId: null,
    generatedCardPurchaseId: null,
    cardId: null,
  }
}

const NOTEBOOK = item(1, 'Notebook')
const COURSE = item(2, 'Curso')
const PHONE = item(3, 'Fone')
const CONVERTED: ConversionInventoryItem = {
  ...item(4, 'Mochila'),
  state: 'CONVERTED',
  conversionId: 9,
  cardId: 20,
}

function inventory(
  content: ConversionInventoryItem[],
  summary: Partial<ConversionInventorySummary> = {},
  page = { page: 0, totalPages: 1 },
) {
  return {
    summary: {
      eligibleCount: 12,
      convertedCount: 0,
      reversedCount: 0,
      pendingAmount: 3480,
      pendingTotals: {
        baseCurrency: 'BRL',
        byCurrency: [{ amount: 3480, currency: 'BRL' }],
        homogeneous: true,
        homogeneousCurrency: 'BRL',
        nativeTotal: 3480,
        baseComplete: true,
        baseTotal: 3480,
        unconvertedCurrencies: [],
      },
      ...summary,
    },
    page: { content, size: 20, totalElements: content.length, ...page },
  }
}

const CARDS = [
  {
    id: 20,
    name: 'Cartão Roxo',
    archived: false,
    currency: 'BRL',
    limit: {
      currency: 'BRL',
      creditLimit: 10000,
      usedLimit: 0,
      availableLimit: 10000,
      utilizationPercent: 0,
    },
  },
]

const PREVIEW = {
  source: { ...NOTEBOOK, affectsAccountBalance: false },
  card: { cardId: 20, name: 'Cartão Roxo', closingDay: 10, dueDay: 17, archived: false, currency: 'BRL' },
  currency: 'BRL',
  totalAmount: 100,
  installmentCount: 1,
  firstInvoiceMonth: '2025-12',
  installments: [],
  limit: { creditLimit: 10000, availableBefore: 10000, availableAfter: 9900, sufficient: true, currency: 'BRL' },
  monthlyExpenseShift: [],
  cashFlow: {
    sourceAffectsAccountBalance: false,
    removesSourceCashEffect: false,
    invoicePaymentAccountAssigned: false,
    explanation: 'O caixa só se move quando a fatura for paga.',
  },
  forecastExplanation: 'A previsão passa a considerar as faturas geradas.',
  warnings: [],
  blockers: [],
  convertible: true,
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** `answer` decides the inventory for each query string; writes succeed. */
function stubApi(answer: (url: string) => unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/legacy-conversions/preview')) return json(PREVIEW)
      if (url.endsWith('/legacy-conversions/batch')) {
        return json({
          total: 2,
          succeeded: 1,
          alreadyConverted: 0,
          failed: 1,
          skipped: 0,
          results: [
            { transactionId: 1, status: 'SUCCESS', conversionId: 9, generatedCardPurchaseId: 77, errorCode: null, message: null },
            { transactionId: 2, status: 'FAILED', conversionId: null, generatedCardPurchaseId: null, errorCode: 'X', message: 'Limite insuficiente.' },
          ],
        })
      }
      if (method === 'POST' && url.endsWith('/legacy-conversions')) return json({ id: 9 }, 201)
      if (url.endsWith('/legacy-conversions/9')) return json({}, 404)
      if (url.includes('/legacy-conversions')) return json(answer(url))
      if (url.includes('/credit-cards')) return json(CARDS)
      return json([])
    }),
  )
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LegacyConversionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const lead = () => document.querySelector('.lc-lead')
const filterButton = () => screen.getByRole('button', { name: 'Filtrar' })
const tick = (name: string) => userEvent.click(screen.getByLabelText(`Selecionar ${name}`))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('lead sentence', () => {
  it('says what is left, with the pending value, and no counter tiles', async () => {
    stubApi(() => inventory([NOTEBOOK], { convertedCount: 5, reversedCount: 2 }))
    renderPage()
    await screen.findByRole('table')

    expect(lead()).toHaveTextContent(/^12 compras antigas para converter, R\$\s*3\.480,00\.$/)
    expect(screen.getByText(amount(/3\.480,00/))).toBeInTheDocument()
    expect(document.querySelector('.stat-card')).toBeNull()
    expect(screen.queryByText('Estornadas')).not.toBeInTheDocument()
  })

  it('uses the singular and omits the money when the payload has no totals', async () => {
    stubApi(() => inventory([NOTEBOOK], { eligibleCount: 1, pendingTotals: undefined }))
    renderPage()
    await screen.findByRole('table')

    expect(lead()).toHaveTextContent(/^1 compra antiga para converter\.$/)
  })

  it('keeps speaking of everything pending while a filter narrows the list', async () => {
    stubApi((url) => inventory(url.includes('state=') ? [] : [NOTEBOOK]))
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(filterButton())
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado da conversão'), 'BLOCKED')

    expect(await screen.findByText(/corresponde aos filtros selecionados/)).toBeInTheDocument()
    expect(lead()).toHaveTextContent(/^12 compras antigas para converter/)
  })
})

describe('folded filters', () => {
  it('opens and closes with "Filtrar", and stays open while a filter is set', async () => {
    stubApi(() => inventory([NOTEBOOK]))
    renderPage()
    await screen.findByRole('table')
    const group = () => screen.queryByRole('group', { name: 'Filtros do crédito legado' })

    expect(group()).toBeNull()
    expect(filterButton()).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(filterButton())
    expect(group()).toBeInTheDocument()
    expect(filterButton()).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(filterButton())
    expect(group()).toBeNull()

    await userEvent.click(filterButton())
    const state = () => screen.getByLabelText('Filtrar por estado da conversão')
    await userEvent.selectOptions(state(), 'ELIGIBLE')
    await screen.findByRole('table')
    await userEvent.click(filterButton())
    expect(group()).toBeInTheDocument()
    expect(filterButton()).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('done and first use', () => {
  it('says the job is done, points to Cartões and keeps the converted rows', async () => {
    stubApi(() =>
      inventory([CONVERTED], { eligibleCount: 0, convertedCount: 1, pendingTotals: undefined }),
    )
    renderPage()
    await screen.findByRole('table')

    expect(screen.getByRole('heading', { name: 'Nada mais para converter' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Cartões' })).toHaveAttribute('href', '/credit-cards')
    expect(screen.getByRole('button', { name: 'Ver conversão' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Converter selecionadas' })).toBeNull()
  })

  it('does not call a first use done', async () => {
    stubApi(() => inventory([], { eligibleCount: 0, pendingTotals: undefined }))
    renderPage()

    expect(await screen.findByText(/aguardando conversão/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Nada mais para converter' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Converter selecionadas' })).toBeNull()
    expect(lead()).toBeNull()
  })
})

/** jsdom lays nothing out: the rules are read from disk, as written. */
const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'legacy-conversions.css'),
  'utf8',
)

/** The declarations of the first rule whose selector is exactly this one. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return CSS.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1] ?? ''
}

describe('what stays in view while the list scrolls', () => {
  it('keeps the list free of a vertical scrollbar, and leaves the dialog tables alone', () => {
    expect(rule('.lc-table-host:not(.lc-table-host-dialog)')).toContain('overflow-y: hidden')
    expect(rule('.lc-table-host')).not.toContain('overflow-y')
  })

  it('pins the sentence under the shell header, outside the page header', async () => {
    stubApi(() => inventory([NOTEBOOK]))
    renderPage()
    await screen.findByRole('table')

    expect(lead()?.parentElement).toHaveClass('lc-page')
    expect(rule('.lc-lead')).toContain('position: sticky')
    expect(rule('.lc-lead')).toContain('top: var(--topbar-height)')
    expect(rule('.lc-lead')).toContain('background: var(--bg-page)')
    expect(rule('html:has(.lc-page .lc-lead)')).toContain('var(--lc-lead-height')
    expect(rule('.lc-filters-host')).not.toContain('sticky')
  })

  it('publishes the measured heights of the sentence and the bar, and removes them', async () => {
    const observers: Array<{ node: HTMLElement; fire: () => void }> = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly callback: () => void
        constructor(callback: () => void) {
          this.callback = callback
        }
        observe(node: HTMLElement) {
          observers.push({ node, fire: this.callback })
        }
        disconnect() {}
      },
    )
    stubApi(() => inventory([NOTEBOOK]))
    const view = renderPage()
    await screen.findByRole('table')
    const root = document.documentElement.style

    for (const [selector, height] of [
      ['.lc-lead', 72],
      ['.lc-bar', 123],
    ] as const) {
      const observed = observers.find((entry) => entry.node.matches(selector))!
      Object.defineProperty(observed.node, 'offsetHeight', { value: height })
      act(() => observed.fire())
    }
    expect(root.getPropertyValue('--lc-lead-height')).toBe('72px')
    expect(root.getPropertyValue('--lc-bar-height')).toBe('123px')
    expect(rule('html:has(.lc-bar)')).toContain('var(--lc-bar-height')
    expect(rule('.lc-page:has(.lc-bar)')).toContain('var(--lc-bar-height')

    view.unmount()
    expect(root.getPropertyValue('--lc-lead-height')).toBe('')
    expect(root.getPropertyValue('--lc-bar-height')).toBe('')
  })
})

describe('selection column', () => {
  const selectAll = () => screen.queryByLabelText('Selecionar todas as elegíveis da página')

  it('is gone when nothing is left to convert', async () => {
    stubApi(() =>
      inventory([CONVERTED], { eligibleCount: 0, convertedCount: 1, pendingTotals: undefined }),
    )
    renderPage()
    await screen.findByRole('table')

    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(document.querySelector('td[data-select]')).toBeNull()
    expect(screen.getAllByRole('columnheader')).toHaveLength(5)
  })

  it('stays while something is pending, even if the rows shown cannot be ticked', async () => {
    stubApi(() => inventory([CONVERTED], { eligibleCount: 3, convertedCount: 1 }))
    renderPage()
    await screen.findByRole('table')

    expect(selectAll()).toBeDisabled()
    expect(screen.getByLabelText('Selecionar Mochila')).toBeDisabled()
    expect(screen.getAllByRole('columnheader')).toHaveLength(6)
  })
})

describe('action bar and selection', () => {
  const both = () => inventory([NOTEBOOK, COURSE])

  it('stays in view with nothing ticked, its actions off', async () => {
    stubApi(both)
    renderPage()
    await screen.findByRole('table')

    expect(screen.getByText('Nenhuma transação selecionada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Limpar seleção' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Converter selecionadas' })).toBeDisabled()
  })

  it('notes the batch limit and stops ticking there', async () => {
    const many = Array.from({ length: 51 }, (_, index) => item(100 + index, `Compra ${index}`))
    stubApi(() => inventory(many))
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(screen.getByLabelText('Selecionar todas as elegíveis da página'))

    expect(screen.getByText('50 transações selecionadas (máximo de 50 por lote)')).toBeInTheDocument()
    expect(screen.getByLabelText('Selecionar Compra 50')).toBeDisabled()
  })

  it('keeps the selection across a page change', async () => {
    stubApi((url) =>
      url.includes('page=1')
        ? inventory([PHONE], {}, { page: 1, totalPages: 2 })
        : inventory([NOTEBOOK], {}, { page: 0, totalPages: 2 }),
    )
    renderPage()
    await screen.findByRole('table')
    await tick('Notebook')
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))

    await screen.findByText('Fone')
    expect(screen.getByText('1 transação selecionada')).toBeInTheDocument()
  })

  it('keeps the selection across a filter change', async () => {
    stubApi((url) => (url.includes('state=') ? inventory([PHONE]) : inventory([NOTEBOOK])))
    renderPage()
    await screen.findByRole('table')
    await tick('Notebook')
    await userEvent.click(filterButton())
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado da conversão'), 'ELIGIBLE')

    await screen.findByText('Fone')
    expect(screen.getByText('1 transação selecionada')).toBeInTheDocument()
  })

  it('clears the selection after a single conversion', async () => {
    stubApi(both)
    renderPage()
    await screen.findByRole('table')
    await tick('Curso')
    await userEvent.click(screen.getAllByRole('button', { name: 'Converter' })[0])
    await userEvent.click(await screen.findByRole('button', { name: 'Avançar' }))
    await userEvent.selectOptions(await screen.findByLabelText('Cartão que receberá a compra'), '20')
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Avançar' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Avançar' }))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Confirmar e criar compra real no cartão' }),
    )

    await waitFor(() =>
      expect(screen.getByText('Nenhuma transação selecionada')).toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Selecionar Curso')).not.toBeChecked()
  })

  it('clears the selection after a batch that converts only some', async () => {
    stubApi(both)
    renderPage()
    await screen.findByRole('table')
    await tick('Notebook')
    await tick('Curso')
    await userEvent.click(screen.getByRole('button', { name: 'Converter selecionadas' }))
    await screen.findAllByRole('option', { name: /Cartão Roxo/ })
    for (const select of screen.getAllByLabelText('Cartão')) {
      await userEvent.selectOptions(select, '20')
    }
    await userEvent.click(screen.getByRole('button', { name: 'Calcular faturas' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Converter 2 transações' }))
    expect(await screen.findByText('Limite insuficiente.')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Fechar', { selector: 'button' }))

    expect(screen.getByText('Nenhuma transação selecionada')).toBeInTheDocument()
    expect(screen.getByLabelText('Selecionar Notebook')).not.toBeChecked()
    expect(screen.getByLabelText('Selecionar Curso')).not.toBeChecked()
  })
})
