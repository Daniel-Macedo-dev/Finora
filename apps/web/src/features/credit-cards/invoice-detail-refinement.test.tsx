/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import InvoiceDetailPage from './InvoiceDetailPage'

/**
 * The invoice page after the blind D4 judge round. jsdom has no layout, so these
 * tests hold the markup and stylesheet contract of each fix (the pixels are
 * measured in the browser): the page never widens past the viewport because of a
 * long card name, the pay dialog keeps every child inside its own width, the
 * summary leads with what is still owed, a charge is neutral while a credit is
 * green, the undo sits on the adjustment's title line and the dates say which
 * order they are in.
 */

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'credit-cards.css'),
  'utf8',
)

/** The body of the first block that opens with `prelude` (braces balanced). */
function blockOf(source: string, prelude: string): string {
  const at = source.indexOf(prelude)
  expect(at, `missing ${prelude}`).toBeGreaterThanOrEqual(0)
  const open = source.indexOf('{', at)
  let depth = 0
  for (let end = open; end < source.length; end += 1) {
    if (source[end] === '{') depth += 1
    if (source[end] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, end)
    }
  }
  throw new Error(`unbalanced ${prelude}`)
}

/** The declarations of the first rule with exactly this selector. */
function ruleBody(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^{}]*)\\}`, 'm').exec(source)
  expect(match, `missing rule ${selector}`).not.toBeNull()
  return match![1]
}

const LONG_NAME = 'Nubank Ultravioleta Black Mastercard Internacional'

const INVOICE = {
  id: 9,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: '2031-03',
  closingDate: '2031-03-10',
  dueDate: '2031-03-17',
  status: 'OVERDUE',
  purchaseTotal: 300,
  adjustmentsNet: -31.98,
  invoiceTotal: 268.02,
  amountPaid: 0,
  outstandingAmount: 268.02,
  installmentCount: 1,
}

const CARD = {
  id: 1,
  name: LONG_NAME,
  issuer: null,
  brand: 'MASTERCARD',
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

function adjustment(id: number, kind: string, description: string, amount: number) {
  return { id, kind, description, categoryName: null, amount, status: 'ACTIVE', reversedAt: null }
}

const DETAIL = {
  invoice: INVOICE,
  installments: [
    {
      id: 1,
      purchaseId: 5,
      description: 'Notebook',
      merchant: null,
      categoryName: 'Compras',
      purchaseDate: '2031-03-02',
      sequenceNumber: 1,
      totalInstallments: 3,
      amount: 300,
      status: 'ACTIVE',
    },
  ],
  adjustments: [
    adjustment(2, 'FEE', 'Anuidade', 49.9),
    adjustment(3, 'INTEREST', 'Juros do rotativo', 38.12),
    adjustment(4, 'REFUND', 'Estorno de compra duplicada', 120),
    adjustment(5, 'CREDIT', 'Desconto promocional', 30),
  ],
  payments: [],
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

async function renderInvoice() {
  stubApi({
    '/credit-cards/1': CARD,
    '/credit-cards/1/invoices/9': DETAIL,
    '/accounts': [],
    '/categories': [],
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
        <Routes>
          <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('region', { name: 'Resumo da fatura' })
  // The card query settles after the invoice one; wait for its name to land.
  await screen.findByRole('link', { name: LONG_NAME })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('1. the long card name never widens the page', () => {
  it('moves the card to a breadcrumb above the title, with the full name in title and name', async () => {
    await renderInvoice()
    const crumbs = screen.getByRole('navigation', { name: 'Caminho da página' })
    expect(within(crumbs).getByRole('link', { name: 'Cartões' })).toHaveAttribute(
      'href',
      '/credit-cards',
    )
    const card = within(crumbs).getByRole('link', { name: LONG_NAME })
    expect(card).toHaveAttribute('href', '/credit-cards/1')
    expect(card).toHaveAttribute('title', LONG_NAME)
    expect(within(crumbs).getByText('Fatura')).toHaveAttribute('aria-current', 'page')

    const heading = screen.getByRole('heading', { level: 1 })
    expect(
      crumbs.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('keeps the card name out of the page actions and out of the subtitle', async () => {
    await renderInvoice()
    const header = screen.getByRole('heading', { level: 1 }).closest('header') as HTMLElement
    expect(within(header).queryByRole('link')).toBeNull()
    expect(header.textContent).not.toContain(LONG_NAME)
    expect(within(header).getByText(/^Fecha em /)).toBeInTheDocument()
  })

  it('ellipsizes the card crumb instead of letting it widen the row', () => {
    const name = ruleBody(css, '.cc-crumb-name')
    expect(name).toMatch(/min-width:\s*0/)
    expect(name).toMatch(/overflow:\s*hidden/)
    expect(name).toMatch(/text-overflow:\s*ellipsis/)
    expect(name).toMatch(/white-space:\s*nowrap/)
    const list = ruleBody(css, '.cc-breadcrumb')
    expect(list).toMatch(/display:\s*flex/)
    expect(list).toMatch(/min-width:\s*0/)
    expect(ruleBody(css, '.cc-crumb-fixed')).toMatch(/flex:\s*none/)
  })

  it('gives each crumb link a 44px target', () => {
    expect(ruleBody(css, '.cc-crumb-link')).toMatch(/min-height:\s*var\(--target-min\)/)
  })
})

describe('2. the pay dialog keeps every child inside the dialog', () => {
  async function openPayment() {
    await renderInvoice()
    await userEvent.click(screen.getByRole('button', { name: 'Pagar fatura' }))
    return screen.getByRole('dialog', { name: /Pagar fatura de/ })
  }

  it('marks the form and the amount options, with no inline width or flex style', async () => {
    const dialog = await openPayment()
    const form = dialog.querySelector('form') as HTMLFormElement
    expect(form).toHaveClass('cc-form')
    expect(form.querySelectorAll('[style]')).toHaveLength(0)
    const group = within(form).getByRole('group', { name: 'Valor do pagamento' })
    expect(group).toHaveClass('cc-amount-options')
    expect(within(group).getAllByRole('button')).toHaveLength(2)
  })

  it('lets every grid child, field and control shrink to the dialog width', () => {
    expect(ruleBody(css, '.cc-form .form-grid')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
    expect(ruleBody(css, '.cc-form .field')).toMatch(/min-width:\s*0/)
    const controls = ruleBody(css, '.cc-form :is(.select, .input, .textarea)')
    expect(controls).toMatch(/width:\s*100%/)
    expect(controls).toMatch(/min-width:\s*0/)
    expect(controls).toMatch(/max-width:\s*100%/)
    expect(controls).toMatch(/text-overflow:\s*ellipsis/)
    expect(ruleBody(css, '.cc-form :is(.cc-payment-note, .field-error)')).toMatch(
      /overflow-wrap:\s*anywhere/,
    )
  })

  it('collapses to one column and stacks the options and the buttons at phone width', () => {
    const phone = blockOf(css, '@media (max-width: 639.98px)')
    expect(blockOf(phone, '.cc-form .form-columns')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
    expect(blockOf(phone, '.cc-amount-options')).toMatch(/flex-direction:\s*column/)
    expect(blockOf(phone, '.cc-form .form-footer')).toMatch(/flex-direction:\s*column/)
    const buttons = blockOf(phone, '.cc-form .cc-amount-options .btn')
    expect(buttons).toMatch(/width:\s*100%/)
    expect(buttons).toMatch(/white-space:\s*normal/)
    expect(blockOf(phone, '.cc-form .form-footer .btn')).toMatch(/width:\s*100%/)
  })

  it('applies the same containment to the adjustment form', async () => {
    await renderInvoice()
    await userEvent.click(screen.getByRole('button', { name: 'Novo ajuste' }))
    const dialog = screen.getByRole('dialog', { name: 'Novo ajuste' })
    expect(dialog.querySelector('form')).toHaveClass('cc-form')
  })
})

describe('3. the summary leads with what is still owed', () => {
  it('puts "Em aberto" and the status in the hero, the other figures in a quieter row', async () => {
    await renderInvoice()
    const summary = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    const hero = summary.getByText('Em aberto', { exact: true }).parentElement as HTMLElement
    expect(hero).toHaveClass('cc-hero')
    expect(within(hero).getByText('Vencida')).toBeInTheDocument()
    expect(within(hero).getByText(/^R\$\s268,02$/)).toHaveClass('cc-hero-figure')

    const rest = summary.getByText('Compras', { exact: true }).closest('dl') as HTMLElement
    expect(rest).toHaveClass('cc-invoice-figures')
    for (const label of ['Compras', 'Ajustes', 'Total da fatura', 'Pago']) {
      expect(within(rest).getByText(label, { exact: true })).toBeInTheDocument()
    }
    expect(within(rest).queryByText('Em aberto')).toBeNull()
    expect(within(rest).queryByText('Vencida')).toBeNull()
    expect(hero.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('makes the hero figure the one large number and the others body text', () => {
    expect(ruleBody(css, '.cc-hero-figure')).toMatch(/font-size:\s*min\(var\(--fs-display\)/)
    expect(ruleBody(css, '.cc-invoice-figures dd')).not.toMatch(/--fs-figure|--fs-display/)
  })
})

describe('4. a charge is neutral, a credit is green, never inverted', () => {
  it('colours only the credits, from the adjustment kind', async () => {
    await renderInvoice()
    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const amountOf = (name: RegExp) => {
      const row = lines.getByRole('row', { name })
      const cells = within(row).getAllByRole('cell')
      return cells[cells.length - 2].querySelector('.money') as HTMLElement
    }
    for (const charge of [/Anuidade/, /Juros do rotativo/]) {
      const money = amountOf(charge)
      expect(money).not.toHaveClass('money-positive')
      expect(money).not.toHaveClass('money-negative')
      expect(money).not.toHaveClass('cc-credit')
      expect(money.textContent).not.toMatch(/^-/)
    }
    for (const credit of [/Estorno de compra duplicada/, /Desconto promocional/]) {
      const money = amountOf(credit)
      expect(money).toHaveClass('cc-credit')
      expect(money).not.toHaveClass('money-negative')
      expect(money.textContent).toMatch(/^-/)
    }
  })

  it('does not paint the net adjustments red or green by its sign alone', async () => {
    await renderInvoice()
    const summary = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    const net = summary.getByText('Ajustes').nextElementSibling as HTMLElement
    expect(net.querySelector('.money-negative, .money-positive')).toBeNull()
  })

  it('draws a credit in the positive token', () => {
    expect(ruleBody(css, '.money.cc-credit')).toMatch(/color:\s*var\(--positive\)/)
  })
})

describe('5. the undo sits on the adjustment title line', () => {
  it('lives in the description cell, with its name and a 44px target', async () => {
    await renderInvoice()
    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const row = lines.getByRole('row', { name: /Anuidade/ })
    const undo = within(row).getByRole('button', { name: 'Estornar ajuste Anuidade' })
    const cells = within(row).getAllByRole('cell')
    expect(cells[0]).toContainElement(undo)
    expect(undo).toHaveClass('cc-undo')
    expect(cells[cells.length - 1]).not.toContainElement(undo)
    const body = ruleBody(css, '.btn.cc-undo')
    expect(body).toMatch(/min-height:\s*var\(--target-min\)/)
    expect(body).toMatch(/min-width:\s*var\(--target-min\)/)
  })

  it('keeps the row table-valid and the amount last', async () => {
    await renderInvoice()
    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const headers = lines.getAllByRole('columnheader')
    const row = lines.getByRole('row', { name: /Anuidade/ })
    expect(within(row).getAllByRole('cell')).toHaveLength(headers.length)
    expect(row.textContent).toMatch(/R\$\s49,90$/)
  })
})

describe('6. dates say which order they are in', () => {
  it('spells the payment date out under the field without naming an order', async () => {
    await renderInvoice()
    await userEvent.click(screen.getByRole('button', { name: 'Pagar fatura' }))
    const field = screen.getByLabelText('Data do pagamento')
    const hintId = field.getAttribute('aria-describedby')
    expect(hintId).toBeTruthy()
    const hint = document.getElementById(hintId as string) as HTMLElement
    expect(hint.textContent).toMatch(/^Dia escolhido: \d{1,2} de [a-zç]+ de \d{4}$/)
    expect(hint.textContent).not.toMatch(/dd\/mm|aaaa/)
  })
})
