import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amount } from '../../test/money'
import { screen, within } from '../../test/screen'
import LegacyConversionsPage from './LegacyConversionsPage'
import type { ConversionInventoryItem } from './types'

/**
 * Refinement of the legacy-credit screens: every filter has a visible label, the
 * month and dates are pt-BR text fields (a native date control speaks the
 * browser's locale), the wizard shows its preview warnings as ONE notice with a
 * list and a compact stepper, and the row action is a quiet button that keeps
 * its short name.
 */

const ITEM: ConversionInventoryItem = {
  transactionId: 101,
  description: 'Compra antiga no crédito',
  amount: 12345.67,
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

const INVENTORY = {
  summary: { eligibleCount: 1, convertedCount: 0, reversedCount: 0, pendingAmount: 0 },
  page: { content: [ITEM], page: 0, size: 20, totalElements: 1, totalPages: 1 },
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

/** The API's own words, including a raw `%s` the API card fixes: shown as they came. */
const WARNINGS = [
  { code: 'MONTHLY_REDISTRIBUTION', message: 'A despesa muda de mês.' },
  { code: 'FIRST_INVOICE_CLOSED', message: 'A fatura de %s já fechou.' },
  { code: 'INVOICE_CREATED', message: 'Uma fatura será criada.' },
]

const PREVIEW = {
  source: {
    transactionId: 101,
    description: ITEM.description,
    amount: ITEM.amount,
    currency: 'BRL',
    date: ITEM.date,
    category: ITEM.category,
    accountName: null,
    affectsAccountBalance: false,
  },
  card: { cardId: 20, name: 'Cartão Roxo', closingDay: 10, dueDay: 17, archived: false, currency: 'BRL' },
  currency: 'BRL',
  totalAmount: ITEM.amount,
  installmentCount: 1,
  firstInvoiceMonth: '2025-12',
  installments: [
    {
      sequenceNumber: 1,
      totalInstallments: 1,
      amount: ITEM.amount,
      invoiceMonth: '2025-12',
      closingDate: '2025-12-10',
      dueDate: '2025-12-17',
      invoiceExists: false,
      invoiceStatus: null,
      invoiceAmountPaid: null,
    },
  ],
  limit: { creditLimit: 10000, availableBefore: 10000, availableAfter: 9900, sufficient: true, currency: 'BRL' },
  monthlyExpenseShift: [{ month: '2025-11', delta: -ITEM.amount }],
  cashFlow: {
    sourceAffectsAccountBalance: false,
    removesSourceCashEffect: false,
    invoicePaymentAccountAssigned: false,
    explanation: 'O caixa só se move quando a fatura for paga.',
  },
  forecastExplanation: 'A previsão passa a considerar as faturas geradas.',
  warnings: WARNINGS,
  blockers: [],
  convertible: true,
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function stubApi() {
  const urls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.endsWith('/legacy-conversions/preview')) {
        return json(PREVIEW)
      }
      if (url.includes('/legacy-conversions')) {
        return json(INVENTORY)
      }
      if (url.includes('/credit-cards')) {
        return json(CARDS)
      }
      return json([])
    }),
  )
  return urls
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

async function openFilters() {
  await userEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
}

