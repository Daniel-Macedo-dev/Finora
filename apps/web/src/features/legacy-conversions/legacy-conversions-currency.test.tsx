import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { amount } from '../../test/money'
import { screen, within } from '../../test/screen'
import LegacyConversionsPage from './LegacyConversionsPage'
import LegacyConversionDetail from './LegacyConversionDetail'
import LegacyBatchConversion from './LegacyBatchConversion'
import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { ConversionInventoryItem } from './types'

/* ---------- fixtures ---------- */

const USD_ITEM: ConversionInventoryItem = {
  transactionId: 201,
  description: 'Assinatura anual nos EUA',
  amount: 1250,
  currency: 'USD',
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

const JPY_ITEM: ConversionInventoryItem = {
  ...USD_ITEM,
  transactionId: 202,
  description: 'Passagem de trem em Tóquio',
  amount: 1200,
  currency: 'JPY',
}

function totals(overrides: Partial<CurrencyTotals>): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [],
    homogeneous: true,
    homogeneousCurrency: null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: [],
    ...overrides,
  }
}

const MIXED_TOTALS = totals({
  byCurrency: [
    { amount: 1250, currency: 'USD' },
    { amount: 1200, currency: 'JPY' },
  ],
  homogeneous: false,
  unconvertedCurrencies: ['USD', 'JPY'],
})

const USD_ONLY_TOTALS = totals({
  byCurrency: [{ amount: 1250, currency: 'USD' }],
  homogeneousCurrency: 'USD',
  nativeTotal: 1250,
  unconvertedCurrencies: ['USD'],
})

function inventory(items: ConversionInventoryItem[], pendingTotals?: CurrencyTotals) {
  return {
    summary: {
      eligibleCount: items.length,
      convertedCount: 0,
      reversedCount: 0,
      pendingAmount: 2450,
      ...(pendingTotals ? { pendingTotals } : {}),
    },
    page: { content: items, page: 0, size: 20, totalElements: items.length, totalPages: 1 },
  }
}

function card(id: number, name: string, currency: CurrencyCode, available: number) {
  return {
    id,
    name,
    archived: false,
    currency,
    limit: {
      currency,
      creditLimit: available,
      usedLimit: 0,
      availableLimit: available,
      utilizationPercent: 0,
    },
  }
}

const BRL_CARD = card(10, 'Cartão Nacional', 'BRL', 8000)
const USD_CARD = card(20, 'Cartão Global', 'USD', 10000)
const JPY_CARD = card(30, 'Cartão Tóquio', 'JPY', 500000)

const INVOICE_MONTHS = ['2025-12', '2026-01', '2026-02']

function previewFor(
  source: ConversionInventoryItem,
  cardFixture: ReturnType<typeof card>,
  overrides: Record<string, unknown> = {},
) {
  const installment = source.amount / 3
  return {
    source: {
      transactionId: source.transactionId,
      description: source.description,
      amount: source.amount,
      date: source.date,
      category: source.category,
      accountName: null,
      affectsAccountBalance: false,
    },
    card: {
      cardId: cardFixture.id,
      name: cardFixture.name,
      closingDay: 10,
      dueDay: 17,
      archived: false,
      currency: cardFixture.currency,
    },
    currency: source.currency,
    totalAmount: source.amount,
    installmentCount: 3,
    firstInvoiceMonth: '2025-12',
    installments: [1, 2, 3].map((sequenceNumber) => ({
      sequenceNumber,
      totalInstallments: 3,
      amount: installment,
      // Dec 2025, Jan 2026, Feb 2026: always a real calendar month.
      invoiceMonth: INVOICE_MONTHS[sequenceNumber - 1],
      closingDate: `${INVOICE_MONTHS[sequenceNumber - 1]}-10`,
      dueDate: `${INVOICE_MONTHS[sequenceNumber - 1]}-17`,
      invoiceExists: false,
      invoiceStatus: null,
      invoiceAmountPaid: null,
    })),
    limit: {
      creditLimit: cardFixture.limit.creditLimit,
      availableBefore: cardFixture.limit.availableLimit,
      availableAfter: cardFixture.limit.availableLimit - source.amount,
      sufficient: true,
      currency: cardFixture.currency,
    },
    monthlyExpenseShift: [
      { month: '2025-11', delta: -source.amount },
      { month: '2025-12', delta: installment },
    ],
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
    ...overrides,
  }
}

function conversionOf(currency: CurrencyCode, amount: number) {
  return {
    id: 7,
    sourceTransactionId: 201,
    sourceDescription: 'Compra antiga',
    amount,
    currency,
    originalTransactionDate: '2025-11-20',
    cardPurchaseId: 55,
    cardId: 20,
    cardName: 'Cartão Global',
    effectivePurchaseDate: '2025-11-20',
    installmentCount: 1,
    firstInvoiceMonth: '2025-12',
    status: 'ACTIVE',
    convertedAt: '2026-07-01T12:00:00Z',
    reversedAt: null,
    reversalReason: null,
    reversible: true,
    reversalBlockedCode: null,
    reversalBlockedMessage: null,
  }
}

