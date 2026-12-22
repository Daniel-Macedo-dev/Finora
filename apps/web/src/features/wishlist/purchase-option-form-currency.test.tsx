import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { localId } from '../../offline/outbox/projection'
import type { OutboxEntry } from '../../offline/outbox/types'
import { useAddOption } from './api'
import PurchaseOptionForm from './PurchaseOptionForm'
import type { PurchaseOption, PurchaseOptionRequest, WishlistItemDetail } from './types'

const vault = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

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
  /** Holds the item's answer back until the test calls it. */
  itemGate?: Promise<void>
}

function stubBackend({ item, settings, itemGate }: Backend) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/settings')) {
      if (settings === PENDING || settings === undefined) return new Promise<Response>(() => {})
      return json(settings)
    }
    if (url.endsWith('/wishlist/7')) {
      if (item === PENDING) return new Promise<Response>(() => {})
      if (itemGate) await itemGate
      if (item) return json(item)
      return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
    }
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** A promise the test settles by hand, to decide when the item "arrives". */
function gate() {
  let open: () => void = () => {}
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

function requestedUrls(fetchMock: ReturnType<typeof stubBackend>): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input))
}

function renderForm(options: {
  path?: string
  currency?: CurrencyCode
  initial?: PurchaseOption
  /** Settings already in the cache before the form mounts. */
  cachedSettings?: unknown
  onSubmit?: (request: PurchaseOptionRequest) => void
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (options.cachedSettings !== undefined) client.setQueryData(['settings'], options.cachedSettings)
  const view = render(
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
  return { ...view, client }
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
  vault.current = null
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

  it('answers unreadable text in an amount with the shared words', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '1,500')
    submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Informe um valor numérico válido.')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('takes shipping and fees of only spaces as not filled: zero', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '10')
    type('Frete (USD)', '   ')
    type('Taxas (USD)', '   ')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ shipping: 0, fees: 0 }))
  })

  it('takes a price of only spaces as not filled, with the price’s own words', async () => {
    const onSubmit = await renderUsd()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '   ')
    submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o preço à vista.')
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
    // "0.500" and "0.001" are fractions of a yen, not 500 and 1: a thousands
    // group never starts with a zero.
    for (const fractional of ['100.5', '1.50', '1,5', '0.500', '0.001']) {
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

describe('purchase option form — amount parsing per currency', () => {
  it('reads USD 1.234,56 as 1234.56', async () => {
    stubBackend({ item: itemOf('USD') })
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    await screen.findByLabelText('Preço à vista (USD)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '1.234,56')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ basePrice: 1234.56 }))
  })

  it('reads JPY 1.500 as 1500 and refuses 100,50 with the no-centavos message', async () => {
    stubBackend({ item: itemOf('JPY') })
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    await screen.findByLabelText('Preço à vista (JPY)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '1.500')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ basePrice: 1500 }))

    onSubmit.mockClear()
    type('Preço à vista (JPY)', '100,50')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)
  })
})

describe('purchase option form — more than two decimals', () => {
  it.each(['Preço total parcelado (USD)', 'Valor da parcela (USD)', 'Frete (USD)', 'Taxas (USD)'])(
    'refuses them in %s, in the shared words',
    async (label) => {
      stubBackend({ item: itemOf('USD') })
      const onSubmit = vi.fn()
      renderForm({ onSubmit })
      await screen.findByLabelText('Preço à vista (USD)')
      type('Loja / vendedor', 'Loja')
      chooseInstallment()
      type('Preço total parcelado (USD)', '30')
      type('Nº de parcelas', '3')
      type('Valor da parcela (USD)', '10')
      type(label, '10,1234')
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent('Use no máximo duas casas decimais.')
    },
  )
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
    const { client } = renderForm({ path: '/wishlist/-5' })
    // Wait for the settings to actually land; the labels must still carry no code.
    await waitFor(() => expect(client.getQueryState(['settings'])?.status).toBe('success'))
    expect(client.getQueryData(['settings'])).toEqual({ baseCurrency: 'XXX' })
    expect(screen.getByLabelText('Preço à vista')).toBeInTheDocument()
  })
})

describe('purchase option form — an item queued offline with its own currency', () => {
  const LOCAL_PATH = `/wishlist/${localId('c1')}`

  function queuedItem(currency?: unknown): OutboxEntry {
    return {
      clientMutationId: 'mutation-1',
      resourceType: 'WISHLIST_ITEM',
      operation: 'CREATE',
      target: { clientResourceId: 'c1' },
      clientResourceId: 'c1',
      baseVersion: null,
      payload: { name: 'Camera', priority: 'HIGH', ...(currency ? { currency } : {}) },
      dependencies: [],
      status: 'PENDING',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      conflict: null,
      label: 'Camera',
      ...(currency ? { baseCurrency: currency as CurrencyCode } : {}),
    }
  }

  function setVault(entries: OutboxEntry[], queue = vi.fn(async (request: object) => request)) {
    vault.current = { state: 'UNLOCKED_OFFLINE', queue, entries, mappings: [] }
    return queue
  }

  it('labels and validates in the queued currency, not the cached base (USD under BRL)', async () => {
    setVault([queuedItem('USD')])
    stubBackend({ settings: { baseCurrency: 'BRL' } })
    renderForm({ path: LOCAL_PATH, cachedSettings: { baseCurrency: 'BRL' } })
    expect(await screen.findByLabelText('Preço à vista (USD)')).toBeInTheDocument()
    expect(screen.getByLabelText('Frete (USD)')).toBeInTheDocument()
    expect(screen.getByLabelText('Taxas (USD)')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('(BRL)')
  })

  it('queues the submitted option stamped with the queued item currency', async () => {
    const queue = setVault([queuedItem('USD')])
    stubBackend({ settings: { baseCurrency: 'BRL' } })
    function Harness() {
      const add = useAddOption(localId('c1'), 'c1')
      return (
        <PurchaseOptionForm
          busy={false}
          submitError={null}
          onSubmit={(request) => add.mutate(request)}
          onCancel={() => {}}
        />
      )
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[LOCAL_PATH]}>
          <Routes>
            <Route path="/wishlist/:id" element={<Harness />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByLabelText('Preço à vista (USD)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (USD)', '100')
    submit()
    await waitFor(() => expect(queue).toHaveBeenCalledTimes(1))
    expect(queue.mock.calls[0][0]).toMatchObject({
      resourceType: 'PURCHASE_OPTION',
      operation: 'CREATE',
      baseCurrency: 'USD',
      payload: { basePrice: 100 },
    })
  })

  it('refuses cents on a queued yen item and accepts a whole amount (JPY under BRL)', async () => {
    setVault([queuedItem('JPY')])
    stubBackend({ settings: { baseCurrency: 'BRL' } })
    const onSubmit = vi.fn()
    renderForm({ path: LOCAL_PATH, cachedSettings: { baseCurrency: 'BRL' }, onSubmit })
    await screen.findByLabelText('Preço à vista (JPY)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '99,90')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)

    type('Preço à vista (JPY)', '100')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ basePrice: 100 }))
  })

  it('keeps the base currency for a queued item created without a currency', async () => {
    setVault([queuedItem()])
    stubBackend({ settings: { baseCurrency: 'BRL' } })
    renderForm({ path: LOCAL_PATH })
    expect(await screen.findByLabelText('Preço à vista (BRL)')).toBeInTheDocument()
  })

  it('ignores a queued currency that is not a known one and keeps the base', async () => {
    setVault([queuedItem('XXX')])
    stubBackend({ settings: { baseCurrency: 'BRL' } })
    renderForm({ path: LOCAL_PATH })
    expect(await screen.findByLabelText('Preço à vista (BRL)')).toBeInTheDocument()
  })

  it('does not wait for the settings once the queued item names its currency', async () => {
    setVault([queuedItem('USD')])
    stubBackend({ settings: PENDING })
    renderForm({ path: LOCAL_PATH })
    expect(await screen.findByLabelText('Preço à vista (USD)')).toBeInTheDocument()
  })
})

describe('purchase option form — a server item never borrows the base currency', () => {
  it('waits for the item currency, then labels and validates in it (settings say BRL)', async () => {
    const itemArrives = gate()
    const fetchMock = stubBackend({
      item: itemOf('JPY'),
      settings: { baseCurrency: 'BRL' },
      itemGate: itemArrives.promise,
    })
    const onSubmit = vi.fn()
    renderForm({ onSubmit, cachedSettings: { baseCurrency: 'BRL' } })

    // The item has not answered: no currency anywhere, and nothing can be sent.
    expect(screen.getByLabelText('Preço à vista')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('(BRL)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista', '10,50')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CURRENCY)

    itemArrives.open()
    const price = await screen.findByLabelText('Preço à vista (JPY)')
    expect(screen.queryByLabelText('Preço à vista (BRL)')).not.toBeInTheDocument()
    expect(price).toHaveAttribute('placeholder', '0')

    type('Preço à vista (JPY)', '0,5')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)

    // The settings were never asked for: a server item has its own currency.
    expect(requestedUrls(fetchMock).some((url) => url.endsWith('/settings'))).toBe(false)
  })

  it('refuses to submit when the item cannot be read, even though the base currency is known', async () => {
    const fetchMock = stubBackend({ item: undefined, settings: { baseCurrency: 'BRL' } })
    const onSubmit = vi.fn()
    renderForm({ onSubmit, cachedSettings: { baseCurrency: 'BRL' } })
    await waitFor(() =>
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/wishlist/7'))).toBe(true),
    )

    expect(screen.getByLabelText('Preço à vista')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('(BRL)')
    type('Loja / vendedor', 'Loja')
    type('Preço à vista', '10,50')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CURRENCY)
    expect(requestedUrls(fetchMock).some((url) => url.endsWith('/settings'))).toBe(false)
  })

  it('still uses the base currency for an item that exists only in the queue', async () => {
    const fetchMock = stubBackend({ settings: { baseCurrency: 'JPY' } })
    const onSubmit = vi.fn()
    renderForm({ path: '/wishlist/-5', onSubmit })

    expect(await screen.findByLabelText('Preço à vista (JPY)')).toBeInTheDocument()
    type('Loja / vendedor', 'Loja')
    type('Preço à vista (JPY)', '0,5')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)

    type('Preço à vista (JPY)', '2.500')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ basePrice: 2500 }))
    // A queued item has no server record to read.
    expect(requestedUrls(fetchMock).some((url) => url.includes('/wishlist/'))).toBe(false)
  })
})
