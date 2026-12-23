import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviseQueued } from '../../offline/outbox/queue'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  reviseAndRetry: vi.fn(),
}))
const { reviseAndRetry } = vault

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

const { default: EditAndRetryDialog } = await import('./EditAndRetryDialog')
const { canEditAndRetry, editableFieldsOf } = await import('./editableFields')

function entryOf(
  resourceType: SyncResourceType,
  payload: Record<string, unknown>,
  overrides: Partial<OutboxEntry> = {},
): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType,
    operation: 'UPDATE',
    target: { serverId: 1 },
    clientResourceId: 'c-1',
    baseVersion: 1,
    payload,
    dependencies: [],
    status: 'CONFLICT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH',
      localBaseVersion: 1,
      serverVersion: 2,
      serverSnapshot: null,
      resolutionOptions: ['KEEP_SERVER', 'EDIT_AND_RETRY'],
      detail: 'O servidor tem uma versão mais recente.',
    },
    label: 'Mercado',
    ...overrides,
  }
}

function renderDialog(
  entry: OutboxEntry | null,
  onClose = vi.fn(),
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  render(
    <QueryClientProvider client={client}>
      <EditAndRetryDialog entry={entry} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { onClose, client }
}

/** What GET /settings and GET /wishlist answer; everything else is an empty list. */
let settingsBody: unknown = []
let wishlistBody: unknown = []
/** When set, GET /settings waits for it before answering. */
let settingsGate: Promise<void> | null = null
/** When 500, GET /settings fails. */
let settingsStatus = 200

beforeEach(() => {
  reviseAndRetry.mockReset()
  reviseAndRetry.mockResolvedValue(undefined)
  vault.state = 'UNLOCKED_ONLINE'
  settingsBody = []
  wishlistBody = []
  settingsGate = null
  settingsStatus = 200
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/settings') && settingsGate) await settingsGate
      if (url.includes('/settings') && settingsStatus !== 200) {
        return new Response(JSON.stringify({ title: 'Erro' }), {
          status: settingsStatus,
          headers: { 'Content-Type': 'application/problem+json' },
        })
      }
      const body = url.includes('/settings')
        ? settingsBody
        : url.includes('/wishlist')
          ? wishlistBody
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('EditAndRetryDialog', () => {
  it('renders nothing while no entry is being edited', () => {
    renderDialog(null)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('is a labelled dialog prefilled with the queued values', () => {
    renderDialog(
      entryOf('TRANSACTION', {
        type: 'EXPENSE',
        amount: 25.5,
        description: 'Mercado',
        date: '2026-07-01',
        categoryId: 3,
        notes: 'Semana',
      }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Editar e tentar de novo' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByLabelText(/^Valor/)).toHaveValue('25,50')
    expect(screen.getByLabelText('Descrição')).toHaveValue('Mercado')
    expect(screen.getByLabelText('Data')).toHaveValue('2026-07-01')
    expect(screen.getByLabelText('Observações')).toHaveValue('Semana')
  })

  it('only offers fields the queued payload carries', () => {
    renderDialog(
      entryOf('TRANSACTION', { amount: 10, description: 'Café', date: '2026-07-01' }),
    )
    expect(screen.queryByLabelText('Observações')).not.toBeInTheDocument()
  })

  it('shows a yen amount whole, with no centavos', () => {
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }))
    const field = screen.getByLabelText(/^Valor alvo/)
    expect(field).toHaveValue('150000')
    expect(screen.getByText('Valor alvo (JPY)')).toBeInTheDocument()
  })

  it('refuses a fractional yen amount and does not save', async () => {
    const user = userEvent.setup()
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }))
    const field = screen.getByLabelText(/^Valor alvo/)
    await user.clear(field)
    await user.type(field, '100,50')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('O iene não tem centavos: informe um valor inteiro.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it.each([
    ['BRL', 1.005, '1,005'],
    ['JPY', 100.5, '100,50'],
  ])('never rounds a queued %s amount of %s, and does not save it', async (currency, stored, shown) => {
    const user = userEvent.setup()
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: stored, currency }))
    expect(screen.getByLabelText(/^Valor alvo/)).toHaveValue(shown)

    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(screen.getByLabelText(/^Valor alvo/)).toHaveAttribute('aria-invalid', 'true')
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it.each([
    ['USD', '1,500.00'],
    ['USD', '1,500'],
    // In yen "1,500" is unclear, not centavos: the generic message.
    ['JPY', '1,500'],
  ])('refuses an unclear %s amount %s and does not save', async (currency, typed) => {
    const user = userEvent.setup()
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency }))
    const field = screen.getByLabelText(/^Valor alvo/)
    await user.clear(field)
    await user.type(field, typed)
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('Informe um valor numérico válido.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('accepts a yen amount typed with a thousands dot', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }),
    )
    const field = screen.getByLabelText(/^Valor alvo/)
    await user.clear(field)
    await user.type(field, '200.000')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      expect.objectContaining({ targetAmount: 200000 }),
      { expectedCurrency: 'JPY' },
    )
  })

  it('saves the edited payload through reviseAndRetry and keeps unknown fields', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', {
        type: 'EXPENSE',
        amount: 25,
        description: 'Mercado',
        date: '2026-07-01',
        categoryId: 3,
        currency: 'USD',
        futureField: { keep: true },
      }),
    )
    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, '31,75')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(reviseAndRetry).toHaveBeenCalledTimes(1)
    expect(reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      {
        type: 'EXPENSE',
        amount: 31.75,
        description: 'Mercado',
        date: '2026-07-01',
        categoryId: 3,
        currency: 'USD',
        futureField: { keep: true },
      },
      { expectedCurrency: 'USD' },
    )
  })

  it('drops an optional field the user cleared instead of sending an empty one', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', {
        amount: 25,
        description: 'Mercado',
        date: '2026-07-01',
        notes: 'Semana',
      }),
    )
    await user.clear(screen.getByLabelText('Observações'))
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][1]).not.toHaveProperty('notes')
  })

  it('explains an invalid amount in Portuguese and does not save', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, 'abc')
    await user.clear(screen.getByLabelText('Descrição'))
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('Informe um valor numérico válido.')).toBeVisible()
    expect(screen.getByText('Preencha o campo "Descrição".')).toBeVisible()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('takes a required amount of only spaces as not filled, not as unreadable text', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, '   ')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('Informe um valor maior que zero.')).toBeVisible()
    expect(screen.queryByText('Informe um valor numérico válido.')).toBeNull()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('cancel closes without touching the entry', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.type(screen.getByLabelText('Descrição'), ' editado')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('keeps the dialog open and shows an alert when saving fails', async () => {
    reviseAndRetry.mockRejectedValue(new Error('disk full'))
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível salvar a alteração. Tente novamente.',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('currency of a conflict the server answered without a snapshot', () => {
  /** What the server really sends after the base moved: no snapshot, no currency in the payload. */
  function baseChanged(
    resourceType: SyncResourceType,
    payload: Record<string, unknown>,
  ): OutboxEntry {
    return entryOf(resourceType, payload, {
      conflict: {
        conflictType: 'BASE_CURRENCY_CHANGED',
        localBaseVersion: 1,
        serverVersion: 1,
        serverSnapshot: null,
        resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
        detail: 'A moeda base mudou desde que esta alteração foi feita.',
      },
    })
  }

  it.each([
    ['TRANSACTION', { amount: 2500, description: 'Mercado', date: '2026-07-01' }, 'Valor'],
    ['BUDGET', { month: '2026-07', limitAmount: 2500 }, 'Limite'],
    ['GOAL', { name: 'Viagem', targetAmount: 2500 }, 'Valor alvo'],
    ['WISHLIST_ITEM', { name: 'Fone', targetPrice: 2500 }, 'Preço alvo'],
  ] as const)(
    'asks a %s in the observed base currency, not in reais',
    async (resourceType, payload, label) => {
      settingsBody = { baseCurrency: 'JPY' }
      renderDialog(baseChanged(resourceType, payload))

      const field = await screen.findByLabelText(`${label} (JPY)`)
      expect(field).toHaveValue('2500')
      expect(screen.queryByLabelText(`${label} (BRL)`)).not.toBeInTheDocument()
    },
  )

  it('refuses centavos and accepts a thousands dot in the observed yen base', async () => {
    settingsBody = { baseCurrency: 'JPY' }
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      baseChanged('TRANSACTION', { amount: 2500, description: 'Mercado', date: '2026-07-01' }),
    )
    const field = await screen.findByLabelText('Valor (JPY)')

    await user.clear(field)
    await user.type(field, '100,50')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    expect(await screen.findByText('O iene não tem centavos: informe um valor inteiro.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()

    await user.clear(field)
    await user.type(field, '1.500')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      expect.objectContaining({ amount: 1500 }),
      { expectedCurrency: 'JPY' },
    )
  })

  it('keeps reais on screen, but stamps nothing, when nothing is known about the base', async () => {
    const user = userEvent.setup()
    renderDialog(
      baseChanged('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    expect(await screen.findByLabelText('Valor (BRL)')).toHaveValue('25,00')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][2]).toEqual({ expectedCurrency: null })
  })

  it('still prices a child in its parent item currency, whatever the base', async () => {
    settingsBody = { baseCurrency: 'JPY' }
    wishlistBody = [{ id: 7, currency: 'USD' }]
    const user = userEvent.setup()
    renderDialog(
      baseChanged('PURCHASE_OPTION', { merchant: 'Loja', basePrice: 60, item: { serverId: 7 } }),
    )
    expect(await screen.findByLabelText('Preço (USD)')).toHaveValue('60,00')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][2]).toEqual({ expectedCurrency: 'USD' })
  })
})

describe('the parent currency of a child item', () => {
  const option = (item: Record<string, unknown>) =>
    entryOf('PURCHASE_OPTION', { merchant: 'Loja', basePrice: 60, item })
  const queuedParent = (overrides: Partial<OutboxEntry> = {}) =>
    entryOf(
      'WISHLIST_ITEM',
      { name: 'Fone', targetPrice: 60 },
      {
        clientMutationId: 'm-parent',
        clientResourceId: 'item-1',
        operation: 'CREATE',
        target: { clientResourceId: 'item-1' },
        status: 'PENDING',
        conflict: null,
        ...overrides,
      },
    )
  const mapping = (serverId: number) => ({
    resourceType: 'WISHLIST_ITEM' as const,
    clientResourceId: 'item-1',
    serverId,
    serverVersion: 0,
    mappedAt: '2026-07-01T12:00:00Z',
  })

  beforeEach(() => {
    Object.assign(vault, { entries: [], mappings: [] })
  })

  it.each([
    ['USD', 'BRL'],
    ['JPY', 'USD'],
  ])('reads %s from the parent queued offline, not the %s base', async (parentBase, base) => {
    settingsBody = { baseCurrency: base }
    Object.assign(vault, { entries: [queuedParent({ baseCurrency: parentBase as 'USD' })] })
    const user = userEvent.setup()
    renderDialog(option({ clientResourceId: 'item-1' }))

    const price = await screen.findByLabelText(`Preço (${parentBase})`)
    expect(price).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][2]).toEqual({ expectedCurrency: parentBase })
  })

  it('takes the latest revision of the queued parent, not the one it was queued with', async () => {
    Object.assign(vault, {
      entries: [queuedParent({ baseCurrency: 'JPY', payload: { name: 'Fone', targetPrice: 1500 } })],
    })
    renderDialog(option({ clientResourceId: 'item-1' }))
    expect(await screen.findByLabelText('Preço (JPY)')).toHaveValue('60')
  })

  it('prefers a currency carried by the queued parent payload over its stamp', async () => {
    Object.assign(vault, {
      entries: [
        queuedParent({
          baseCurrency: 'BRL',
          payload: { name: 'Fone', targetPrice: 60, currency: 'EUR' },
        }),
      ],
    })
    renderDialog(option({ clientResourceId: 'item-1' }))
    expect(await screen.findByLabelText('Preço (EUR)')).toBeInTheDocument()
  })

  it('follows a mapped parent to the server item, by its client id', async () => {
    Object.assign(vault, { mappings: [mapping(55)] })
    wishlistBody = [{ id: 55, currency: 'JPY' }]
    renderDialog(option({ clientResourceId: 'item-1' }))
    expect(await screen.findByLabelText('Preço (JPY)')).toBeInTheDocument()
  })

  it('reads a parent addressed by its server id even when a mapping exists too', async () => {
    wishlistBody = [{ id: 55, currency: 'USD' }]
    Object.assign(vault, { mappings: [mapping(55)] })
    renderDialog(option({ serverId: 55 }))
    expect(await screen.findByLabelText('Preço (USD)')).toBeInTheDocument()
  })

  it.each([
    ['PURCHASE_OPTION', { merchant: 'Loja', basePrice: 60 }, 'Preço'],
    ['PRICE_SNAPSHOT', { merchant: 'Loja', basePrice: 60, observedOn: '2026-07-01' }, 'Preço'],
  ] as const)(
    'cannot save a %s while the parent currency is unknown, and says why',
    async (resourceType, payload, label) => {
      const user = userEvent.setup()
      renderDialog(entryOf(resourceType, { ...payload, item: { clientResourceId: 'item-1' } }))

      expect(await screen.findByText('Aguardando a moeda do item para salvar.')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Salvar e tentar de novo' })).toBeDisabled()
      expect(screen.queryByLabelText(/\(BRL\)/)).not.toBeInTheDocument()
      expect(screen.getByLabelText(label)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
      expect(reviseAndRetry).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['PURCHASE_OPTION', { merchant: 'Loja', basePrice: 60 }],
    ['PRICE_SNAPSHOT', { merchant: 'Loja', basePrice: 60, observedOn: '2026-07-01' }],
  ] as const)(
    'explains the disabled save of a %s to assistive tech, and Cancelar still works',
    async (resourceType, payload) => {
      const user = userEvent.setup()
      const { onClose } = renderDialog(
        entryOf(resourceType, { ...payload, item: { clientResourceId: 'item-1' } }),
      )
      const save = await screen.findByRole('button', { name: 'Salvar e tentar de novo' })
      expect(save).toBeDisabled()
      expect(save).toHaveAccessibleDescription('Aguardando a moeda do item para salvar.')
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))
      expect(onClose).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['loading', 'PURCHASE_OPTION'],
    ['failed', 'PURCHASE_OPTION'],
    ['loading', 'PRICE_SNAPSHOT'],
    ['failed', 'PRICE_SNAPSHOT'],
  ] as const)(
    'keeps a serverId parent unresolved while GET /wishlist is %s (%s): no reais anywhere',
    async (mode, resourceType) => {
      vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
        if (!String(input).includes('/wishlist')) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (mode === 'loading') return new Promise<Response>(() => undefined)
        return new Response(JSON.stringify({ title: 'Erro' }), {
          status: 500,
          headers: { 'Content-Type': 'application/problem+json' },
        })
      })
      renderDialog(
        entryOf(resourceType, {
          merchant: 'Loja',
          basePrice: 60,
          observedOn: '2026-07-01',
          item: { serverId: 7 },
        }),
      )
      await act(async () => {})
      const save = screen.getByRole('button', { name: 'Salvar e tentar de novo' })
      expect(save).toBeDisabled()
      expect(save).toHaveAccessibleDescription('Aguardando a moeda do item para salvar.')
      expect(screen.getByLabelText('Preço')).toHaveValue('60')
      expect(screen.getByLabelText('Preço')).toBeDisabled()
      expect(screen.queryByLabelText(/\(BRL\)/)).not.toBeInTheDocument()
    },
  )

  it('lets the save through once the parent currency arrives', async () => {
    wishlistBody = [{ id: 7, currency: 'USD' }]
    const user = userEvent.setup()
    renderDialog(option({ serverId: 7 }))
    expect(await screen.findByLabelText('Preço (USD)')).toBeInTheDocument()
    expect(screen.queryByText('Aguardando a moeda do item para salvar.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
  })
})