/* ---------- harness ---------- */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface Api {
  inventory?: unknown
  cards?: unknown[]
  preview?: unknown
  conversion?: unknown
}

function mockApi({ inventory: inv, cards = [], preview, conversion }: Api) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.endsWith('/legacy-conversions/preview')) {
        return jsonResponse(preview)
      }
      if (url.endsWith('/legacy-conversions/7')) {
        return jsonResponse(conversion)
      }
      if (url.includes('/legacy-conversions?') || url.endsWith('/legacy-conversions')) {
        return jsonResponse(inv)
      }
      if (url.includes('/credit-cards')) {
        return jsonResponse(cards)
      }
      if (url.includes('/categories')) {
        return jsonResponse([{ id: 1, name: 'Compras', type: 'EXPENSE', active: true, isDefault: true }])
      }
      return jsonResponse([])
    }),
  )
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** `US$ 1.250,00`; the space after the symbol is a no-break space. */
const USD_1250 = /US\$\s*1\.250,00/
/** Yen has no centavos: `JP¥ 1.200`, never `1.200,00`. */
const JPY_1200 = /¥\s*1\.200(?!,)/

/** Opens the wizard of the only eligible row, on its first step (source facts). */
async function openWizard(source: ConversionInventoryItem) {
  renderWithProviders(<LegacyConversionsPage />)
  await screen.findByText(source.description)
  await userEvent.click(screen.getByRole('button', { name: 'Converter' }))
  await screen.findByText('Valor histórico')
}

