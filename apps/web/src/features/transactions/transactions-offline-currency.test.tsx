import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import type { Account, Category } from '../shared/types'
import TransactionsPage from './TransactionsPage'

/**
 * A transaction created offline keeps the currency it was typed in: on the row,
 * in the queue and in what is later sent to the server. The real vault and the
 * real page, with only the server stubbed.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}

const CATEGORY: Category = {
  id: 1,
  name: 'Alimentação',
  type: 'EXPENSE',
  active: true,
  isDefault: false,
}

function account(id: number, name: string, currency: CurrencyCode): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 0,
    currency,
    archived: false,
    displayOrder: id,
  }
}

const ACCOUNTS = [account(10, 'Conta dólar', 'USD'), account(30, 'Conta real', 'BRL')]

let serverBase: CurrencyCode = 'BRL'

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  serverBase = 'BRL'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/settings')
        ? { baseCurrency: serverBase }
        : url.includes('/accounts')
          ? ACCOUNTS
          : url.includes('/categories')
            ? [CATEGORY]
            : url.includes('/transactions')
              ? { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }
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

/** The page over a vault unlocked without connection. */
async function offlinePage() {
  const sent: WireEnvelope[] = []
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
    sent.push(...envelopes)
    return envelopes.map((envelope, index) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: 100 + index,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    }))
  }
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = false
  function Gate() {
    api.vault = useVault()
    return showPage && api.vault.state.startsWith('UNLOCKED') ? <TransactionsPage /> : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send}>
        <MemoryRouter>
          <Gate />
        </MemoryRouter>
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  act(() => api.vault.lock())
  showPage = true
  await act(async () => {
    await api.vault.unlock(password, false)
  })
  expect(api.vault.state).toBe('UNLOCKED_OFFLINE')

  /** Reconnects and sends the queue; returns what went to the server. */
  async function sync(): Promise<WireEnvelope[]> {
    act(() => {
      api.vault.reconcileOnline(user)
    })
    await act(async () => {
      await api.vault.replay()
    })
    return sent
  }

  return { api, client, sync, person: userEvent.setup() }
}

type Harness = Awaited<ReturnType<typeof offlinePage>>

