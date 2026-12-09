import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import PurchaseOptionForm from './PurchaseOptionForm'
import type { PurchaseOption, PurchaseOptionRequest, WishlistItemDetail } from './types'

/**
 * A purchase option's amounts (price, installment, shipping, fees) belong to the
 * currency of the item it hangs from; the API derives it from the parent, so the
 * form never sends one. The form used to label everything "(R$)" and parse yen as
 * if it had centavos. These tests hold labels, parse and pre-fill to the item's
 * currency, and check where that currency comes from.
 */

const PENDING = Symbol('never answers')

const NO_CURRENCY = 'Moeda do item indisponível. Tente novamente.'
const NO_CENTS = 'O iene não tem centavos: informe um valor inteiro.'

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function itemOf(currency: CurrencyCode): WishlistItemDetail {
  return {
    id: 7,
    name: 'Camera',
    notes: null,
    category: null,
    currency,
    referencePrice: null,
    targetPrice: null,
    priority: 'HIGH',
    desiredDate: null,
    status: 'PLANNING',
    options: [],
    version: 1,
  }
}

interface Backend {
  /** The item served at /wishlist/7; PENDING never answers, undefined is a 404. */
  item?: WishlistItemDetail | typeof PENDING
  /** The body served at /settings; PENDING never answers. */
  settings?: unknown | typeof PENDING
}

function stubBackend({ item, settings }: Backend) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings')) {
        if (settings === PENDING || settings === undefined) return new Promise<Response>(() => {})
        return json(settings)
      }
      if (url.endsWith('/wishlist/7')) {
        if (item === PENDING) return new Promise<Response>(() => {})
        if (item) return json(item)
        return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
      }
      return json([])
    }),
  )
}

function renderForm(options: {
  path?: string
  currency?: CurrencyCode
  initial?: PurchaseOption
  onSubmit?: (request: PurchaseOptionRequest) => void
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[options.path ?? '/wishlist/7']}>
        <Routes>
          <Route
            path="/wishlist/:id"
            element={
              <PurchaseOptionForm
                initial={options.initial}
                currency={options.currency}
                busy={false}
                submitError={null}
                onSubmit={options.onSubmit ?? (() => {})}
                onCancel={() => {}}
              />
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function optionOf(overrides: Partial<PurchaseOption> = {}): PurchaseOption {
  return {
    id: 11,
    merchant: 'Loja',
    kind: 'CASH',
    basePrice: 1000,
    shipping: 0,
    fees: 0,
    nominalCost: 1000,
    installmentCount: null,
    installmentAmount: null,
    creditCardId: null,
    creditCardName: null,
    notes: null,
    version: 1,
    ...overrides,
  }
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function submit(label = 'Adicionar opção') {
  fireEvent.click(screen.getByRole('button', { name: label }))
}

function chooseInstallment() {
  fireEvent.click(screen.getByRole('button', { name: 'Parcelado' }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('purchase option form — USD item from the route', () => {
  async function renderUsd(onSubmit = vi.fn()) {
    stubBackend({ item: itemOf('USD') })
    renderForm({ onSubmit })
    await screen.findByLabelText('Preço à vista (USD)')
    return onSubmit
  }

  it('names dollars on every amount label and never reais', async () => {
    await renderUsd()
    expect(screen.getByLabelText('Frete (USD)')).toBeInTheDocument()
    expect(screen.getByLabelText('Taxas (USD)')).toBeInTheDocument()
    chooseInstallment()
    expect(screen.getByLabelText('Preço total parcelado (USD)')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor da parcela (USD)')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('has no currency selector: the item decides', async () => {
    await renderUsd()
    expect(screen.queryByLabelText('Moeda')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /moeda/i })).not.toBeInTheDocument()
  })

  it('uses a decimal placeholder', async () => {
    await renderUsd()
    expect(screen.getByLabelText('Preço à vista (USD)')).toHaveAttribute('placeholder', '0,00')
  })

  it('submits 12,34 as 12.34 and never carries a currency', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '12,34')
    type('Frete (USD)', '1,5')
    type('Taxas (USD)', '0,25')
    submit()
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
    expect(request).toMatchObject({ basePrice: 12.34, shipping: 1.5, fees: 0.25 })
    expect(request).not.toHaveProperty('currency')
  })

  it('submits an installment amount in dollars', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    chooseInstallment()
    type('Preço total parcelado (USD)', '120,50')
    type('Nº de parcelas', '10')
    type('Valor da parcela (USD)', '12,05')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ basePrice: 120.5, installmentCount: 10, installmentAmount: 12.05 }),
    )
  })

  it('keeps the existing messages for other invalid input', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o preço à vista.')
    type('Preço à vista (USD)', '10')
    type('Frete (USD)', '-1')
    submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Frete e taxas não podem ser negativos.')
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('purchase option form — JPY item from the route', () => {
  async function renderJpy(onSubmit = vi.fn()) {
    stubBackend({ item: itemOf('JPY') })
    renderForm({ onSubmit })
    await screen.findByLabelText('Preço à vista (JPY)')
    return onSubmit
  }

  it('submits 1.500 as 1500 without a currency', async () => {
    const onSubmit = await renderJpy()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '1.500')
    submit()
    const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
    expect(request).toMatchObject({ basePrice: 1500 })
    expect(request).not.toHaveProperty('currency')
  })

  it('reads a dot followed by three digits as thousands, and refuses any other dot as centavos', async () => {
    const onSubmit = await renderJpy()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '1.234.567')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ basePrice: 1234567 }))

    onSubmit.mockClear()
    for (const fractional of ['100.5', '1.50', '1,5']) {
      type('Preço à vista (JPY)', fractional)
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)
    }
  })

  it('drops the decimals from the placeholders', async () => {
    await renderJpy()
    expect(screen.getByLabelText('Preço à vista (JPY)')).toHaveAttribute('placeholder', '0')
    expect(screen.getByLabelText('Frete (JPY)')).toHaveAttribute('placeholder', '0')
    expect(screen.getByLabelText('Taxas (JPY)')).toHaveAttribute('placeholder', '0')
  })

  it.each([
    ['the price', 'Preço à vista (JPY)'],
    ['the shipping', 'Frete (JPY)'],
    ['the fees', 'Taxas (JPY)'],
  ])('refuses 0,5 in %s with a visible message and never submits', async (_name, label) => {
    const onSubmit = await renderJpy()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '1500')
    type(label, '0,5')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)
  })

  it('refuses 0,5 as the installment amount', async () => {
    const onSubmit = await renderJpy()
    type('Loja / vendedor', 'Loja')
    chooseInstallment()
    type('Preço total parcelado (JPY)', '1500')
    type('Nº de parcelas', '3')
    type('Valor da parcela (JPY)', '0,5')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)
  })
})