describe('closing while a save is in flight', () => {
  it('blocks every way out until the save settles, then reports the failure', async () => {
    let fail!: (reason: unknown) => void
    reviseAndRetry.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(onClose).not.toHaveBeenCalled()

    // Escape raises a cancelable `cancel` on the native dialog.
    const escape = new Event('cancel', { cancelable: true })
    act(() => {
      screen.getByRole('dialog').dispatchEvent(escape)
    })
    expect(escape.defaultPrevented).toBe(true)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      fail(new Error('disk full'))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível salvar a alteração. Tente novamente.',
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    // Settled: the way out is open again.
    const later = new Event('cancel', { cancelable: true })
    act(() => {
      screen.getByRole('dialog').dispatchEvent(later)
    })
    expect(later.defaultPrevented).toBe(false)
    onClose.mockClear()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('a base currency the form and the save read at different moments', () => {
  /** A root entry the way real writes leave it: no snapshot, no currency in the payload. */
  const rootEntry = () =>
    entryOf(
      'TRANSACTION',
      { amount: 2500, description: 'Mercado', date: '2026-07-01' },
      {
        conflict: {
          conflictType: 'BASE_CURRENCY_CHANGED',
          localBaseVersion: 1,
          serverVersion: 1,
          serverSnapshot: null,
          resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
          detail: 'A moeda base mudou desde que esta alteração foi feita.',
        },
      },
    )

  /** The app default (main.tsx): a cached value counts as fresh for 30 s. */
  function appClient(cachedBase?: string) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } },
    })
    if (cachedBase) client.setQueryData(['settings'], { baseCurrency: cachedBase })
    return client
  }

  const save = () => screen.getByRole('button', { name: 'Salvar e tentar de novo' })

  it('does not offer to save while the cached base is being re-read', async () => {
    let release!: () => void
    settingsGate = new Promise<void>((resolve) => {
      release = resolve
    })
    settingsBody = { baseCurrency: 'JPY' }
    renderDialog(rootEntry(), vi.fn(), appClient('BRL'))

    expect(screen.getByLabelText('Valor (BRL)')).toBeInTheDocument()
    const checking = await screen.findByRole('button', { name: 'Verificando a moeda…' })
    expect(checking).toBeDisabled()
    // A wait with no deadline must not trap the person: Cancelar stays usable,
    // and the disabled button says why.
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
    expect(checking).toHaveAccessibleDescription(/Verificando a moeda base/)

    await act(async () => {
      release()
    })
    expect(await screen.findByLabelText('Valor (JPY)')).toBeInTheDocument()
    await waitFor(() => expect(save()).toBeEnabled())
  })

  it('passes the displayed currency and reads settings no further when it saves', async () => {
    settingsBody = { baseCurrency: 'BRL' }
    const user = userEvent.setup()
    renderDialog(rootEntry(), vi.fn(), appClient('BRL'))
    const field = await screen.findByLabelText('Valor (BRL)')
    await waitFor(() => expect(save()).toBeEnabled())
    await act(async () => {})

    const asked = () =>
      vi.mocked(fetch).mock.calls.filter((call) => String(call[0]).includes('/settings')).length
    const before = asked()
    await user.clear(field)
    await user.type(field, '31,75')
    await user.click(save())

    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalledTimes(1))
    expect(reviseAndRetry).toHaveBeenCalledWith('m-1', expect.objectContaining({ amount: 31.75 }), {
      expectedCurrency: 'BRL',
    })
    // The provider owns the one read that checks the base; the dialog has none.
    expect(asked()).toBe(before)
  })

  it('shows the alert and redraws in the base the provider found, saving nothing', async () => {
    const { BaseCurrencyChangedError } = await import('./BaseCurrencyChangedError')
    settingsBody = { baseCurrency: 'BRL' }
    const user = userEvent.setup()
    const { onClose } = renderDialog(rootEntry(), vi.fn(), appClient('BRL'))
    const field = await screen.findByLabelText('Valor (BRL)')
    await waitFor(() => expect(save()).toBeEnabled())

    // Another device moves the account to yen; the provider's read finds it.
    settingsBody = { baseCurrency: 'JPY' }
    reviseAndRetry.mockRejectedValueOnce(new BaseCurrencyChangedError('JPY'))
    await user.clear(field)
    await user.type(field, '25,00')
    await user.click(save())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A moeda base agora é JPY. Revise os valores e salve de novo.',
    )
    expect(screen.queryByText('Não foi possível salvar a alteração. Tente novamente.')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(await screen.findByLabelText('Valor (JPY)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Valor (BRL)')).not.toBeInTheDocument()

    // Reviewed in the new base, the same form saves.
    await waitFor(() => expect(save()).toBeEnabled())
    const yen = screen.getByLabelText('Valor (JPY)')
    await user.clear(yen)
    await user.type(yen, '25')
    await user.click(save())
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalledTimes(2))
    expect(reviseAndRetry).toHaveBeenLastCalledWith('m-1', expect.objectContaining({ amount: 25 }), {
      expectedCurrency: 'JPY',
    })
  })

  it('still saves when the cached base equals the fresh one', async () => {
    settingsBody = { baseCurrency: 'BRL' }
    const user = userEvent.setup()
    const { onClose } = renderDialog(rootEntry(), vi.fn(), appClient('BRL'))
    const field = await screen.findByLabelText('Valor (BRL)')
    await waitFor(() => expect(save()).toBeEnabled())
    await user.clear(field)
    await user.type(field, '31,75')
    await user.click(save())

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(reviseAndRetry).toHaveBeenCalledWith('m-1', expect.objectContaining({ amount: 31.75 }), {
      expectedCurrency: 'BRL',
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not ask the server for settings while the vault is offline', async () => {
    vault.state = 'UNLOCKED_OFFLINE'
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    client.setQueryData(['settings'], { baseCurrency: 'JPY' })
    renderDialog(rootEntry(), vi.fn(), client)

    expect(await screen.findByLabelText('Valor (JPY)')).toBeInTheDocument()
    await act(async () => {})
    const asked = vi
      .mocked(fetch)
      .mock.calls.map((call) => String(call[0]))
      .filter((url) => url.includes('/settings'))
    expect(asked).toEqual([])
  })
})

