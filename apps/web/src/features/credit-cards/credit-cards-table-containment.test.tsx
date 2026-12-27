/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditCardDetailPage from './CreditCardDetailPage'
import InvoiceDetailPage from './InvoiceDetailPage'

/**
 * A table of user text never widens the page. Every `.cc-table` sits inside a
 * local `.table-wrap` (only the wrapper may scroll sideways, so it is a
 * keyboard-focusable named region), and a badge that carries user text clips
 * with an ellipsis while its full text stays in the DOM and in the title. In
 * table mode a word is never broken; only the stacked rows may break one.
 * jsdom has no layout, so these tests hold the markup and stylesheet contract;
 * the pixels are measured in the browser.
 */

// Vitest hands back an empty string for `.css?raw`, so the source is read from disk.
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'credit-cards.css'),
  'utf8',
)

/** The stylesheet without its stacked-rows `@container` blocks (under 640px). */
function withoutStackedBlocks(source: string): string {
  let out = ''
  let i = 0
  while (i < source.length) {
    const at = source.indexOf('@container', i)
    if (at === -1) {
      out += source.slice(i)
      break
    }
    out += source.slice(i, at)
    const open = source.indexOf('{', at)
    let depth = 0
    let end = open
    for (; end < source.length; end += 1) {
      if (source[end] === '{') depth += 1
      if (source[end] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    const block = source.slice(at, end + 1)
    const prelude = source.slice(at, open)
    if (!/\(max-width:\s*(40rem|639\.98px)\)/.test(prelude)) out += block
    i = end + 1
  }
  return out
}

/** Every rule outside the stacked blocks whose selector names the description text. */
function descriptionRulesInTableMode(): string[] {
  const rules = [...withoutStackedBlocks(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  return rules
    .filter(([, selector]) => selector.includes('cc-desc-text'))
    .map(([, selector, body]) => `${selector.trim()} { ${body.trim()} }`)
}

const LONG_CATEGORY = 'Equipamentos de informática e acessórios de escritório'

const INVOICE = {
  id: 9,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: '2031-03',
  closingDate: '2031-03-10',
  dueDate: '2031-03-17',
  status: 'PARTIALLY_PAID',
  purchaseTotal: 300,
  adjustmentsNet: 10,
  invoiceTotal: 310,
  amountPaid: 110,
  outstandingAmount: 200,
  installmentCount: 1,
}

/** A paid one (lands in the history table) and an overdue one (its own table). */
const PAID_INVOICE = {
  ...INVOICE,
  id: 8,
  referenceMonth: '2031-02',
  closingDate: '2031-02-10',
  dueDate: '2031-02-17',
  status: 'PAID',
  amountPaid: 310,
  outstandingAmount: 0,
}

const OVERDUE_INVOICE = {
  ...INVOICE,
  id: 7,
  referenceMonth: '2031-01',
  closingDate: '2031-01-10',
  dueDate: '2031-01-17',
  status: 'OVERDUE',
  amountPaid: 0,
  outstandingAmount: 310,
}

const CARD = {
  id: 1,
  name: 'Cartão Viagem',
  issuer: null,
  brand: 'VISA',
  lastFourDigits: '4242',
  currency: 'BRL',
  closingDay: 10,
  dueDay: 17,
  defaultPaymentAccountId: null,
  defaultPaymentAccountName: null,
  archived: false,
  limit: {
    currency: 'BRL',
    creditLimit: 5000,
    usedLimit: 1250,
    availableLimit: 3750,
    utilizationPercent: 25,
  },
  currentCycle: {
    invoiceId: 9,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
  },
  nextDueInvoice: INVOICE,
}

const PURCHASES = {
  content: [
    {
      id: 5,
      cardId: 1,
      description: 'Notebook',
      merchant: null,
      category: { id: 3, name: LONG_CATEGORY },
      purchaseDate: '2031-03-02',
      totalAmount: 900,
      installmentCount: 3,
      status: 'CANCELLED',
      wishlistItemId: null,
      notes: null,
      installments: [],
    },
  ],
  page: 0,
  size: 10,
  totalElements: 1,
  totalPages: 1,
}

const DETAIL = {
  invoice: INVOICE,
  installments: [
    {
      id: 1,
      purchaseId: 5,
      description: 'Notebook',
      merchant: null,
      categoryName: LONG_CATEGORY,
      purchaseDate: '2031-03-02',
      sequenceNumber: 1,
      totalInstallments: 3,
      amount: 300,
      status: 'CANCELLED',
    },
  ],
  adjustments: [
    {
      id: 2,
      kind: 'FEE',
      description: 'Anuidade',
      categoryName: LONG_CATEGORY,
      amount: 40,
      status: 'ACTIVE',
      reversedAt: null,
    },
  ],
  payments: [
    {
      id: 4,
      accountId: 7,
      accountName: 'Conta Viagem',
      amount: 110,
      paidOn: '2031-03-12',
      status: 'COMPLETED',
      notes: null,
      reversedAt: null,
    },
  ],
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const ok = path in routes
      return new Response(JSON.stringify(ok ? routes[path] : { title: `sem rota ${path}` }), {
        status: ok ? 200 : 404,
        headers: { 'Content-Type': ok ? 'application/json' : 'application/problem+json' },
      })
    }),
  )
}

function renderAt(ui: ReactNode, path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function expectEveryTableInWrapper(container: HTMLElement, count: number) {
  const tables = container.querySelectorAll('table.cc-table')
  expect(tables).toHaveLength(count)
  for (const table of tables) {
    const wrapper = table.parentElement as HTMLElement
    expect(wrapper).toHaveClass('table-wrap')
    // It scrolls sideways, so the keyboard reaches it and a screen reader names it.
    expect(wrapper).toHaveAttribute('role', 'region')
    expect(wrapper).toHaveAttribute('tabindex', '0')
    expect(wrapper.getAttribute('aria-label')?.trim()).toBeTruthy()
  }
}

describe('credit-cards.css table mode', () => {
  it('has no unbroken-description class and never breaks a word outside the stacked rows', () => {
    expect(css).not.toContain('cc-desc-text-unbroken')
    const rules = descriptionRulesInTableMode()
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule).not.toMatch(/overflow-wrap:\s*anywhere/)
      expect(rule).not.toMatch(/word-break:\s*(break-all|break-word)/)
    }
    expect(rules.join('\n')).toMatch(/overflow-wrap:\s*normal/)
  })
})