async function create(
  { api, person }: Harness,
  { description, amount, currency, accountName }: {
    description: string
    amount: string
    currency?: CurrencyCode
    accountName?: string
  },
) {
  const before = api.vault.entries.length
  await person.click(await screen.findByRole('button', { name: /^(Começar|Nova transação)/ }))
  const dialog = within(await screen.findByRole('dialog'))
  if (accountName) {
    await person.selectOptions(await dialog.findByLabelText('Conta (opcional)'), accountName)
  }
  if (currency) await person.selectOptions(dialog.getByLabelText('Moeda'), currency)
  await person.type(dialog.getByLabelText(/^Valor \(/), amount)
  await person.type(dialog.getByLabelText('Descrição'), description)
  await dialog.findByRole('option', { name: CATEGORY.name })
  await person.selectOptions(dialog.getByLabelText('Categoria'), CATEGORY.name)
  await person.click(dialog.getByRole('button', { name: 'Adicionar transação' }))
  await waitFor(() => expect(api.vault.entries).toHaveLength(before + 1))
}

async function openEdit({ person }: Harness, description: string) {
  await person.click(await screen.findByRole('button', { name: `Ações de ${description}` }))
  await person.click(await screen.findByRole('menuitem', { name: 'Editar' }))
  return within(await screen.findByRole('dialog'))
}

async function saveEdit(
  harness: Harness,
  description: string,
  field: RegExp | string,
  value: string,
) {
  const dialog = await openEdit(harness, description)
  await harness.person.clear(dialog.getByLabelText(field))
  await harness.person.type(dialog.getByLabelText(field), value)
  await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

async function amountOf(description: string): Promise<string> {
  const row = (await screen.findByText(description)).closest('li')
  return row?.querySelector('.money')?.textContent ?? ''
}

/** A create as the version that never queued a currency left it. */
const LEGACY_CREATE = {
  resourceType: 'TRANSACTION',
  operation: 'CREATE',
  clientResourceId: 'resource-old',
  baseVersion: null,
  baseCurrency: 'BRL',
  payload: {
    type: 'EXPENSE',
    amount: 100,
    description: 'Antiga',
    date: '2026-07-01',
    categoryId: 1,
  },
  label: 'Antiga',
} as const

describe('currency of a transaction created offline', () => {
  it('is the chosen one on the row, in the queue and in the request', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })

    expect(await amountOf('Hotel')).toBe(formatMoney(-100, 'USD'))
    expect(harness.api.vault.entries[0].payload).toMatchObject({ amount: 100, currency: 'USD' })

    const sent = await harness.sync()
    expect(sent).toHaveLength(1)
    expect(sent[0].payload).toMatchObject({ amount: 100, currency: 'USD' })
  })

  it.each([
    ['amount', /^Valor \(USD\)/, '120', 'Hotel', 120],
    ['description', 'Descrição', 'Pousada', 'Pousada', 100],
  ] as const)(
    'survives an offline edit of the %s, still as one create',
    async (_, field, value, description, amount) => {
      const harness = await offlinePage()
      await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })

      await saveEdit(harness, 'Hotel', field, value)

      expect(await amountOf(description)).toBe(formatMoney(-amount, 'USD'))
      expect(harness.api.vault.entries).toHaveLength(1)
      expect(harness.api.vault.entries[0]).toMatchObject({
        operation: 'CREATE',
        payload: { amount, description, currency: 'USD' },
      })

      const sent = await harness.sync()
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ operation: 'CREATE', payload: { amount, currency: 'USD' } })
    },
  )

  it('survives a second offline edit', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })

    await saveEdit(harness, 'Hotel', /^Valor \(USD\)/, '120')
    await saveEdit(harness, 'Hotel', 'Descrição', 'Pousada')

    expect(await amountOf('Pousada')).toBe(formatMoney(-120, 'USD'))
    expect(harness.api.vault.entries).toHaveLength(1)
    expect(harness.api.vault.entries[0].payload).toMatchObject({ amount: 120, currency: 'USD' })
  })

  it('does not follow a base currency that changes before the sync', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })

    serverBase = 'EUR'
    act(() => {
      harness.client.setQueryData(['settings'], { baseCurrency: 'EUR' })
    })

    expect(await amountOf('Hotel')).toBe(formatMoney(-100, 'USD'))
    const sent = await harness.sync()
    // A named currency is what keeps the server from comparing the base.
    expect(sent[0].payload).toMatchObject({ currency: 'USD' })
  })

  it('comes from the account when there is one, and is not sent', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Táxi', amount: '100', accountName: 'Conta dólar' })

    expect(await amountOf('Táxi')).toBe(formatMoney(-100, 'USD'))
    expect(harness.api.vault.entries[0].payload).toMatchObject({ accountId: 10 })
    expect(harness.api.vault.entries[0].payload).not.toHaveProperty('currency')

    const sent = await harness.sync()
    expect(sent[0].payload).not.toHaveProperty('currency')
  })

  it('stays the account one after an offline edit of a create on that account', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Táxi', amount: '100', accountName: 'Conta dólar' })

    await saveEdit(harness, 'Táxi', /^Valor \(USD\)/, '120')

    expect(await amountOf('Táxi')).toBe(formatMoney(-120, 'USD'))
    const [sent] = await harness.sync()
    // Either the account or the payload has to keep it in dollars.
    expect(sent.payload.accountId === 10 || sent.payload.currency === 'USD').toBe(true)
  })

  it('refuses moving a queued create to an account of another currency', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })
    const [before] = harness.api.vault.entries

    const dialog = await openEdit(harness, 'Hotel')
    await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Conta real')
    await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Este lançamento é em USD e não pode ser movido para uma conta em BRL.',
    )
    expect(harness.api.vault.entries).toEqual([before])
  })

  it('accepts an account of the same currency on edit', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })

    const dialog = await openEdit(harness, 'Hotel')
    await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Conta dólar')
    await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(await amountOf('Hotel')).toBe(formatMoney(-100, 'USD'))
    expect(harness.api.vault.entries[0].payload).toMatchObject({ accountId: 10 })
    expect(harness.api.vault.entries[0].payload).not.toHaveProperty('currency')
  })

  it('stays the base one for a create without account in the base currency', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Padaria', amount: '12' })

    expect(await amountOf('Padaria')).toBe(formatMoney(-12, 'BRL'))
  })

  it('leaves an entry queued without a currency as it was', async () => {
    const harness = await offlinePage()
    await act(async () => {
      await harness.api.vault.queue(LEGACY_CREATE)
    })

    expect(await amountOf('Antiga')).toBe(formatMoney(-100, 'BRL'))

    const [sent] = await harness.sync()
    expect(sent.baseCurrency).toBe('BRL')
    expect(sent.payload).toEqual(LEGACY_CREATE.payload)
  })

  it('does not name a currency when editing an entry queued without one', async () => {
    const harness = await offlinePage()
    await act(async () => {
      await harness.api.vault.queue(LEGACY_CREATE)
    })
    // The base on screen is not what the entry was typed in, so it is no source.
    act(() => {
      harness.client.setQueryData(['settings'], { baseCurrency: 'EUR' })
    })

    await saveEdit(harness, 'Antiga', 'Descrição', 'Corrigida')

    expect(harness.api.vault.entries[0].payload).not.toHaveProperty('currency')
    expect(harness.api.vault.entries[0].baseCurrency).toBe('BRL')
  })
})