describe('a root CREATE that follows the base, with no base known', () => {
  const REASON = 'A moeda base ainda não é conhecida. Conecte-se para salvar.'
  const creates = [
    ['TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }, 'Valor'],
    ['BUDGET', { month: '2026-07', limitAmount: 25 }, 'Limite'],
    ['GOAL', { name: 'Viagem', targetAmount: 25 }, 'Valor alvo'],
    ['WISHLIST_ITEM', { name: 'Fone', targetPrice: 25 }, 'Preço alvo'],
  ] as const

  const create = (resourceType: SyncResourceType, payload: Record<string, unknown>) =>
    entryOf(resourceType, payload, {
      operation: 'CREATE',
      target: { clientResourceId: 'c-1' },
    })

  it.each(creates)(
    'disables the save of a %s, says why, and labels the amount without a currency',
    async (resourceType, payload, label) => {
      settingsStatus = 500
      const user = userEvent.setup()
      const { onClose } = renderDialog(create(resourceType, payload))

      expect(await screen.findByText(REASON)).toBeVisible()
      const save = screen.getByRole('button', { name: 'Salvar e tentar de novo' })
      expect(save).toBeDisabled()
      expect(save).toHaveAccessibleDescription(REASON)
      expect(screen.getByLabelText(label)).toBeDisabled()
      expect(screen.getByLabelText(label)).toHaveValue('25')
      expect(screen.queryByLabelText(/\(BRL\)/)).not.toBeInTheDocument()

      await user.click(save)
      expect(reviseAndRetry).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))
      expect(onClose).toHaveBeenCalledTimes(1)
    },
  )

  it('also waits offline when the settings cache is empty', async () => {
    vault.state = 'UNLOCKED_OFFLINE'
    renderDialog(create('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }))
    expect(await screen.findByText(REASON)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Salvar e tentar de novo' })).toBeDisabled()
    expect(screen.queryByLabelText(/\(BRL\)/)).not.toBeInTheDocument()
  })

  it.each(['JPY', 'USD'] as const)(
    'saves in %s once the base is known (cached offline)',
    async (base) => {
      vault.state = 'UNLOCKED_OFFLINE'
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
      client.setQueryData(['settings'], { baseCurrency: base })
      const user = userEvent.setup()
      renderDialog(
        create('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
        vi.fn(),
        client,
      )
      expect(await screen.findByLabelText(`Valor (${base})`)).toBeEnabled()
      expect(screen.queryByText(REASON)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
      await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
      expect(reviseAndRetry.mock.calls[0][2]).toEqual({ expectedCurrency: base })
    },
  )

  it('is not triggered by an UPDATE, which keeps the legacy reais reading', async () => {
    settingsStatus = 500
    renderDialog(entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }))
    expect(await screen.findByLabelText('Valor (BRL)')).toBeEnabled()
    expect(screen.queryByText(REASON)).not.toBeInTheDocument()
  })
})

describe('a second submit in the same tick', () => {
  it('calls reviseAndRetry once', async () => {
    reviseAndRetry.mockReturnValue(new Promise(() => undefined))
    renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await screen.findByRole('button', { name: 'Salvar e tentar de novo' })
    const form = screen.getByRole('dialog').querySelector('form') as HTMLFormElement
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    await act(async () => {})
    expect(reviseAndRetry).toHaveBeenCalledTimes(1)
  })
})

describe('a native close the page cannot veto', () => {
  it('reopens the dialog and still reports the failure', async () => {
    let fail!: (reason: unknown) => void
    reviseAndRetry.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()

    // Chromium: a second Escape with no user activation is not cancelable, and
    // the dialog closes by itself.
    const dialog = screen.getByRole('dialog') as HTMLDialogElement
    act(() => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: false }))
      dialog.close()
    })
    expect(dialog).toHaveAttribute('open')

    await act(async () => {
      fail(new Error('disk full'))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível salvar a alteração. Tente novamente.',
    )
    expect(dialog).toHaveAttribute('open')
  })
})