describe('CreditCardDetailPage tables', () => {
  function renderDetail() {
    stubApi({
      '/credit-cards/1': CARD,
      // An overdue, a paid and a partly paid invoice: three months on the strip.
      '/credit-cards/1/invoices': [OVERDUE_INVOICE, PAID_INVOICE, INVOICE],
      '/credit-cards/1/purchases': PURCHASES,
    })
    return renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      '/credit-cards/1',
    )
  }

  it('puts the purchases table inside a scroll wrapper', async () => {
    const { container } = renderDetail()
    await screen.findByText('Notebook')
    // Invoices are a strip of months now: purchases are the only table.
    expectEveryTableInWrapper(container, 1)
  })

  it('clips a long category badge but keeps its full text and title', async () => {
    renderDetail()
    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    const badge = await purchases.findByText(LONG_CATEGORY)
    expect(badge).toHaveAttribute('title', LONG_CATEGORY)
    expect(badge).toHaveClass('cc-badge-fit')
    expect(badge).not.toHaveAttribute('aria-hidden')
  })

  it('keeps the invoice status badge in one clipped line with its title', async () => {
    renderDetail()
    const invoices = within(await screen.findByRole('region', { name: 'Faturas' }))
    const badge = await invoices.findByText('Parcialmente paga')
    expect(badge).toHaveAttribute('title', 'Parcialmente paga')
    expect(badge).toHaveClass('cc-badge-fit')
  })

  it('leaves the Cancelada badge outside the struck-through description', async () => {
    renderDetail()
    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    const badge = await purchases.findByText('Cancelada')
    const description = screen.getByText('Notebook')
    expect(description).toHaveClass('cc-desc-text')
    expect(description).not.toHaveClass('cc-desc-text-unbroken')
    expect(description).not.toContainElement(badge)
  })

  it('clips the Cancelada badge like the other badges, with its title', async () => {
    renderDetail()
    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    const badge = await purchases.findByText('Cancelada')
    expect(badge).toHaveClass('cc-badge-fit')
    expect(badge).toHaveAttribute('title', 'Cancelada')
  })

  it('names each table wrapper as a focusable region', async () => {
    renderDetail()
    await screen.findByText('Notebook')
    const wrapper = screen.getByRole('region', { name: 'Compras do cartão' })
    expect(wrapper).toHaveClass('table-wrap')
    expect(wrapper).toHaveAttribute('tabindex', '0')
    expect(wrapper.querySelector('table.cc-table')).not.toBeNull()
  })

  it('renders a single long word description with the plain description class', async () => {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices': [INVOICE],
      '/credit-cards/1/purchases': {
        ...PURCHASES,
        content: [{ ...PURCHASES.content[0], description: 'Eletrodomésticos', status: 'ACTIVE' }],
      },
    })
    renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      '/credit-cards/1',
    )
    const description = await screen.findByText('Eletrodomésticos')
    expect(description).toHaveClass('cc-desc-text')
    expect(description).not.toHaveClass('cc-desc-text-unbroken')
  })
})