/** Chromium's Esc: the keydown and, unless refused, the dialog's `cancel`. */
function pressEscape(dialog: HTMLElement) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('legacy credit filter bar', () => {
  it('labels every filter where people can read it', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    const group = screen.getByRole('group', { name: 'Filtros do crédito legado' })
    for (const label of ['Mês', 'De', 'Até', 'Categoria', 'Estado', 'Valor mínimo', 'Valor máximo']) {
      const visible = within(group).getByText(label, { selector: 'label' })
      expect(visible).toBeVisible()
      // The visible label points at a control of the bar.
      const control = document.getElementById(visible.getAttribute('for') ?? '')
      expect(control).not.toBeNull()
      expect(group.contains(control)).toBe(true)
    }
  })

  it('shows the month and the dates the pt-BR way, whatever the browser locale is', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    expect(screen.getByLabelText('Filtrar por mês')).toHaveAttribute('placeholder', 'mm/aaaa')
    expect(screen.getByLabelText('Filtrar por mês')).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('De (data inicial)')).toHaveAttribute('placeholder', 'dd/mm/aaaa')
    expect(screen.getByLabelText('Até (data final)')).toHaveAttribute('placeholder', 'dd/mm/aaaa')
  })

  it('filters by the ISO value of what was typed', async () => {
    const urls = stubApi()
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    await userEvent.type(screen.getByLabelText('Filtrar por mês'), '10/2025')
    await waitFor(() => expect(urls.some((url) => url.includes('month=2025-10'))).toBe(true))

    await userEvent.type(screen.getByLabelText('De (data inicial)'), '15/03/2025')
    await waitFor(() => expect(urls.some((url) => url.includes('from=2025-03-15'))).toBe(true))
  })

  it('keeps the filter bar, the typed text and the focus while the next inventory page loads', async () => {
    // The query for "state only" is the one held back: it is a key not seen before,
    // reached when the Mês text turns partial and its value goes back to ''.
    let release: (response: Response) => void = () => {}
    const held = new Promise<Response>((resolve) => {
      release = resolve
    })
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        urls.push(url)
        if (url.includes('/legacy-conversions')) {
          if (url.includes('state=ELIGIBLE') && !url.includes('month=')) {
            return held
          }
          return json(INVENTORY)
        }
        return json([])
      }),
    )
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    const month = screen.getByLabelText('Filtrar por mês')
    await userEvent.type(month, '10/2025')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado da conversão'), 'ELIGIBLE')
    await waitFor(() =>
      expect(urls.some((url) => url.includes('month=2025-10') && url.includes('state=ELIGIBLE'))).toBe(
        true,
      ),
    )
    await screen.findByRole('table')

    // One digit less: the month is partial, its filter value is '' and a new query starts.
    await userEvent.type(month, '{Backspace}')
    await waitFor(() =>
      expect(urls.some((url) => url.includes('state=ELIGIBLE') && !url.includes('month='))).toBe(true),
    )

    expect(month).toBeInTheDocument()
    expect(screen.getByLabelText('Filtrar por mês')).toBe(month)
    expect(month).toHaveValue('10/202')
    expect(month).toHaveFocus()
    expect(document.activeElement).toBe(month)
    expect(document.querySelector('.lc-loading')).toBeNull()
    expect(screen.getByRole('group', { name: 'Filtros do crédito legado' })).toBeInTheDocument()

    release(json(INVENTORY))
    await waitFor(() => expect(month).toHaveValue('10/202'))
    expect(month).toHaveFocus()
  })

  it('freezes pagination and row actions while the next page loads', async () => {
    let release: (response: Response) => void = () => {}
    const held = new Promise<Response>((resolve) => {
      release = resolve
    })
    const twoPages = {
      ...INVENTORY,
      page: { ...INVENTORY.page, totalElements: 2, totalPages: 2 },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/legacy-conversions')) {
          return url.includes('page=1') ? held : json(twoPages)
        }
        return json([])
      }),
    )
    renderPage()
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Atualizando…')
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Converter' })).toBeDisabled()
    expect(screen.getByLabelText('Selecionar todas as elegíveis da página')).toBeDisabled()
    expect(screen.getByLabelText('Selecionar Compra antiga no crédito')).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Compras antigas no crédito' })).toHaveAttribute(
      'aria-busy',
      'true',
    )

    release(json({ ...twoPages, page: { ...twoPages.page, page: 1 } }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says how to write a date once the field is left unreadable', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    const from = screen.getByLabelText('De (data inicial)')
    await userEvent.type(from, '31/02/2025')
    expect(screen.queryByText('Use dd/mm/aaaa.')).not.toBeInTheDocument()
    await userEvent.tab()
    expect(await screen.findByText('Use dd/mm/aaaa.')).toBeInTheDocument()
    expect(from).toHaveAttribute('aria-invalid', 'true')
  })

  it('a day picked after an unreadable date takes the message away and filters by it', { timeout: 20_000 }, async () => {
    const urls = stubApi()
    renderPage()
    await screen.findByRole('table')
    await openFilters()

    const from = screen.getByLabelText<HTMLInputElement>('De (data inicial)')
    await userEvent.type(from, '31/02/2025')
    await userEvent.tab()
    expect(await screen.findByText('Use dd/mm/aaaa.')).toBeInTheDocument()

    // With nothing readable written, the calendar opens on the current month.
    await userEvent.click(screen.getAllByRole('button', { name: 'Abrir calendário' })[0])
    const grid = await screen.findByRole('grid')
    await userEvent.click(within(grid).getAllByRole('button', { name: /\b10 de / })[0])

    await waitFor(() => expect(screen.queryByText('Use dd/mm/aaaa.')).not.toBeInTheDocument())
    expect(from).not.toHaveAttribute('aria-invalid')
    const [day, month, year] = from.value.split('/')
    expect(day).toBe('10')
    await waitFor(() => expect(urls.some((url) => url.includes(`from=${year}-${month}-10`))).toBe(true))
  })
})

