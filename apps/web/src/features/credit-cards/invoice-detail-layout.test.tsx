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
 * The invoice page in the app window: the sum and the invoice's buttons in a
 * column beside the entries, first in the document. jsdom has no layout, so
 * these tests hold the order of the markup, the keyboard walk, the stylesheet's
 * two-column contract and what the closing-to-due line draws.
 */

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, 'invoice-equation.css'), 'utf8')
const signatureCss = readFileSync(join(here, '../../components/signature.css'), 'utf8')
const tokensCss = readFileSync(join(here, '../../index.css'), 'utf8')

/** A spacing token of index.css in pixels, at the 16px root. */
function tokenPx(name: string): number {
  const rem = new RegExp(`\\s${name}:\\s*([\\d.]+)rem;`).exec(tokensCss)
  expect(rem, `missing token ${name}`).not.toBeNull()
  return Number(rem![1]) * 16
}

/** The declarations of the sums column in the two-column window. */
function columnRule(): string {
  return /\.cc-invoice-layout > \.eq \{([^}]*)\}/.exec(
    css.slice(css.indexOf('@media (min-width: 60.5rem)')),
  )![1]
}

/** Freezes the calendar, not the timers. */
function at(today: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T12:00:00`))
}

const INVOICE = {
  id: 9,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: '2031-03',
  closingDate: '2031-03-10',
  dueDate: '2031-03-17',
  status: 'PARTIALLY_PAID',
  purchaseTotal: 300,
  adjustmentsNet: 40,
  invoiceTotal: 340,
  amountPaid: 100,
  outstandingAmount: 240,
  installmentCount: 1,
}

const CARD = {
  id: 1,
  name: 'Cartão Viagem',
  lastFourDigits: '4242',
  currency: 'BRL',
  defaultPaymentAccountId: null,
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
    {
      id: 2,
      kind: 'FEE',
      description: 'Anuidade',
      categoryName: null,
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
      amount: 100,
      paidOn: '2031-03-12',
      status: 'COMPLETED',
      notes: null,
      reversedAt: null,
    },
  ],
}

async function renderInvoice(invoice: Partial<typeof INVOICE> = {}) {
  const routes: Record<string, unknown> = {
    '/credit-cards/1': CARD,
    '/credit-cards/1/invoices/9': { ...DETAIL, invoice: { ...INVOICE, ...invoice } },
    '/categories': [],
  }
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
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
        <Routes>
          <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('region', { name: 'Resumo da fatura' })
  await screen.findByRole('link', { name: CARD.name })
  return view
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the sums column', () => {
  it('holds both buttons, the header none', async () => {
    await renderInvoice()
    const header = screen.getByRole('heading', { level: 1 }).closest('header') as HTMLElement
    expect(within(header).queryByRole('button')).toBeNull()
    const column = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    expect(column.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Pagar fatura',
      'Novo ajuste',
    ])
  })

  it('comes before the entries, and the entries before the payments', async () => {
    await renderInvoice()
    const column = screen.getByRole('region', { name: 'Resumo da fatura' })
    const entries = screen.getByRole('region', { name: 'Lançamentos' })
    const payments = screen.getByRole('region', { name: 'Pagamentos' })
    const follows = Node.DOCUMENT_POSITION_FOLLOWING
    expect(column.compareDocumentPosition(entries) & follows).toBeTruthy()
    expect(entries.compareDocumentPosition(payments) & follows).toBeTruthy()
    expect(column.parentElement).toHaveClass('cc-invoice-layout')
  })

  it('is walked by Tab from the breadcrumb to the buttons, the entries and the payments', async () => {
    await renderInvoice()
    const walked: Element[] = []
    for (let step = 0; step < 8; step += 1) {
      await userEvent.tab()
      walked.push(document.activeElement as Element)
    }
    expect(walked).toEqual([
      screen.getByRole('link', { name: 'Cartões' }),
      screen.getByRole('link', { name: CARD.name }),
      screen.getByRole('button', { name: 'Pagar fatura' }),
      screen.getByRole('button', { name: 'Novo ajuste' }),
      screen.getByRole('region', { name: /^Parcelas e ajustes da fatura/ }),
      screen.getByRole('button', { name: 'Estornar ajuste Anuidade' }),
      screen.getByRole('region', { name: 'Pagamentos da fatura' }),
      screen.getByRole('button', { name: 'Estornar pagamento de 12/03/2031' }),
    ])
  })

  it('is placed on the right by the grid and stays under the top bar', () => {
    const window = css.slice(css.indexOf('@media (min-width: 60.5rem)'))
    expect(window).toMatch(/\.cc-invoice-layout > \.eq \{[^}]*grid-column:\s*2;/)
    expect(window).toMatch(/\.cc-invoice-layout > \.eq \{[^}]*position:\s*sticky;/)
    expect(window).toMatch(/\.cc-invoice-layout > \.eq \{[^}]*top:\s*calc\(var\(--topbar-height\)/)
    expect(window).toMatch(/\.cc-invoice-layout > \.cc-invoice-entries \{[^}]*grid-column:\s*1;/)
    // Its own container name keeps the two-line rows of a narrow section away.
    expect(window).toMatch(/\.cc-invoice-page \.cc-section \{\s*container-name:\s*cc-entries;/)
  })

  it('ends on the page edge: the box reaches out by the padding it keeps on the right', () => {
    const column = columnRule()
    expect(column).toMatch(/margin-right:\s*calc\(-1 \* var\(--space-md\)\);/)
    expect(column).toMatch(/padding:\s*var\(--space-xs\) var\(--space-md\) /)
  })

  // The column scrolls in a short window, so anything past its padding also
  // gives it a sideways scrollbar: the mark at the end of the line must fit.
  it('holds half of the "Hoje" mark at 100% in its right padding', async () => {
    at('2031-03-24')
    const { container } = await renderInvoice({ status: 'OVERDUE' })
    const mark = container.querySelector<HTMLElement>('[data-end-marker] > *')!
    expect(mark.style.left).toBe('100%')
    expect(mark).toHaveClass('marco-core')

    const markWidth = /\.marco\.marco-core \{[^}]*\swidth:\s*([\d.]+)px;/.exec(signatureCss)
    expect(markWidth).not.toBeNull()
    const column = columnRule()
    const padding = /\spadding:\s*var\(--[\w-]+\)\s+var\((--[\w-]+)\)/.exec(column)
    const margin = /\smargin-right:\s*calc\(-1 \* var\((--[\w-]+)\)\);/.exec(column)
    expect(padding).not.toBeNull()
    expect(margin).not.toBeNull()

    expect(tokenPx(padding![1])).toBeGreaterThanOrEqual(Number(markWidth![1]) / 2)
    // The margin gives back exactly the padding: the buttons end on the page edge.
    expect(tokenPx(margin![1])).toBe(tokenPx(padding![1]))
  })

  it('centres the status words in their pill', () => {
    expect(css).toMatch(/\.eq-foot \.badge \{\s*min-height:\s*28px;/)
    expect(css).toMatch(/\.eq-foot \.badge\.cc-badge-fit \{\s*line-height:\s*28px;/)
  })
})

describe('the entries beside the sum', () => {
  it('gives an adjustment description the purchase date column, and a purchase its date', async () => {
    await renderInvoice()
    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const adjustment = within(lines.getByRole('row', { name: /Anuidade/ })).getAllByRole('cell')
    expect(adjustment[0]).toHaveAttribute('colspan', '2')
    expect(adjustment.map((cell) => cell.getAttribute('data-label'))).not.toContain('Data da compra')
    const purchase = within(lines.getByRole('row', { name: /Notebook/ })).getAllByRole('cell')
    expect(purchase[0]).not.toHaveAttribute('colspan')
    expect(purchase[1]).toHaveAttribute('data-label', 'Data da compra')
    expect(purchase[1]).toHaveTextContent('02/03/2031')
  })

  it('ends both tables in the same actions column and keeps headers on one line', () => {
    const window = css.slice(css.indexOf('@media (min-width: 60.5rem)'))
    const last = /\.cc-invoice-page table\.data\.cc-table td:last-child \{([^}]*)\}/.exec(window)![1]
    expect(last).toMatch(/width:\s*var\(--target-min\);/)
    expect(last).toMatch(/padding-inline:\s*0;/)
    expect(window).toMatch(/\.cc-invoice-page table\.data\.cc-table th \{\s*white-space:\s*nowrap;/)
  })
})

describe('the closing-to-due line', () => {
  const marker = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-end-marker] > *')!
  const tick = (container: HTMLElement) => container.querySelector<HTMLElement>('.eq-tick')!

  it('starts today while the invoice has not closed, so the marker is not on the closing', async () => {
    at('2031-03-03')
    const { container } = await renderInvoice({ status: 'OPEN' })
    expect(marker(container).style.left).toBe('0%')
    const run = container.querySelector<HTMLElement>('.eq-line')!
    expect(run.style.left).toBe('50%')
    expect(run.style.width).toBe('50%')
  })

  it('runs dashed past the due date only while something is owed', async () => {
    at('2031-03-24')
    const owed = await renderInvoice({ status: 'OVERDUE' })
    expect(owed.container.querySelector('.eq-line-dashed')).not.toBeNull()
    expect(tick(owed.container).style.left).toBe('50%')
    owed.unmount()
    const paid = await renderInvoice({ status: 'PAID', amountPaid: 340, outstandingAmount: 0 })
    expect(paid.container.querySelector('.eq-line-dashed')).toBeNull()
  })

  it('puts the two dates on two rows when one row would overlap them', async () => {
    at('2031-05-01')
    const late = await renderInvoice({ status: 'OVERDUE' })
    expect(late.container.querySelector('.eq-labels-bottom')).toHaveAttribute('data-stacked')
    late.unmount()
    at('2031-03-12')
    const due = await renderInvoice()
    expect(due.container.querySelector('.eq-labels-bottom')).not.toHaveAttribute('data-stacked')
  })
})
