import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dialog from '../../components/Dialog'
import type { CurrencyCode } from '../../lib/money'
import { ConnectionProvider, reportApiReachability } from '../../offline/connection'
import type { WishlistItemDetail } from './types'
import WishlistItemForm, { type WishlistItemFormRequest } from './WishlistItemForm'

/**
 * The item form takes a reference price and a target price. Both are amounts in
 * the item's own currency: the form used to label them "(R$)" and parse them as
 * if every currency had centavos. These tests hold the labels, the parse, the
 * edit pre-fill and the currency choice to the item's currency.
 */

const PENDING = Symbol('settings never arrive')

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Answers `/settings` with the given body (or never); every other read is empty. */
function stubBackend(settings: unknown | typeof PENDING) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/settings')) {
        if (settings === PENDING) return new Promise<Response>(() => {})
        return json(settings)
      }
      return json([])
    }),
  )
}

function renderForm(options: {
  initial?: WishlistItemDetail
  onSubmit?: (request: WishlistItemFormRequest) => void
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WishlistItemForm
          initial={options.initial}
          busy={false}
          submitError={null}
          onSubmit={options.onSubmit ?? (() => {})}
          onCancel={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

/** The form as "Novo item" shows it: in its dialog, in an app with a connection. */
function renderInDialog(onClose: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <Dialog open title="Novo item" onClose={onClose}>
            <WishlistItemForm busy={false} submitError={null} onSubmit={() => {}} onCancel={onClose} />
          </Dialog>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

function itemOf(currency: CurrencyCode, overrides: Partial<WishlistItemDetail> = {}): WishlistItemDetail {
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
    ...overrides,
  }
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function submit(label = 'Adicionar item') {
  fireEvent.click(screen.getByRole('button', { name: label }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('wishlist item form — create in the base currency (USD)', () => {
  async function renderUsd(onSubmit = vi.fn()) {
    stubBackend({ baseCurrency: 'USD' })
    renderForm({ onSubmit })
    await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('USD'))
    return onSubmit
  }

  it('preselects the base currency and names it on both amount labels', async () => {
    await renderUsd()
    expect(screen.getByLabelText('Preço de referência (USD)')).toBeInTheDocument()
    expect(screen.getByLabelText('Preço alvo (USD)')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('uses a decimal placeholder', async () => {
    await renderUsd()
    expect(screen.getByLabelText('Preço alvo (USD)')).toHaveAttribute('placeholder', '0,00')
  })

  it('submits 12,34 as 12.34 together with the chosen currency', async () => {
    const onSubmit = await renderUsd()
    type('Nome do item', 'Camera')
    type('Preço alvo (USD)', '12,34')
    submit()
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Camera', targetPrice: 12.34, currency: 'USD' }),
    )
  })

  it('answers unreadable text in a price with the shared words', async () => {
    const onSubmit = await renderUsd()
    type('Nome do item', 'Camera')
    type('Preço alvo (USD)', 'abc')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Informe um valor numérico válido.')
  })

  it('keeps the field’s own words for a negative price', async () => {
    const onSubmit = await renderUsd()
    type('Nome do item', 'Camera')
    type('Preço alvo (USD)', '-5')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Preço alvo inválido.')
  })

  it('takes prices of only spaces as not filled: no price', async () => {
    const onSubmit = await renderUsd()
    type('Nome do item', 'Camera')
    type('Preço de referência (USD)', '   ')
    type('Preço alvo (USD)', '   ')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ referencePrice: null, targetPrice: null }),
    )
  })
})

describe('wishlist item form — choosing JPY on create', () => {
  async function renderJpy(onSubmit = vi.fn()) {
    stubBackend({ baseCurrency: 'USD' })
    renderForm({ onSubmit })
    await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('USD'))
    fireEvent.change(screen.getByLabelText('Moeda'), { target: { value: 'JPY' } })
    return onSubmit
  }

  it('relabels both amounts live and drops the decimals from the placeholder', async () => {
    await renderJpy()
    expect(screen.getByLabelText('Preço de referência (JPY)')).toHaveAttribute('placeholder', '0')
    expect(screen.getByLabelText('Preço alvo (JPY)')).toHaveAttribute('placeholder', '0')
    expect(screen.queryByLabelText('Preço alvo (USD)')).not.toBeInTheDocument()
  })

  it('submits 1.500 as 1500 and carries currency JPY', async () => {
    const onSubmit = await renderJpy()
    type('Nome do item', 'Camera')
    type('Preço alvo (JPY)', '1.500')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ targetPrice: 1500, currency: 'JPY' }),
    )
  })

  it('reads a dot followed by three digits as thousands, and refuses any other dot as centavos', async () => {
    const onSubmit = await renderJpy()
    type('Nome do item', 'Camera')
    type('Preço alvo (JPY)', '1.234.567')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 1234567 }))

    onSubmit.mockClear()
    // "0.500" and "0.001" are fractions of a yen, not 500 and 1: a thousands
    // group never starts with a zero.
    for (const fractional of ['100.5', '1.50', '1,5', '0.500', '0.001']) {
      type('Preço alvo (JPY)', fractional)
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(
        'O iene não tem centavos: informe um valor inteiro.',
      )
    }
  })

  it.each(['Preço de referência (JPY)', 'Preço alvo (JPY)'])(
    'refuses 0,5 in %s with a visible message and never submits it',
    async (label) => {
      const onSubmit = await renderJpy()
      type('Nome do item', 'Camera')
      type(label, '0,5')
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(
        'O iene não tem centavos: informe um valor inteiro.',
      )
    },
  )

  it.each(['Preço de referência (USD)', 'Preço alvo (USD)'])(
    'refuses more than two decimals in %s, in the shared words',
    async (label) => {
      const onSubmit = await renderJpy()
      fireEvent.change(screen.getByLabelText('Moeda'), { target: { value: 'USD' } })
      type('Nome do item', 'Camera')
      type(label, '10,1234')
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent('Use no máximo duas casas decimais.')
    },
  )

  it('keeps the amounts already typed when the currency changes', async () => {
    await renderJpy()
    fireEvent.change(screen.getByLabelText('Moeda'), { target: { value: 'USD' } })
    type('Preço alvo (USD)', '12,34')
    fireEvent.change(screen.getByLabelText('Moeda'), { target: { value: 'EUR' } })
    expect(screen.getByLabelText('Preço alvo (EUR)')).toHaveValue('12,34')
  })
})

