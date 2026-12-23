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
import { amount } from '../../test/money'
import InvoiceDetailPage from './InvoiceDetailPage'

/**
 * The invoice page. jsdom has no layout, so these tests hold the markup and
 * stylesheet contract of each decision (the pixels are measured in the browser):
 * the page never widens past the viewport because of a long card name, the pay
 * dialog keeps every child inside its own width, the summary is an equation that
 * ends on what is still owed, a charge is neutral while a credit is green, the
 * undo sits on the adjustment's title line and the dates say which order they
 * are in.
 */

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, 'credit-cards.css'), 'utf8')
const equationCss = readFileSync(join(here, 'invoice-equation.css'), 'utf8')
const sharedCss = readFileSync(join(here, '..', '..', 'index.css'), 'utf8')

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

  it('names the card under the title as plain text that wraps, never in the page actions or as a link', async () => {
    await renderInvoice()
    const header = screen.getByRole('heading', { level: 1 }).closest('header') as HTMLElement
    expect(within(header).queryByRole('link')).toBeNull()
    const name = within(header).getByText(LONG_NAME)
    expect(name).toHaveClass('cc-identity-name')
    expect(name.closest('.cc-identity')).not.toBeNull()
    expect(within(header).getByText('final 4242')).toBeInTheDocument()
    // The header holds no button: the actions sit in the sums column and never
    // carry the name.
    expect(within(header).queryByRole('button')).toBeNull()
    const summary = screen.getByRole('region', { name: 'Resumo da fatura' })
    const actions = summary.querySelector('.eq-actions') as HTMLElement
    expect(actions).not.toBeNull()
    expect(actions.textContent).not.toContain(LONG_NAME)
    expect(within(actions).getByRole('button', { name: 'Pagar fatura' })).toBeInTheDocument()
    expect(within(actions).getByRole('button', { name: 'Novo ajuste' })).toBeInTheDocument()
  })

  it('wraps the card name anywhere instead of letting it widen the row', () => {
    expect(ruleBody(equationCss, '.cc-identity-name')).toMatch(/overflow-wrap:\s*anywhere/)
    expect(ruleBody(equationCss, '.cc-identity')).toMatch(/min-width:\s*0/)
  })

  it('says the closing and the due date in the line under the equation', async () => {
    await renderInvoice()
    const summary = screen.getByRole('region', { name: 'Resumo da fatura' })
    const line = within(summary).getByRole('img', {
      name: /^(Fecha|Fechou) em 10\/03\/2031, (vence|venceu) em 17\/03\/2031, hoje é \d{2}\/\d{2}\/\d{4}$/,
    })
    expect(line).toHaveClass('eq-timeline')
    expect(within(summary).getByText('Vencimento').closest('.eq-due')).toHaveTextContent('17/03/2031')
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

describe('3. the summary is an equation that ends on what is still owed', () => {
  it('lists purchases, adjustments, total, paid and outstanding in order, each figure the API sent', async () => {
    await renderInvoice()
    const region = screen.getByRole('region', { name: 'Resumo da fatura' })
    const items = Array.from(region.querySelectorAll('.eq-terms > li'))
    expect(items.map((item) => item.getAttribute('data-key'))).toEqual([
      'purchase',
      'adjustments',
      'total',
      'paid',
      'outstanding',
    ])
    const printed = items.map((item) => {
      const label = item.querySelector('.eq-label')?.textContent
      const value = item.querySelector('[data-money]')?.textContent?.replace(/\s+/g, ' ')
      return [label, value]
    })
    expect(printed).toEqual([
      ['Compras', 'R$ 300,00'],
      ['Ajustes', '-R$ 31,98'],
      ['Total da fatura', 'R$ 268,02'],
      ['Pago', 'R$ 0,00'],
      ['Em aberto', 'R$ 268,02'],
    ])
    // The operators are decoration; a screen reader hears the words instead.
    expect(Array.from(region.querySelectorAll('.eq-op')).map((op) => op.getAttribute('aria-hidden'))).toEqual([
      'true',
      'true',
      'true',
      'true',
    ])
    expect(
      Array.from(region.querySelectorAll('.eq-terms .visually-hidden')).map((word) => word.textContent),
    ).toEqual(['mais', 'igual a', 'menos', 'igual a'])
  })

  it('makes "Em aberto" the one large figure, with the status beside the due date', async () => {
    await renderInvoice()
    const region = screen.getByRole('region', { name: 'Resumo da fatura' })
    const summary = within(region)
    const owed = summary.getByText('Em aberto', { exact: true }).closest('li') as HTMLElement
    expect(owed).toHaveAttribute('data-key', 'outstanding')
    expect(owed).toHaveAttribute('data-owing', 'true')
    expect(owed.querySelector('.eq-crest')).not.toBeNull()
    const figure = within(owed).getByText(amount(/^R\$\s268,02$/))
    expect(figure).toHaveClass('money-hero')
    expect(region.querySelectorAll('.money-hero')).toHaveLength(1)
    // The status sits with the due date, under the equation.
    const foot = summary.getByText('Vencida').closest('.eq-foot') as HTMLElement
    expect(foot).not.toBeNull()
    expect(within(foot).getByText('Vencimento')).toBeInTheDocument()
    expect(owed.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows a settled invoice as closed, not as owed', async () => {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices/9': {
        ...DETAIL,
        invoice: { ...INVOICE, status: 'PAID', amountPaid: 268.02, outstandingAmount: 0 },
      },
      '/accounts': [],
      '/categories': [],
    })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
          <Routes>
            <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const region = await screen.findByRole('region', { name: 'Resumo da fatura' })
    const owed = within(region).getByText('Em aberto', { exact: true }).closest('li') as HTMLElement
    expect(owed).toHaveAttribute('data-owing', 'false')
    expect(owed.querySelector('.arco-fechado')).not.toBeNull()
    // Nothing left to pay: the page offers no payment.
    expect(screen.queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  })

  it('makes the owed figure the one hero number and the others body text', () => {
    expect(ruleBody(sharedCss, '.money-hero')).toMatch(/font-size:\s*var\(--fs-hero\)/)
    expect(ruleBody(equationCss, ".eq-item[data-key='outstanding'] .eq-value")).toMatch(
      /font-size:\s*var\(--fs-hero\)/,
    )
    expect(ruleBody(equationCss, '.eq-item .eq-value')).not.toMatch(/--fs-hero|--fs-display/)
  })
})

describe('4. a charge is neutral, a credit is green, never inverted', () => {
  it('colours only the credits, from the adjustment kind', async () => {
    await renderInvoice()
    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const amountOf = (name: RegExp) => {
      const row = lines.getByRole('row', { name })
      const cells = within(row).getAllByRole('cell')
      return cells[cells.length - 2].querySelector('[data-money]') as HTMLElement
    }
    for (const charge of [/Anuidade/, /Juros do rotativo/]) {
      const money = amountOf(charge)
      expect(money).not.toHaveAttribute('data-tone')
      expect(money.textContent).not.toMatch(/^-/)
    }
    for (const credit of [/Estorno de compra duplicada/, /Desconto promocional/]) {
      const money = amountOf(credit)
      expect(money).toHaveAttribute('data-tone', 'positive')
      expect(money.textContent).toMatch(/^-/)
    }
  })

  it('does not paint the net adjustments red or green by its sign alone', async () => {
    await renderInvoice()
    const summary = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    const net = summary.getByText('Ajustes').nextElementSibling as HTMLElement
    expect(net).toHaveAttribute('data-money')
    expect(net).not.toHaveAttribute('data-tone')
  })

  it('draws a toned amount in the positive token', () => {
    expect(ruleBody(sharedCss, ".money[data-tone='positive']")).toMatch(/color:\s*var\(--positive\)/)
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
    // One cell less than the headers, because the description spans two columns.
    const cells = within(row).getAllByRole('cell') as HTMLTableCellElement[]
    expect(cells).toHaveLength(headers.length - 1)
    expect(cells[0].colSpan).toBe(2)
    expect(cells.reduce((columns, cell) => columns + cell.colSpan, 0)).toBe(headers.length)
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
