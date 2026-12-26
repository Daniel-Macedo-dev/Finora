/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import InvoiceDetailPage from './InvoiceDetailPage'

/**
 * The payment and adjustment dialogs: the amount comes first, the footer is one
 * held block (sentence, server refusal, buttons), the keyboard follows the
 * visual order and a full payment never drops the focus on <body>.
 */

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'credit-cards.css'), 'utf8')

const INVOICE = {
  id: 9,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: '2031-03',
  closingDate: '2031-03-10',
  dueDate: '2031-03-17',
  status: 'CLOSED',
  purchaseTotal: 300,
  adjustmentsNet: 0,
  invoiceTotal: 300,
  amountPaid: 0,
  outstandingAmount: 300,
  installmentCount: 0,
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
  defaultPaymentAccountId: 1,
  defaultPaymentAccountName: 'Carteira',
  archived: false,
  limit: {
    currency: 'BRL',
    creditLimit: 5000,
    usedLimit: 300,
    availableLimit: 4700,
    utilizationPercent: 6,
  },
  currentCycle: {
    invoiceId: 9,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
  },
  nextDueInvoice: null,
}

const ACCOUNTS = [
  { id: 1, name: 'Carteira', currency: 'BRL', currentBalance: 1000, archived: false },
]

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** A stateful double: a payment changes what the next invoice read returns. */
function renderInvoice({ refusal }: { refusal?: string } = {}) {
  let outstanding = INVOICE.outstandingAmount
  const posts: Array<{ path: string; body: { amount: number } }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      if (path === '/auth/csrf') return json({})
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { amount: number }
        posts.push({ path, body })
        if (refusal) return json({ title: 'Recusado', detail: refusal, status: 409 }, 409)
        outstanding -= body.amount
        return json({ id: 1 })
      }
      if (path === '/credit-cards/1') return json(CARD)
      if (path === '/credit-cards/1/invoices/9') {
        return json({
          invoice: {
            ...INVOICE,
            outstandingAmount: outstanding,
            amountPaid: INVOICE.invoiceTotal - outstanding,
            status: outstanding > 0 ? 'CLOSED' : 'PAID',
          },
          installments: [],
          adjustments: [],
          payments: [],
        })
      }
      if (path === '/accounts') return json(ACCOUNTS)
      if (path === '/categories') return json([])
      return json({ title: `sem rota ${path}` }, 404)
    }),
  )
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
  return posts
}

async function openPayment() {
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar fatura' }))
  const dialog = within(screen.getByRole('dialog', { name: /Pagar fatura de/ }))
  // The card's default account is selected once the accounts have loaded.
  await dialog.findByRole('option', { name: /Carteira/ })
  return dialog
}

function follows(first: Element, second: Element) {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the payment dialog, top to bottom', () => {
  it('puts the amount first, then the account and date, the notes and the confirmation', async () => {
    renderInvoice()
    const dialog = await openPayment()
    const order = [
      dialog.getByRole('group', { name: 'Valor do pagamento' }),
      dialog.getByLabelText('Conta'),
      dialog.getByLabelText('Data do pagamento'),
      dialog.getByLabelText('Observações (opcional)'),
      dialog.getByRole('button', { name: 'Confirmar pagamento' }),
    ]
    for (let index = 1; index < order.length; index += 1) {
      expect(follows(order[index - 1], order[index])).toBe(true)
    }
  })

  it('holds the partial field on the line of the two choices, next in the Tab order', async () => {
    renderInvoice()
    const dialog = await openPayment()
    const choice = dialog.getByRole('button', { name: 'Valor parcial' })
    await userEvent.click(choice)
    const field = dialog.getByLabelText('Valor parcial (BRL)')
    const line = dialog.getByRole('group', { name: 'Valor do pagamento' }).closest('.cc-pay-amount')
    expect(line).toContainElement(field)
    expect(css).toMatch(/\.cc-pay-amount\s*\{[^}]*display:\s*flex/)
    choice.focus()
    await userEvent.tab()
    expect(field).toHaveFocus()
    await userEvent.tab()
    expect(dialog.getByLabelText('Conta')).toHaveFocus()
  })

  it('only selects on Enter over an amount choice', async () => {
    const posts = renderInvoice()
    const dialog = await openPayment()
    const partial = dialog.getByRole('button', { name: 'Valor parcial' })
    partial.focus()
    await userEvent.keyboard('{Enter}')
    expect(partial).toHaveAttribute('aria-pressed', 'true')
    const full = dialog.getByRole('button', { name: /Total em aberto/ })
    full.focus()
    await userEvent.keyboard('{Enter}')
    expect(full).toHaveAttribute('aria-pressed', 'true')
    expect(posts).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: /Pagar fatura de/ })).toBeInTheDocument()
  })

  it('adds a line on Enter in the notes and submits on Enter in a single-line field', async () => {
    const posts = renderInvoice()
    const dialog = await openPayment()
    const notes = dialog.getByLabelText('Observações (opcional)')
    await userEvent.type(notes, 'um{Enter}dois')
    expect(notes).toHaveValue('um\ndois')
    expect(posts).toHaveLength(0)

    await userEvent.click(dialog.getByRole('button', { name: 'Valor parcial' }))
    await userEvent.type(dialog.getByLabelText('Valor parcial (BRL)'), '10,00{Enter}')
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body.amount).toBe(10)
  })
})