describe('InvoiceDetailPage tables', () => {
  function renderInvoice() {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices/9': DETAIL,
    })
    return renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
  }

  it('puts the lines and payments tables inside a scroll wrapper', async () => {
    const { container } = renderInvoice()
    await screen.findByRole('region', { name: 'Lançamentos' })
    expectEveryTableInWrapper(container, 2)
  })

  it('clips every category name in the lines table, and keeps the full name in a title', async () => {
    renderInvoice()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const names = lines.getAllByText(LONG_CATEGORY)
    expect(names).toHaveLength(2)
    for (const name of names) {
      // The name is the clipped text (ellipsis in the sheet); the mark around it
      // carries the title and the category's dot.
      expect(name).toHaveClass('cc-cat-name')
      const mark = name.closest('.cc-cat')
      expect(mark).not.toBeNull()
      expect(mark).toHaveAttribute('title', LONG_CATEGORY)
      expect(mark!.querySelector('.cc-dot')).toHaveAttribute('aria-hidden', 'true')
    }
  })

  it('leaves the Cancelada badge outside the struck-through description', async () => {
    renderInvoice()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const badge = lines.getByText('Cancelada')
    const description = lines.getAllByText('Notebook')[0]
    expect(description).toHaveClass('cc-desc-text')
    expect(description).not.toHaveClass('cc-desc-text-unbroken')
    expect(description).not.toContainElement(badge)
  })

  it('clips the Cancelada and the adjustment kind badges with a title', async () => {
    renderInvoice()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const cancelled = lines.getByText('Cancelada')
    expect(cancelled).toHaveClass('cc-badge-fit')
    expect(cancelled).toHaveAttribute('title', 'Cancelada')
    const kind = lines.getByText('Tarifa')
    expect(kind).toHaveClass('cc-badge-fit')
    expect(kind).toHaveAttribute('title', 'Tarifa')
  })

  it('names each table wrapper as a focusable region', async () => {
    renderInvoice()
    await screen.findByRole('region', { name: 'Lançamentos' })
    for (const name of [/^Parcelas e ajustes da fatura de /, 'Pagamentos da fatura']) {
      const wrapper = screen.getByRole('region', { name })
      expect(wrapper).toHaveClass('table-wrap')
      expect(wrapper).toHaveAttribute('tabindex', '0')
      expect(wrapper.querySelector('table.cc-table')).not.toBeNull()
    }
  })

  function renderNames(description: string, merchant: string, accountName: string) {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices/9': {
        ...DETAIL,
        installments: [{ ...DETAIL.installments[0], description, merchant }],
        adjustments: [{ ...DETAIL.adjustments[0], description: `Ajuste ${description}` }],
        payments: [{ ...DETAIL.payments[0], accountName }],
      },
    })
    renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
  }

  it('marks a text with a word too long for its column, so only that one may break', async () => {
    const word = 'Supermercadoatacadista'.repeat(10)
    const [description, merchant, account] = [200, 150, 100].map((n) => word.slice(0, n))
    renderNames(description, merchant, account)
    for (const text of [description, merchant, `Ajuste ${description}`, account]) {
      expect(await screen.findByText(text)).toHaveClass('cc-long-word')
    }
    // Declared after `.cc-desc-text`, which has the same weight, so it wins.
    const rule = css.search(/\.cc-long-word\s*\{\s*overflow-wrap:\s*anywhere;/)
    expect(rule).toBeGreaterThan(css.search(/\.cc-desc-text\s*\{/))
  })

  it('leaves ordinary names unmarked, a long description with spaces included', async () => {
    const spaced = 'Compra de material para a reforma da cozinha e da sala '.repeat(4).trim()
    renderNames(spaced, 'Eletrodomésticos Central', 'Conta corrente Banco Aurora')
    for (const text of [spaced, 'Eletrodomésticos Central', 'Conta corrente Banco Aurora']) {
      expect(await screen.findByText(text)).not.toHaveClass('cc-long-word')
    }
  })

  it('renders single long word descriptions with the plain description class', async () => {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices/9': {
        ...DETAIL,
        installments: [{ ...DETAIL.installments[0], description: 'Eletrodomésticos' }],
        adjustments: [{ ...DETAIL.adjustments[0], description: 'Superanuidade' }],
      },
    })
    renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    for (const text of ['Eletrodomésticos', 'Superanuidade']) {
      const description = await screen.findByText(text)
      expect(description).toHaveClass('cc-desc-text')
      expect(description).not.toHaveClass('cc-desc-text-unbroken')
    }
  })
})