describe('installments', () => {
  const option = () =>
    entryOf('PURCHASE_OPTION', {
      merchant: 'Loja',
      basePrice: 100,
      installmentCount: 3,
      installmentAmount: 40,
      currency: 'BRL',
    })

  async function submitWith(label: string, value: string) {
    const user = userEvent.setup()
    renderDialog(option())
    const field = screen.getByLabelText(label)
    await user.clear(field)
    if (value) await user.type(field, value)
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
  }

  it.each(['0', '-2', '121', '1,5', '1.5', '9007199254740993'])(
    'refuses %s parcelas',
    async (value) => {
      await submitWith('Parcelas', value)
      expect(
        await screen.findByText('Informe um número inteiro de parcelas entre 1 e 120.'),
      ).toBeVisible()
      expect(reviseAndRetry).not.toHaveBeenCalled()
    },
  )

  it.each(['1', '120'])('accepts %s parcela(s)', async (value) => {
    await submitWith('Parcelas', value)
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][1]).toMatchObject({ installmentCount: Number(value) })
  })

  it.each(['0', '-5', '0,00'])('refuses an installment amount of %s', async (value) => {
    await submitWith('Valor da parcela (BRL)', value)
    expect(await screen.findByText('Informe um valor maior que zero.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it.each([
    ['Parcelas', 'Preencha o campo "Parcelas".'],
    ['Valor da parcela (BRL)', 'Informe um valor maior que zero.'],
  ])('keeps the dialog open when %s is cleared, since count and amount go together', async (label, message) => {
    await submitWith(label, '')
    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it.each([
    ['PURCHASE_OPTION', { merchant: 'Loja', basePrice: 100, currency: 'BRL' }],
    [
      'PRICE_SNAPSHOT',
      { merchant: 'Loja', basePrice: 100, observedOn: '2026-07-01', currency: 'BRL' },
    ],
  ] as const)(
    'asks for the missing half of a %s plan that carries only one of the two',
    async (resourceType, base) => {
      const user = userEvent.setup()
      renderDialog(entryOf(resourceType, { ...base, installmentCount: 3 }))
      const amount = screen.getByLabelText('Valor da parcela (BRL)')
      expect(amount).toHaveValue('')
      await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

      expect(await screen.findByText('Informe um valor maior que zero.')).toBeVisible()
      expect(reviseAndRetry).not.toHaveBeenCalled()

      await user.type(amount, '35')
      await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
      await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
      expect(reviseAndRetry.mock.calls[0][1]).toMatchObject({
        installmentCount: 3,
        installmentAmount: 35,
      })
    },
  )

  it.each([
    ['PURCHASE_OPTION', 'kind', { merchant: 'Loja', basePrice: 100 }],
    [
      'PRICE_SNAPSHOT',
      'paymentKind',
      { merchant: 'Loja', basePrice: 100, observedOn: '2026-07-01' },
    ],
  ] as const)(
    'requires count and amount of an INSTALLMENT %s even when the payload carries neither',
    async (resourceType, kindKey, base) => {
      const user = userEvent.setup()
      renderDialog(
        entryOf(resourceType, { ...base, currency: 'BRL', [kindKey]: 'INSTALLMENT' }),
      )
      expect(screen.getByLabelText('Parcelas')).toHaveValue('')
      expect(screen.getByLabelText('Valor da parcela (BRL)')).toHaveValue('')
      await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

      expect(await screen.findByText('Preencha o campo "Parcelas".')).toBeVisible()
      expect(screen.getByText('Informe um valor maior que zero.')).toBeVisible()
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(reviseAndRetry).not.toHaveBeenCalled()

      await user.type(screen.getByLabelText('Parcelas'), '3')
      await user.type(screen.getByLabelText('Valor da parcela (BRL)'), '35')
      await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
      await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
      expect(reviseAndRetry.mock.calls[0][1]).toMatchObject({
        installmentCount: 3,
        installmentAmount: 35,
      })
    },
  )

  it.each(['CASH', 'cash', undefined])(
    'does not require a plan when the kind is %s and the payload carries none',
    async (kind) => {
      const user = userEvent.setup()
      renderDialog(
        entryOf('PURCHASE_OPTION', { merchant: 'Loja', basePrice: 100, currency: 'BRL', kind }),
      )
      expect(screen.queryByLabelText('Parcelas')).not.toBeInTheDocument()
      await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
      await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    },
  )

  it('offers only the plan when an INSTALLMENT payload names nothing else editable', () => {
    const entry = entryOf('PURCHASE_OPTION', { kind: 'INSTALLMENT' })
    expect(editableFieldsOf(entry).map((field) => field.key)).toEqual([
      'installmentCount',
      'installmentAmount',
    ])
    expect(canEditAndRetry(entry)).toBe(true)
  })

  it('does not require an instalment plan of a cash option', async () => {
    const user = userEvent.setup()
    renderDialog(entryOf('PURCHASE_OPTION', { merchant: 'Loja', basePrice: 100, currency: 'BRL' }))
    expect(screen.queryByLabelText('Parcelas')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
  })

  it('applies the same limits to a price snapshot', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('PRICE_SNAPSHOT', {
        merchant: 'Loja',
        basePrice: 100,
        installmentCount: 3,
        installmentAmount: 40,
        observedOn: '2026-07-01',
        currency: 'BRL',
      }),
    )
    await user.clear(screen.getByLabelText('Parcelas'))
    await user.type(screen.getByLabelText('Parcelas'), '121')
    await user.clear(screen.getByLabelText('Valor da parcela (BRL)'))
    await user.type(screen.getByLabelText('Valor da parcela (BRL)'), '0')
    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(
      await screen.findByText('Informe um número inteiro de parcelas entre 1 e 120.'),
    ).toBeVisible()
    expect(screen.getByText('Informe um valor maior que zero.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })
})

describe('saving without typing anything', () => {
  it.each<[SyncResourceType, Record<string, unknown>]>([
    ['TRANSACTION', { amount: '25.00', description: 'Mercado ', date: '2026-07-01', notes: null }],
    ['BUDGET', { month: '2026-07', limitAmount: 400, categoryId: 3 }],
    ['GOAL', { name: 'Viagem', targetAmount: 25, currentAmount: 0, targetDate: null }],
    ['WISHLIST_ITEM', { name: 'Fone', notes: '', referencePrice: null, targetPrice: 60.5 }],
    ['PURCHASE_OPTION', { merchant: 'Loja', basePrice: 100, shipping: 0, installmentCount: null }],
    ['PRICE_SNAPSHOT', { merchant: 'Loja', basePrice: 2, observedOn: '2026-07-01', offerUrl: null }],
  ])('leaves a %s where it was in the queue', async (resourceType, payload) => {
    const entry = entryOf(resourceType, payload)
    Object.assign(entry.conflict!, { serverSnapshot: { currency: 'BRL' } })
    const later = {
      ...entry,
      clientMutationId: 'm-2',
      status: 'PENDING' as const,
      conflict: null,
      payload: { name: 'depois' },
    }
    const user = userEvent.setup()
    renderDialog(entry)

    await user.click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())

    const submitted = reviseAndRetry.mock.calls[0][1] as Record<string, unknown>
    expect(reviseQueued([entry, later], entry, submitted, 'BRL').map((one) => one.payload))
      .toEqual([submitted, later.payload])
    expect(submitted).toEqual(payload)
  })
})

describe('canEditAndRetry', () => {
  it('is false for a delete, which has nothing to edit', () => {
    expect(canEditAndRetry(entryOf('TRANSACTION', {}, { operation: 'DELETE' }))).toBe(false)
  })

  it('is false when the payload holds no editable field', () => {
    expect(canEditAndRetry(entryOf('TRANSACTION', { categoryId: 3 }))).toBe(false)
  })

  it('is true for an update that carries editable fields', () => {
    expect(canEditAndRetry(entryOf('BUDGET', { month: '2026-07', limitAmount: 400 }))).toBe(true)
  })
})