describe('what a payment does, in words', () => {
  it('says on the empty list that the account loses the money on the date of the payment', async () => {
    renderInvoice()
    const payments = within(await screen.findByRole('region', { name: 'Pagamentos' }))
    expect(
      payments.getByText(
        'O pagamento reduz o saldo da conta escolhida na data dele, mas não cria uma nova despesa.',
      ),
    ).toBeInTheDocument()
  })
})

describe('the chosen account', () => {
  it('spells its balance under "Conta", only while an account is chosen', async () => {
    renderInvoice()
    const dialog = await openPayment()
    const account = dialog.getByLabelText('Conta')
    expect(account).toHaveAccessibleName('Conta')
    expect(dialog.getByText(/^Saldo da conta: R\$\s1\.000,00$/)).toBeInTheDocument()
    expect(account).toHaveAccessibleDescription(/^Saldo da conta: R\$\s1\.000,00$/)
    expect(dialog.getByRole('option', { name: /Carteira/ })).toHaveTextContent(
      /^Carteira — saldo R\$\s1\.000,00$/,
    )

    await userEvent.selectOptions(account, '')
    expect(dialog.queryByText(/Saldo da conta/)).toBeNull()

    // A missing-account error gives way to the balance once one is picked.
    await userEvent.click(dialog.getByRole('button', { name: 'Confirmar pagamento' }))
    expect(dialog.getByRole('alert')).toHaveTextContent('Selecione a conta')
    await userEvent.selectOptions(account, '1')
    expect(dialog.queryByRole('alert')).toBeNull()
    expect(dialog.getByText(/^Saldo da conta:/)).toBeInTheDocument()
  })
})

describe('the held footer', () => {
  it('keeps the sentence, the server refusal and the buttons of a payment together', async () => {
    renderInvoice({ refusal: 'O valor em aberto mudou.' })
    const dialog = await openPayment()
    await userEvent.click(dialog.getByRole('button', { name: 'Confirmar pagamento' }))
    const refusal = await dialog.findByRole('alert')
    const foot = refusal.closest('.cc-form-foot') as HTMLElement
    expect(foot).not.toBeNull()
    expect(foot.parentElement?.tagName).toBe('FORM')
    expect(foot).toHaveTextContent(
      'O pagamento reduz o saldo da conta na data escolhida, mas não registra uma nova despesa: as parcelas da fatura já contam como despesa nos seus meses.',
    )
    expect(within(foot).getByRole('button', { name: 'Confirmar pagamento' })).toBeInTheDocument()
    expect(within(foot).getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
    expect(css).toMatch(/\.cc-form-foot\s*\{[^}]*position:\s*sticky;\s*bottom:\s*0/)
  })

  it('keeps the sentence, the server refusal and the buttons of an adjustment together', async () => {
    renderInvoice({ refusal: 'Ajuste recusado.' })
    await userEvent.click(await screen.findByRole('button', { name: 'Novo ajuste' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Novo ajuste' }))
    // A credit needs no category.
    await userEvent.selectOptions(dialog.getByLabelText('Tipo'), 'CREDIT')
    await userEvent.type(dialog.getByLabelText('Valor (BRL)'), '5,00')
    await userEvent.type(dialog.getByLabelText('Descrição'), 'Desconto{Enter}')
    const refusal = await dialog.findByRole('alert')
    const foot = refusal.closest('.cc-form-foot') as HTMLElement
    expect(foot).toHaveTextContent('O ajuste pode ser estornado depois')
    expect(within(foot).getByRole('button', { name: 'Registrar ajuste' })).toBeInTheDocument()
  })
})

describe('focus after a payment', () => {
  it('moves to "Novo ajuste" when a full payment removes "Pagar fatura"', async () => {
    renderInvoice()
    const dialog = await openPayment()
    await userEvent.click(dialog.getByRole('button', { name: 'Confirmar pagamento' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Pagar fatura' })).toBeNull(),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Novo ajuste' })).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  it('returns to "Pagar fatura" after a partial payment', async () => {
    const posts = renderInvoice()
    const dialog = await openPayment()
    await userEvent.click(dialog.getByRole('button', { name: 'Valor parcial' }))
    await userEvent.type(dialog.getByLabelText('Valor parcial (BRL)'), '100,00')
    await userEvent.click(dialog.getByRole('button', { name: 'Confirmar pagamento' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(posts).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Pagar fatura' })).toHaveFocus()
  })
})