/** From the source facts, picks a card and moves on to the schedule preview. */
async function pickCardAndAdvance(cardId: number) {
  await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
  await userEvent.selectOptions(
    await screen.findByLabelText('Cartão que receberá a compra'),
    String(cardId),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
}

/* ---------- inventory page ---------- */

describe('LegacyConversionsPage currencies', () => {
  it('shows each row in its own currency, yen without centavos', async () => {
    mockApi({ inventory: inventory([USD_ITEM, JPY_ITEM], MIXED_TOTALS) })
    renderWithProviders(<LegacyConversionsPage />)

    await screen.findByText('Assinatura anual nos EUA')
    const table = screen.getByRole('table')
    const usdRow = within(table).getByText('Assinatura anual nos EUA').closest('tr')!
    const jpyRow = within(table).getByText('Passagem de trem em Tóquio').closest('tr')!

    expect(usdRow).toHaveTextContent(USD_1250)
    expect(usdRow).not.toHaveTextContent('R$')
    expect(jpyRow).toHaveTextContent(JPY_1200)
    expect(jpyRow).not.toHaveTextContent('1.200,00')
    expect(jpyRow).not.toHaveTextContent('R$')
  })

  it('lists the pending value per currency, with no consolidated total, when mixed', async () => {
    mockApi({ inventory: inventory([USD_ITEM, JPY_ITEM], MIXED_TOTALS) })
    renderWithProviders(<LegacyConversionsPage />)

    const label = await screen.findByText(/compras antigas para converter/)
    const stat = label.closest('.lc-lead') as HTMLElement
    expect(within(stat).getByText(amount(USD_1250))).toBeInTheDocument()
    expect(within(stat).getByText(amount(JPY_1200))).toBeInTheDocument()
    expect(within(stat).getByRole('note')).toHaveTextContent(/Sem total consolidado/)
    // The plain pendingAmount (2450) adds dollars and yen: it never appears.
    expect(stat).not.toHaveTextContent('2.450')
  })

  it('says out loud that a homogeneous foreign figure is not in reais', async () => {
    mockApi({ inventory: inventory([USD_ITEM], USD_ONLY_TOTALS) })
    renderWithProviders(<LegacyConversionsPage />)

    const label = await screen.findByText(/compra antiga para converter/)
    const stat = label.closest('.lc-lead') as HTMLElement
    expect(within(stat).getByText(amount(USD_1250))).toBeInTheDocument()
    expect(within(stat).getByText('Valor em USD, não em BRL')).toBeInTheDocument()
  })

  it('shows no pending figure, and no invented currency, when the payload has no pendingTotals', async () => {
    mockApi({ inventory: inventory([USD_ITEM]) })
    renderWithProviders(<LegacyConversionsPage />)

    const label = await screen.findByText(/compra antiga para converter/)
    expect(label.closest('.lc-lead')!.querySelector('[data-money]')).toBeNull()
    expect(screen.queryByText('Valor histórico pendente')).not.toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
    expect(screen.queryByText(/2\.450/)).not.toBeInTheDocument()
  })
})

/* ---------- detail ---------- */

describe('LegacyConversionDetail currencies', () => {
  it('shows the converted amount in the conversion currency', async () => {
    mockApi({ conversion: conversionOf('USD', 1250) })
    renderWithProviders(<LegacyConversionDetail conversionId={7} onClose={vi.fn()} />)

    const label = await screen.findByText('Valor')
    expect(label.closest('div')).toHaveTextContent(USD_1250)
  })

  it('renders a yen conversion without centavos', async () => {
    mockApi({ conversion: conversionOf('JPY', 1200) })
    renderWithProviders(<LegacyConversionDetail conversionId={7} onClose={vi.fn()} />)

    const label = await screen.findByText('Valor')
    expect(label.closest('div')).toHaveTextContent(JPY_1200)
    expect(label.closest('div')).not.toHaveTextContent('1.200,00')
  })
})

/* ---------- wizard ---------- */

describe('LegacyConversionWizard currencies', () => {
  it('shows the source value in its currency and disables cards in another currency, with the reason', async () => {
    mockApi({
      inventory: inventory([USD_ITEM], USD_ONLY_TOTALS),
      cards: [BRL_CARD, USD_CARD],
      preview: previewFor(USD_ITEM, USD_CARD),
    })
    await openWizard(USD_ITEM)

    expect(screen.getByText('Valor histórico').closest('div')).toHaveTextContent(USD_1250)
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))

    const brlOption = await screen.findByRole('option', { name: /Cartão Nacional/ })
    expect(brlOption).toBeDisabled()
    expect(brlOption).toHaveTextContent('cartão em BRL; a compra é em USD')
    expect(screen.getByRole('option', { name: /Cartão Global/ })).toBeEnabled()
  })

  it('explains the currency restriction on step 2 when some card is in another currency', async () => {
    mockApi({
      inventory: inventory([USD_ITEM], USD_ONLY_TOTALS),
      cards: [BRL_CARD, USD_CARD],
      preview: previewFor(USD_ITEM, USD_CARD),
    })
    await openWizard(USD_ITEM)
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))

    await screen.findByRole('option', { name: /Cartão Nacional/ })
    expect(screen.getByText(/A compra original é em USD/)).toBeVisible()
  })

  it('hides the currency restriction note on step 2 when every card matches the source currency', async () => {
    mockApi({
      inventory: inventory([USD_ITEM], USD_ONLY_TOTALS),
      cards: [USD_CARD],
      preview: previewFor(USD_ITEM, USD_CARD),
    })
    await openWizard(USD_ITEM)
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))

    await screen.findByRole('option', { name: /Cartão Global/ })
    expect(screen.queryByText(/A compra original é em USD/)).not.toBeInTheDocument()
  })

  it('renders installments, total, limit and monthly shift in the source currency', async () => {
    mockApi({
      inventory: inventory([USD_ITEM], USD_ONLY_TOTALS),
      cards: [BRL_CARD, USD_CARD],
      preview: previewFor(USD_ITEM, USD_CARD),
    })
    await openWizard(USD_ITEM)
    await pickCardAndAdvance(20)

    // Step 3: schedule.
    expect((await screen.findAllByText(amount(/US\$\s*416,67/))).length).toBeGreaterThanOrEqual(3)
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()

    // Step 4: limit (the card's currency) and monthly shift (the source's).
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    const before = (await screen.findByText('Limite disponível antes')).closest('.stat-card')!
    expect(before).toHaveTextContent(/US\$\s*10\.000,00/)
    const after = screen.getByText('Limite disponível depois').closest('.stat-card')!
    expect(after).toHaveTextContent(/US\$\s*8\.750,00/)
    const shiftTable = screen
      .getByRole('heading', { name: 'Redistribuição mensal da despesa' })
      .nextElementSibling as HTMLElement
    expect(within(shiftTable).getByText(amount(/^-US\$\s*1\.250,00$/))).toBeInTheDocument()
    expect(within(shiftTable).getByText(amount(/^US\$\s*416,67$/))).toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()

    // Step 5: total.
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    const total = (await screen.findByText('Valor total')).closest('div')!
    expect(total).toHaveTextContent(USD_1250)
  })

  it('renders a yen schedule, limit and total without centavos', async () => {
    mockApi({
      inventory: inventory([JPY_ITEM]),
      cards: [BRL_CARD, JPY_CARD],
      preview: previewFor(JPY_ITEM, JPY_CARD),
    })
    await openWizard(JPY_ITEM)
    await pickCardAndAdvance(30)

    expect((await screen.findAllByText(amount(/¥\s*400(?!,)/))).length).toBeGreaterThanOrEqual(3)

    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    const before = (await screen.findByText('Limite disponível antes')).closest('.stat-card')!
    expect(before).toHaveTextContent(/¥\s*500\.000(?!,)/)
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))
    const total = (await screen.findByText('Valor total')).closest('div')!
    expect(total).toHaveTextContent(JPY_1200)

    expect(document.body.textContent).not.toMatch(/¥\s*[\d.]+,\d\d/)
  })

  it('explains in words why the limit after the purchase is missing when currencies differ', async () => {
    mockApi({
      inventory: inventory([USD_ITEM]),
      // Both cards stay enabled here: the card chosen is the one the preview names.
      cards: [USD_CARD],
      preview: previewFor(USD_ITEM, BRL_CARD, {
        limit: {
          creditLimit: 8000,
          availableBefore: 8000,
          availableAfter: null,
          sufficient: false,
          currency: 'BRL',
        },
        convertible: false,
        blockers: [
          {
            code: 'LEGACY_CONVERSION_CURRENCY_MISMATCH',
            message: 'O cartão é em BRL e a compra original é em USD.',
          },
        ],
      }),
    })
    await openWizard(USD_ITEM)
    await pickCardAndAdvance(20)
    await screen.findByText('O cartão é em BRL e a compra original é em USD.')
    await userEvent.click(screen.getByRole('button', { name: 'Avançar' }))

    const before = (await screen.findByText('Limite disponível antes')).closest('.stat-card')!
    expect(before).toHaveTextContent(/R\$\s*8\.000,00/)
    const after = screen.getByText('Limite disponível depois').closest('.stat-card') as HTMLElement
    expect(after).toHaveTextContent(
      'Não calculado: o cartão é em BRL e a compra é em USD.',
    )
    expect(after.querySelector('.stat-value')).toBeNull()
    expect(after).not.toHaveTextContent('NaN')
    expect(after).not.toHaveTextContent('—')
  })
})