// The batch dialog keeps no record of its own of what was changed: only the
// picked day counting as typed makes it ask.
describe('legacy batch conversion', () => {
  it('asks before Esc discards a day picked in the calendar', { timeout: 20_000 }, async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(screen.getByLabelText('Selecionar todas as elegíveis da página'))
    const openBatch = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Converter selecionadas' }))
      return screen.findByRole('dialog', { name: 'Converter em lote' })
    }

    // With nothing picked there is nothing to lose: Esc just closes.
    pressEscape(await openBatch())
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Converter em lote' })).toBeNull())

    const dialog = await openBatch()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Abrir calendário' }))
    const grid = await screen.findByRole('grid')
    await userEvent.click(within(grid).getAllByRole('button', { name: /\b10 de / })[0])
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())
    expect(within(dialog).getByLabelText('Data efetiva')).toHaveValue('10/11/2025')

    pressEscape(dialog)

    expect(screen.getByRole('alertdialog', { name: 'Descartar o que você preencheu?' })).toBeInTheDocument()
  })
})

describe('legacy credit rows', () => {
  it('keeps the row action short and quiet, and tells which purchase it is for', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')

    const button = screen.getByRole('button', { name: 'Converter' })
    expect(button).toHaveClass('lc-row-action')
    expect(button).not.toHaveClass('btn-primary')
    expect(button).not.toHaveClass('btn-secondary')
    const described = button.getAttribute('aria-describedby')
    expect(described).not.toBeNull()
    expect(document.getElementById(described ?? '')).toHaveTextContent(ITEM.description)
  })

  it('does not paint every amount red', async () => {
    stubApi()
    renderPage()
    const table = within(await screen.findByRole('table'))
    const figure = table.getByText(amount(/12\.345,67/))
    expect(figure).not.toHaveAttribute('data-tone')
  })
})

describe('legacy conversion wizard', () => {
  async function openSchedule() {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Converter' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Avançar' }))
    await userEvent.selectOptions(await screen.findByLabelText('Cartão que receberá a compra'), '20')
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
  }

  it('marks the current step and keeps the five names short', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Converter' }))

    const steps = within(await screen.findByRole('list', { name: 'Etapas da conversão' }))
    const items = steps.getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Origem',
      'Cartão',
      'Parcelas',
      'Impacto',
      'Confirmar',
    ])
    expect(items[0]).toHaveAttribute('aria-current', 'step')
    expect(items.filter((item) => item.hasAttribute('aria-current'))).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    const after = within(screen.getByRole('list', { name: 'Etapas da conversão' })).getAllByRole('listitem')
    expect(after[1]).toHaveAttribute('aria-current', 'step')
    expect(after[0]).not.toHaveAttribute('aria-current')
  })

  it('shows the effective date the pt-BR way', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Converter' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Avançar' }))

    const date = await screen.findByLabelText('Data efetiva da compra')
    expect(date).toHaveValue('20/11/2025')
    expect(date).toHaveAttribute('type', 'text')
  })

  it('gathers every preview warning in one notice, word for word', async () => {
    await openSchedule()

    await screen.findByText('Uma fatura será criada.')
    const notices = document.querySelectorAll('.lc-notice')
    expect(notices).toHaveLength(1)

    const notice = within(notices[0] as HTMLElement)
    expect(notice.getByText('Pontos de atenção')).toBeInTheDocument()
    expect(notice.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      WARNINGS.map((warning) => warning.message),
    )
    // The API's text is not edited or masked, raw placeholder included.
    expect(notice.getByText('A fatura de %s já fechou.')).toBeInTheDocument()
  })
})