describe('wishlist item form — amount parsing per currency', () => {
  const NO_CENTS = 'O iene não tem centavos: informe um valor inteiro.'

  it('reads USD 1.234,56 as 1234.56', async () => {
    stubBackend({ baseCurrency: 'USD' })
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('USD'))
    type('Nome do item', 'Camera')
    type('Preço alvo (USD)', '1.234,56')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ targetPrice: 1234.56 }))
  })

  it('reads JPY 1.500 as 1500 and refuses 100,50 with the no-centavos message', async () => {
    stubBackend({ baseCurrency: 'JPY' })
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('JPY'))
    type('Nome do item', 'Camera')
    type('Preço de referência (JPY)', '1.500')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ referencePrice: 1500 }))

    onSubmit.mockClear()
    type('Preço de referência (JPY)', '100,50')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(NO_CENTS)
  })
})

describe('wishlist item form — create while the base currency is unknown', () => {
  it('offers an empty choice, labels carry no currency and submit waits for the settings', async () => {
    stubBackend(PENDING)
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    const select = screen.getByLabelText('Moeda')
    expect(select).toHaveValue('')
    expect(screen.getByRole('option', { name: 'Selecione a moeda' })).toBeInTheDocument()
    expect(screen.getByLabelText('Preço alvo')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')

    type('Nome do item', 'Camera')
    // Pending, not failed: the button is held, so no message is stored and
    // nothing is submitted with an unknown currency.
    expect(screen.getByRole('button', { name: 'Adicionar item' })).toBeDisabled()
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['Esc', 'Fechar', 'Cancelar'])('is left at once by %s while the settings load', (way) => {
    stubBackend(PENDING)
    const onClose = vi.fn()
    renderInDialog(onClose)

    if (way === 'Esc') {
      // Chromium: the keydown and, unless refused, the close request.
      expect(fireEvent.keyDown(screen.getByLabelText('Nome do item'), { key: 'Escape' })).toBe(true)
      fireEvent(screen.getByRole('dialog', { name: 'Novo item' }), new Event('cancel', { cancelable: true }))
    } else {
      fireEvent.click(screen.getByRole('button', { name: way }))
    }

    expect(onClose).toHaveBeenCalled()
  })

  it('claims no unconfirmed save when Finora stops answering during that read', () => {
    stubBackend(PENDING)
    renderInDialog(() => {})

    act(() => reportApiReachability(false))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adicionar item' })).toBeDisabled()
    act(() => reportApiReachability(true))
  })

  it('submits in the base currency once the settings arrive, with no stale error', async () => {
    let release: (response: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/settings')) {
          return new Promise<Response>((resolve) => {
            release = resolve
          })
        }
        return json([])
      }),
    )
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    type('Nome do item', 'Camera')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()

    release(json({ baseCurrency: 'USD' }))
    await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('USD'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adicionar item' })).toBeEnabled()
    submit()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Camera', currency: 'USD' }),
    )
  })

  it('still refuses with a message when the settings failed and no currency was chosen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/settings')) throw new Error('offline')
        return json([])
      }),
    )
    const onSubmit = vi.fn()
    const { client } = renderForm({ onSubmit })
    await waitFor(() => expect(client.getQueryState(['settings'])?.status).toBe('error'))

    type('Nome do item', 'Camera')
    submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha a moeda do item.')
  })

  it('accepts an explicit choice even though the settings never arrive', async () => {
    stubBackend(PENDING)
    const onSubmit = vi.fn()
    renderForm({ onSubmit })

    fireEvent.change(screen.getByLabelText('Moeda'), { target: { value: 'EUR' } })
    type('Nome do item', 'Camera')
    type('Preço alvo (EUR)', '10')
    submit()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ targetPrice: 10, currency: 'EUR' }),
    )
  })

  it('does not trust a base currency that is not in the catalogue', async () => {
    stubBackend({ baseCurrency: 'XXX' })
    const { client } = renderForm({})
    // Wait for the settings to actually land; the choice must still be empty.
    await waitFor(() => expect(client.getQueryState(['settings'])?.status).toBe('success'))
    expect(client.getQueryData(['settings'])).toEqual({ baseCurrency: 'XXX' })
    expect(screen.getByLabelText('Moeda')).toHaveValue('')
  })
})

