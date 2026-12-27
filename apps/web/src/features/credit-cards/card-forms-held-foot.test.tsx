/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditCardForm from './CreditCardForm'
import CreditPurchaseForm from './CreditPurchaseForm'
import type { CardPurchase, CreditCard } from './types'

/**
 * The purchase and card dialogs hold their server refusal and buttons at the
 * bottom, so saving is in sight in a short window. jsdom has no layout: these
 * hold the markup and stylesheet contract; the pixels are measured in the browser.
 */

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'credit-cards.css'), 'utf8')

const CARD: CreditCard = {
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
    usedLimit: 0,
    availableLimit: 5000,
    utilizationPercent: 0,
  },
  currentCycle: {
    invoiceId: 9,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
  },
  nextDueInvoice: null,
}

const PURCHASE: CardPurchase = {
  id: 5,
  cardId: 1,
  description: 'Notebook',
  merchant: null,
  category: { id: 3, name: 'Eletrônicos' },
  purchaseDate: '2031-03-02',
  totalAmount: 900,
  installmentCount: 3,
  status: 'ACTIVE',
  wishlistItemId: null,
  notes: null,
  installments: [],
}

function renderForm(ui: ReactNode) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } })),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const noop = () => undefined
const refusal = new Error('recusado')

const FORMS: Array<[string, string, ReactNode]> = [
  [
    'Nova compra',
    'Registrar compra',
    <CreditPurchaseForm
      key="purchase"
      card={CARD}
      busy={false}
      submitError={refusal}
      onSubmit={noop}
      onCancel={noop}
    />,
  ],
  [
    'Editar compra',
    'Salvar alterações',
    <CreditPurchaseForm
      key="purchase-edit"
      card={CARD}
      initial={PURCHASE}
      busy={false}
      submitError={refusal}
      onSubmit={noop}
      onCancel={noop}
    />,
  ],
  [
    'Novo cartão',
    'Adicionar cartão',
    <CreditCardForm key="new" busy={false} submitError={refusal} onSubmit={noop} onCancel={noop} />,
  ],
  [
    'Editar cartão',
    'Salvar alterações',
    <CreditCardForm
      key="edit"
      initial={CARD}
      busy={false}
      submitError={refusal}
      onSubmit={noop}
      onCancel={noop}
    />,
  ],
]

describe('the held footer of the purchase and card dialogs', () => {
  it.each(FORMS)('%s: refusal and buttons are one block outside the grid', (_, save, ui) => {
    renderForm(ui)
    const foot = screen.getByRole('button', { name: save }).closest('.cc-form-foot') as HTMLElement
    expect(foot).not.toBeNull()
    // The stylesheet's spacing and scroll padding hang on this class.
    expect(foot).toHaveClass('cc-form-foot-plain')
    // A sticky block inside the grid would be held by its own track only.
    expect(foot.parentElement?.tagName).toBe('FORM')
    expect(foot).toContainElement(screen.getByRole('button', { name: 'Cancelar' }))
    expect(foot).toContainElement(screen.getByRole('alert'))
  })

  it('spaces a refusal as the form did before, only where the window has the height', () => {
    expect(css).toMatch(
      /@media \(min-height: 45rem\)\s*\{\s*\.cc-form-foot-plain:has\(> \.field-error\)\s*\{\s*margin-top:\s*var\(--space-2\);\s*gap:\s*calc\(var\(--space-20\) \+ var\(--space-md\)\);\s*\}/,
    )
  })

  it('keeps a field reached by Tab clear of the block, in either form', () => {
    expect(css).toMatch(/\.dialog:has\(\.cc-form-foot-plain\)\s*\{\s*scroll-padding-bottom:\s*12rem;/)
  })
})