/* ---------- batch ---------- */

describe('LegacyBatchConversion currencies', () => {
  it('shows each source in its currency and refuses cards in another currency', async () => {
    mockApi({ cards: [BRL_CARD, USD_CARD, JPY_CARD] })
    renderWithProviders(
      <LegacyBatchConversion
        sources={[USD_ITEM, JPY_ITEM]}
        onClose={vi.fn()}
        onFinished={vi.fn()}
      />,
    )

    const items = await screen.findAllByRole('listitem')
    const usd = items.find((li) => li.textContent?.includes('Assinatura anual nos EUA'))!
    const jpy = items.find((li) => li.textContent?.includes('Passagem de trem em Tóquio'))!
    expect(usd).toHaveTextContent(USD_1250)
    expect(jpy).toHaveTextContent(JPY_1200)
    expect(jpy).not.toHaveTextContent('1.200,00')

    await screen.findAllByRole('option', { name: /Cartão Global/ })
    const usdOptions = within(usd).getAllByRole('option')
    const usdGlobal = usdOptions.find((o) => o.textContent?.includes('Cartão Global'))!
    const usdTokyo = usdOptions.find((o) => o.textContent?.includes('Cartão Tóquio'))!
    expect(usdGlobal).toBeEnabled()
    expect(usdTokyo).toBeDisabled()
    expect(usdTokyo).toHaveTextContent('cartão em JPY; a compra é em USD')

    const jpyOptions = within(jpy).getAllByRole('option')
    expect(jpyOptions.find((o) => o.textContent?.includes('Cartão Tóquio'))).toBeEnabled()
    expect(jpyOptions.find((o) => o.textContent?.includes('Cartão Global'))).toBeDisabled()
  })
})

/* ---------- folder guard ---------- */

describe('legacy-conversions currency guard', () => {
  const sources = import.meta.glob('./*.{ts,tsx}', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  const productionFiles = Object.entries(sources).filter(([path]) => !/\.test\.tsx?$/.test(path))

  it('inspects the production files of the folder', () => {
    const names = productionFiles.map(([path]) => path)
    expect(names).toEqual(
      expect.arrayContaining([
        './LegacyConversionsPage.tsx',
        './LegacyConversionDetail.tsx',
        './LegacyConversionWizard.tsx',
        './LegacyBatchConversion.tsx',
        './types.ts',
      ]),
    )
    expect(names.some((path) => path.includes('.test.'))).toBe(false)
  })

  it('never uses formatBRL', () => {
    const offenders = productionFiles
      .filter(([, content]) => content.includes('formatBRL'))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('never renders <Money> without a currency', () => {
    const offenders: string[] = []
    for (const [path, content] of productionFiles) {
      for (const tag of content.match(/<Money\b[^>]*>/g) ?? []) {
        if (!/\bcurrency=/.test(tag)) {
          offenders.push(`${path}: ${tag.replace(/\s+/g, ' ')}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