describe('wishlist item form — edit', () => {
  it('pre-fills a yen record without centavos and labels it in yen', () => {
    stubBackend(PENDING)
    renderForm({ initial: itemOf('JPY', { referencePrice: 1500, targetPrice: 1200 }) })
    expect(screen.getByLabelText('Preço de referência (JPY)')).toHaveValue('1500')
    expect(screen.getByLabelText('Preço alvo (JPY)')).toHaveValue('1200')
    expect(screen.getByLabelText('Preço alvo (JPY)')).toHaveAttribute('placeholder', '0')
    expect(document.body.textContent).not.toContain('R$')
  })

  it('pre-fills a dollar record with two decimals and a decimal comma', () => {
    stubBackend(PENDING)
    renderForm({ initial: itemOf('USD', { referencePrice: 12.5, targetPrice: 99 }) })
    expect(screen.getByLabelText('Preço de referência (USD)')).toHaveValue('12,50')
    expect(screen.getByLabelText('Preço alvo (USD)')).toHaveValue('99,00')
  })

  it('leaves a stored yen value that has centavos visible instead of rounding it', () => {
    stubBackend(PENDING)
    renderForm({ initial: itemOf('JPY', { targetPrice: 100.5 }) })
    expect(screen.getByLabelText('Preço alvo (JPY)')).toHaveValue('100,50')
  })

  it('shows the currency read-only, with no selector', () => {
    stubBackend(PENDING)
    renderForm({ initial: itemOf('JPY') })
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).not.toBeInTheDocument()
    const field = screen.getByLabelText('Moeda')
    expect(field).toHaveAttribute('readonly')
    expect(field).toHaveValue('JPY — Iene japonês')
  })

  it('sends the update without a currency', () => {
    stubBackend(PENDING)
    const onSubmit = vi.fn()
    renderForm({ initial: itemOf('USD', { targetPrice: 12.5 }), onSubmit })
    type('Preço alvo (USD)', '13,75')
    submit('Salvar')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
    expect(request.targetPrice).toBe(13.75)
    expect(request).not.toHaveProperty('currency')
  })

  it('refuses 0,5 on a yen record', () => {
    stubBackend(PENDING)
    const onSubmit = vi.fn()
    renderForm({ initial: itemOf('JPY', { targetPrice: 1500 }), onSubmit })
    type('Preço alvo (JPY)', '0,5')
    submit('Salvar')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'O iene não tem centavos: informe um valor inteiro.',
    )
  })
})