describe('purchase option form — edit pre-fill', () => {
  it('shows yen amounts without centavos', async () => {
    stubBackend({ item: itemOf('JPY') })
    renderForm({
      initial: optionOf({
        kind: 'INSTALLMENT',
        basePrice: 1500,
        shipping: 300,
        fees: 200,
        installmentCount: 3,
        installmentAmount: 500,
      }),
    })
    expect(await screen.findByLabelText('Preço total parcelado (JPY)')).toHaveValue('1500')
    expect(screen.getByLabelText('Frete (JPY)')).toHaveValue('300')
    expect(screen.getByLabelText('Taxas (JPY)')).toHaveValue('200')
    expect(screen.getByLabelText('Valor da parcela (JPY)')).toHaveValue('500')
  })

  it('shows dollar amounts with two decimals and a decimal comma', async () => {
    stubBackend({ item: itemOf('USD') })
    renderForm({
      initial: optionOf({
        kind: 'INSTALLMENT',
        basePrice: 12.5,
        shipping: 3,
        fees: 0.5,
        installmentCount: 2,
        installmentAmount: 6.25,
      }),
    })
    expect(await screen.findByLabelText('Preço total parcelado (USD)')).toHaveValue('12,50')
    expect(screen.getByLabelText('Frete (USD)')).toHaveValue('3,00')
    expect(screen.getByLabelText('Taxas (USD)')).toHaveValue('0,50')
    expect(screen.getByLabelText('Valor da parcela (USD)')).toHaveValue('6,25')
  })

  it('leaves a stored yen value that has centavos visible instead of rounding it', async () => {
    stubBackend({ item: itemOf('JPY') })
    renderForm({ initial: optionOf({ basePrice: 100.5 }) })
    expect(await screen.findByLabelText('Preço à vista (JPY)')).toHaveValue('100,50')
  })
})

describe('purchase option form — where the currency comes from', () => {
  it('lets the currency prop win over the route item', async () => {
    stubBackend({ item: itemOf('USD') })
    renderForm({ currency: 'JPY' })
    expect(await screen.findByLabelText('Preço à vista (JPY)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Preço à vista (USD)')).not.toBeInTheDocument()
  })

  it('takes the prop even when the route item never arrives', async () => {
    stubBackend({ item: PENDING, settings: PENDING })
    renderForm({ currency: 'EUR' })
    expect(await screen.findByLabelText('Preço à vista (EUR)')).toBeInTheDocument()
  })

  it('falls back to the base currency for an item that exists only in the queue', async () => {
    stubBackend({ settings: { baseCurrency: 'USD' } })
    renderForm({ path: '/wishlist/-5' })
    expect(await screen.findByLabelText('Preço à vista (USD)')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('shows no currency and refuses to submit while none is known', async () => {
    stubBackend({ item: PENDING, settings: PENDING })
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    expect(screen.getByLabelText('Preço à vista')).toBeInTheDocument()
    expect(screen.getByLabelText('Frete')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')

    type('Loja / vendedor', 'Loja')
    type('Preço à vista', '10')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CURRENCY)
  })

  it('does not trust a base currency that is not in the catalogue', async () => {
    stubBackend({ settings: { baseCurrency: 'XXX' } })
    renderForm({ path: '/wishlist/-5' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await waitFor(() => expect(screen.getByLabelText('Preço à vista')).toBeInTheDocument())
  })
})
