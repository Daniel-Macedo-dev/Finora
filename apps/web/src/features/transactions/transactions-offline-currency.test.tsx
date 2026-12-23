import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { resealVault, unlockVault } from '../../offline/vaultCrypto'
import { deleteVault, loadVault, saveVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import type { Account, Category } from '../shared/types'
import OfflineSyncPage from '../offline-sync/OfflineSyncPage'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * A transaction created offline keeps the currency it was typed in: on the row,
 * in the queue and in what is later sent to the server. The real vault and the
 * real page, with only the server stubbed.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

function category(id: number, name: string, type: Category['type']): Category {
  return { id, name, type, active: true, isDefault: false }
}

const CATEGORY = category(1, 'Alimentação', 'EXPENSE')
const CATEGORIES = [
  CATEGORY,
  category(2, 'Transporte', 'EXPENSE'),
  category(3, 'Salário', 'INCOME'),
]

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

const ACCOUNTS = [
  account(10, 'Conta dólar', 'USD'),
  account(11, 'Reserva dólar', 'USD'),
  account(30, 'Conta real', 'BRL'),
]

/** A transaction the server already has: USD, on the dollar account, fully filled. */
const SERVER_ROW: Transaction = {
  id: 5,
  type: 'EXPENSE',
  amount: 40,
  currency: 'USD',
  description: 'Assinatura',
  date: '2026-08-10',
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
  account: { id: 10, name: 'Conta dólar', type: 'CHECKING' },
  paymentMethod: 'DEBIT',
  legacyCredit: false,
  financiallyActive: true,
  legacyConversionStatus: null,
  generatedCardPurchaseId: null,
  wishlistItemId: null,
  notes: 'Plano anual',
  version: 3,
}

const REFUSAL = 'A moeda da conta não é a do lançamento.'

let serverBase: CurrencyCode = 'BRL'
let serverRows: Transaction[] = []
/** Null: GET /accounts never answers. */
let serverAccounts: Account[] | null = ACCOUNTS

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  serverBase = 'BRL'
  serverRows = []
  serverAccounts = ACCOUNTS
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify(user))
      if (url.includes('/accounts') && !serverAccounts) return new Promise<Response>(() => {})
      const body = url.includes('/settings')
        ? { baseCurrency: serverBase }
        : url.includes('/accounts')
          ? serverAccounts
          : url.includes('/categories')
            ? CATEGORIES.filter(
                ({ type }) => !url.includes('type=') || url.includes(`type=${type}`),
              )
            : url.includes('/transactions')
              ? {
                  content: serverRows,
                  page: 0,
                  size: 20,
                  totalElements: serverRows.length,
                  totalPages: 1,
                }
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
async function offlinePage({ accountsNeverLoad = false } = {}) {
  const sent: WireEnvelope[] = []
  /** What the server does with the next batches; applied once this runs out. */
  const answers: ('REFUSED' | 'WRONG_ACCOUNT' | 'NO_ANSWER')[] = []
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
    sent.push(...envelopes)
    const answer = answers.shift()
    if (answer === 'NO_ANSWER') throw new Error('Sem resposta do servidor.')
    return envelopes.map((envelope, index) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: answer ? 'REJECTED' : 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: envelope.target.serverId ?? 100 + index,
      version: serverRows.find((row) => row.id === envelope.target.serverId)?.version ?? 0,
      result: null,
      conflict: null,
      error: answer
        ? { code: answer === 'WRONG_ACCOUNT' ? 'ACCOUNT_CURRENCY_MISMATCH' : answer, detail: REFUSAL }
        : null,
    }))
  }
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = (_page: 'transactions' | 'sync') => {}
  function Gate() {
    api.vault = useVault()
    const [page, setPage] = useState<'transactions' | 'sync'>()
    showPage = setPage
    if (!page || !api.vault.state.startsWith('UNLOCKED')) return null
    return page === 'sync' ? (
      <ConnectionProvider>
        <OfflineSyncPage />
      </ConnectionProvider>
    ) : (
      <TransactionsPage />
    )
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send}>
          <MemoryRouter>
            <Gate />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  act(() => api.vault.lock())
  await act(async () => {
    await api.vault.unlock(password, false)
  })
  expect(api.vault.state).toBe('UNLOCKED_OFFLINE')
  if (accountsNeverLoad) {
    serverAccounts = null
    client.removeQueries({ queryKey: ['accounts'] })
  }
  act(() => showPage('transactions'))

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

  // No pause between keystrokes: these tests type a lot and time nothing.
  const openSyncPage = () => act(() => showPage('sync'))

  return { api, client, sync, answers, openSyncPage, person: userEvent.setup({ delay: null }) }
}

type Harness = Awaited<ReturnType<typeof offlinePage>>

/** Writes a text into a field in one go: each keystroke would render the whole page. */
async function fill({ person }: Harness, field: HTMLElement, value: string) {
  await person.click(field)
  await person.paste(value)
}

/** Queues an edit of the server row, as the form would, changing only `changes`. */
async function queueUpdate({ api }: Harness, changes: Record<string, unknown>) {
  await act(async () => {
    await api.vault.queue({
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: String(SERVER_ROW.id),
      serverId: SERVER_ROW.id,
      baseVersion: SERVER_ROW.version,
      payload: {
        type: SERVER_ROW.type,
        amount: SERVER_ROW.amount,
        description: SERVER_ROW.description,
        date: SERVER_ROW.date,
        categoryId: SERVER_ROW.category.id,
        accountId: SERVER_ROW.account!.id,
        ...changes,
      },
      label: SERVER_ROW.description,
    })
  })
}

async function create(
  { api, person }: Harness,
  { description, amount, currency, accountName, paymentMethod, notes }: {
    description: string
    amount: string
    currency?: CurrencyCode
    accountName?: string
    paymentMethod?: string
    notes?: string
  },
) {
  const before = api.vault.entries.length
  await person.click(await screen.findByRole('button', { name: /^(Começar|Nova transação)/ }))
  const dialog = within(await screen.findByRole('dialog'))
  if (accountName) {
    await person.selectOptions(await dialog.findByLabelText('Conta (opcional)'), accountName)
  }
  if (currency) await person.selectOptions(dialog.getByLabelText('Moeda'), currency)
  if (paymentMethod) {
    await person.selectOptions(
      dialog.getByLabelText('Forma de pagamento (opcional)'),
      paymentMethod,
    )
  }
  const fields = [
    ...(notes ? [['Observações (opcional)', notes] as const] : []),
    [/^Valor \(/, amount] as const,
    ['Descrição', description] as const,
  ]
  for (const [label, value] of fields) {
    await person.click(dialog.getByLabelText(label))
    await person.paste(value)
  }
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

async function save({ person }: Harness, dialog: ReturnType<typeof within>) {
  await person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

async function saveEdit(
  harness: Harness,
  description: string,
  field: RegExp | string,
  value: string,
) {
  const dialog = await openEdit(harness, description)
  await harness.person.clear(dialog.getByLabelText(field))
  await fill(harness, dialog.getByLabelText(field), value)
  await save(harness, dialog)
}

async function rowOf(description: string): Promise<HTMLElement> {
  return (await screen.findByText(description)).closest('li') as HTMLElement
}

async function amountOf(description: string): Promise<string> {
  return (await rowOf(description)).querySelector('.money')?.textContent ?? ''
}

async function rowText(description: string): Promise<string> {
  return (await rowOf(description)).textContent ?? ''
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

  it.each([
    ['amount', /^Valor \(USD\)/, '120', 'Táxi', 120],
    ['description', 'Descrição', 'Corrida', 'Corrida', 100],
  ] as const)(
    'keeps the account of a create through an offline edit of the %s',
    async (_, field, value, description, amount) => {
      const harness = await offlinePage()
      await create(harness, { description: 'Táxi', amount: '100', accountName: 'Conta dólar' })

      const dialog = await openEdit(harness, 'Táxi')
      expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue('Conta dólar')
      await harness.person.clear(dialog.getByLabelText(field))
      await harness.person.type(dialog.getByLabelText(field), value)
      await save(harness, dialog)

      expect(await amountOf(description)).toBe(formatMoney(-amount, 'USD'))
      expect(await rowText(description)).toContain('Conta dólar')
      expect(harness.api.vault.entries).toHaveLength(1)
      expect(harness.api.vault.entries[0].payload).toMatchObject({ accountId: 10, amount })
      expect(harness.api.vault.entries[0].payload).not.toHaveProperty('currency')

      const [sent] = await harness.sync()
      expect(sent.payload).toMatchObject({ accountId: 10, amount, description })
      expect(sent.payload).not.toHaveProperty('currency')
    },
  )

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

  it('keeps the new account of a server transaction through a second offline edit', async () => {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()

    const first = await openEdit(harness, 'Assinatura')
    await harness.person.selectOptions(first.getByLabelText('Conta (opcional)'), 'Reserva dólar')
    await save(harness, first)
    expect(await rowText('Assinatura')).toContain('Reserva dólar')

    const second = await openEdit(harness, 'Assinatura')
    expect(second.getByLabelText('Conta (opcional)')).toHaveDisplayValue('Reserva dólar')
    await harness.person.clear(second.getByLabelText('Descrição'))
    await harness.person.type(second.getByLabelText('Descrição'), 'Streaming')
    await save(harness, second)

    expect(await rowText('Streaming')).toContain('Reserva dólar')
    expect(harness.api.vault.entries).toHaveLength(1)
    const [sent] = await harness.sync()
    expect(sent).toMatchObject({
      operation: 'UPDATE',
      payload: { accountId: 11, description: 'Streaming' },
    })
  })

  it.each(['server transaction', 'queued create'] as const)(
    'does not bring back what the first offline edit of a %s cleared',
    async (origin) => {
      if (origin === 'server transaction') serverRows = [SERVER_ROW]
      const harness = await offlinePage()
      if (origin === 'queued create') {
        await create(harness, {
          description: 'Assinatura',
          amount: '40',
          accountName: 'Conta dólar',
          paymentMethod: 'Débito',
          notes: 'Plano anual',
        })
      }

      const first = await openEdit(harness, 'Assinatura')
      await harness.person.selectOptions(
        first.getByLabelText('Conta (opcional)'),
        'Sem conta vinculada',
      )
      await harness.person.selectOptions(
        first.getByLabelText('Forma de pagamento (opcional)'),
        'Não informada',
      )
      await harness.person.clear(first.getByLabelText('Observações (opcional)'))
      await save(harness, first)
      expect(await rowText('Assinatura')).not.toContain('Conta dólar')
      expect(await rowText('Assinatura')).not.toContain('Débito')

      const second = await openEdit(harness, 'Assinatura')
      expect(second.getByLabelText('Conta (opcional)')).toHaveDisplayValue('Sem conta vinculada')
      expect(second.getByLabelText('Forma de pagamento (opcional)')).toHaveDisplayValue(
        'Não informada',
      )
      expect(second.getByLabelText('Observações (opcional)')).toHaveValue('')
      await harness.person.clear(second.getByLabelText('Descrição'))
      await harness.person.type(second.getByLabelText('Descrição'), 'Streaming')
      await save(harness, second)

      expect(await amountOf('Streaming')).toBe(formatMoney(-40, 'USD'))
      expect(harness.api.vault.entries).toHaveLength(1)
      const [sent] = await harness.sync()
      expect(sent.payload).not.toHaveProperty('accountId')
      expect(sent.payload).not.toHaveProperty('paymentMethod')
      expect(sent.payload).not.toHaveProperty('notes')
    },
  )

  it.each([
    ['server transaction', 'category', 'Transporte', 'EXPENSE', 2],
    ['server transaction', 'type', 'Salário', 'INCOME', 3],
    ['queued create', 'category', 'Transporte', 'EXPENSE', 2],
    ['queued create', 'type', 'Salário', 'INCOME', 3],
  ] as const)(
    'keeps what the first offline edit of a %s changed in the %s',
    async (origin, _, categoryName, type, categoryId) => {
      if (origin === 'server transaction') serverRows = [SERVER_ROW]
      const harness = await offlinePage()
      if (origin === 'queued create') {
        await create(harness, { description: 'Assinatura', amount: '40', currency: 'USD' })
      }
      const typeName = type === 'INCOME' ? 'Receita' : 'Despesa'

      const first = await openEdit(harness, 'Assinatura')
      await harness.person.click(first.getByRole('button', { name: typeName }))
      await first.findByRole('option', { name: categoryName })
      await harness.person.selectOptions(first.getByLabelText('Categoria'), categoryName)
      await save(harness, first)
      expect(await rowText('Assinatura')).toContain(categoryName)

      const second = await openEdit(harness, 'Assinatura')
      expect(second.getByRole('button', { name: typeName })).toHaveAttribute('aria-pressed', 'true')
      await second.findByRole('option', { name: categoryName })
      expect(second.getByLabelText('Categoria')).toHaveDisplayValue(categoryName)
      await harness.person.clear(second.getByLabelText('Descrição'))
      await harness.person.type(second.getByLabelText('Descrição'), 'Streaming')
      await save(harness, second)

      expect(await rowText('Streaming')).toContain(categoryName)
      expect(await amountOf('Streaming')).toBe(
        type === 'INCOME' ? `+${formatMoney(40, 'USD')}` : formatMoney(-40, 'USD'),
      )
      expect(harness.api.vault.entries).toHaveLength(1)
      const [sent] = await harness.sync()
      expect(sent.payload).toMatchObject({ type, categoryId })
    },
  )

  it.each(['server transaction', 'queued create'] as const)(
    'keeps an account that was archived after a %s used it',
    async (origin) => {
      if (origin === 'server transaction') serverRows = [SERVER_ROW]
      const harness = await offlinePage()
      if (origin === 'queued create') {
        await create(harness, {
          description: 'Assinatura',
          amount: '40',
          accountName: 'Conta dólar',
        })
      }
      serverAccounts = ACCOUNTS.map((each) => ({ ...each, archived: each.id === 10 }))
      act(() => {
        harness.client.setQueryData(['accounts'], serverAccounts)
      })

      const dialog = await openEdit(harness, 'Assinatura')
      expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue('Conta dólar')
      await harness.person.clear(dialog.getByLabelText('Descrição'))
      await harness.person.type(dialog.getByLabelText('Descrição'), 'Streaming')
      await save(harness, dialog)

      expect(harness.api.vault.entries[0].payload).toMatchObject({ accountId: 10 })
    },
  )

  it.each([
    ['whose accounts are not loaded yet', true, 10, 'Conta dólar'],
    ['moved to an account while none is loaded', true, 11, 'Conta'],
    ['on an account that is no longer listed', false, 99, 'Conta'],
  ] as const)(
    'keeps the account of a server transaction %s',
    async (_, accountsNeverLoad, accountId, shownAs) => {
      serverRows = [SERVER_ROW]
      const harness = await offlinePage({ accountsNeverLoad })
      await queueUpdate(harness, { accountId })

      expect(await rowText('Assinatura')).toContain(shownAs)
      const dialog = await openEdit(harness, 'Assinatura')
      expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue(shownAs)
      await harness.person.clear(dialog.getByLabelText('Descrição'))
      await harness.person.type(dialog.getByLabelText('Descrição'), 'Streaming')
      await save(harness, dialog)

      expect(harness.api.vault.entries[0].payload).toMatchObject({
        accountId,
        description: 'Streaming',
      })
    },
  )

  it('shows a queued create on an account only once its currency is known', async () => {
    const harness = await offlinePage({ accountsNeverLoad: true })
    await act(async () => {
      await harness.api.vault.queue({
        ...LEGACY_CREATE,
        payload: { ...LEGACY_CREATE.payload, accountId: 10 },
      })
    })
    await screen.findByRole('button', { name: /^Começar/ })
    expect(screen.queryByText('Antiga')).not.toBeInTheDocument()

    act(() => {
      harness.client.setQueryData(['accounts'], ACCOUNTS)
    })

    expect(await amountOf('Antiga')).toBe(formatMoney(-100, 'USD'))
    expect(await rowText('Antiga')).toContain('Conta dólar')
    expect(harness.api.vault.entries[0].payload).toMatchObject({ accountId: 10 })
  })

  it('keeps a category that is not in the loaded list', async () => {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()
    await queueUpdate(harness, { categoryId: 99 })

    expect(await rowText('Assinatura')).toContain('Categoria')
    expect(await rowText('Assinatura')).not.toContain('Alimentação')
    const dialog = await openEdit(harness, 'Assinatura')
    expect(dialog.getByLabelText('Categoria')).toHaveDisplayValue('Categoria')
    await harness.person.clear(dialog.getByLabelText('Descrição'))
    await harness.person.type(dialog.getByLabelText('Descrição'), 'Streaming')
    await save(harness, dialog)

    expect(harness.api.vault.entries[0].payload).toMatchObject({ categoryId: 99 })
  })

  it.each(['BRL', 'EUR'] as const)(
    'refuses moving an old entry to an account of another currency (base now %s)',
    async (baseNow) => {
      const harness = await offlinePage()
      await act(async () => {
        await harness.api.vault.queue(LEGACY_CREATE)
      })
      act(() => {
        harness.client.setQueryData(['settings'], { baseCurrency: baseNow })
      })
      const [before] = harness.api.vault.entries

      const dialog = await openEdit(harness, 'Antiga')
      await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Conta dólar')
      await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))

      expect(await dialog.findByRole('alert')).toHaveTextContent(
        'Este lançamento é em BRL e não pode ser movido para uma conta em USD.',
      )
      expect(harness.api.vault.entries).toEqual([before])
    },
  )

  it.each([
    ['with the base recorded', 'BRL'],
    ['with no base recorded', undefined],
  ] as const)(
    'moves an old entry %s to an account of the currency it was typed in',
    async (_, baseCurrency) => {
      const harness = await offlinePage()
      await act(async () => {
        await harness.api.vault.queue({ ...LEGACY_CREATE, baseCurrency })
      })

      const dialog = await openEdit(harness, 'Antiga')
      await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Conta real')
      await save(harness, dialog)

      expect(await amountOf('Antiga')).toBe(formatMoney(-100, 'BRL'))
      const [sent] = await harness.sync()
      expect(sent.payload).toMatchObject({ accountId: 30, amount: 100 })
      expect(sent.payload).not.toHaveProperty('currency')
    },
  )

  // The server reads an entry with no recorded base as one typed in reais.
  it('refuses moving an old entry with no base recorded to a dollar account', async () => {
    const harness = await offlinePage()
    await act(async () => {
      await harness.api.vault.queue({ ...LEGACY_CREATE, baseCurrency: undefined })
    })
    const [before] = harness.api.vault.entries

    const dialog = await openEdit(harness, 'Antiga')
    await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Conta dólar')
    await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Este lançamento é em BRL e não pode ser movido para uma conta em USD.',
    )
    expect(harness.api.vault.entries).toEqual([before])
    const [sent] = await harness.sync()
    expect(sent.payload).toEqual(LEGACY_CREATE.payload)
  })

  /** The app closes and is opened again: only what was stored is left. */
  async function reopen({ api }: Harness) {
    act(() => api.vault.lock())
    await act(async () => {
      await api.vault.unlock(password, false)
    })
  }

  const SAVED_WITH_CENTS = { ...SERVER_ROW, amount: 40.5 }

  it.each([
    ['reais', 'Conta real', 'BRL'],
    ['yen', 'Conta iene', 'JPY'],
  ] as const)(
    'does not queue moving a saved dollar record to an account in %s',
    async (_, accountName, currency) => {
      serverRows = [SAVED_WITH_CENTS]
      serverAccounts = [...ACCOUNTS, account(40, 'Conta iene', 'JPY')]
      const harness = await offlinePage()

      const dialog = await openEdit(harness, 'Assinatura')
      await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), accountName)
      await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))

      expect(await dialog.findByRole('alert')).toHaveTextContent(
        `Este lançamento é em USD e não pode ser movido para uma conta em ${currency}.`,
      )
      expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue(accountName)
      expect(dialog.getByLabelText(/^Valor \(USD\)/)).toHaveValue('40,50')
      expect(harness.api.vault.entries).toEqual([])
    },
  )

  it('queues moving a saved dollar record to another dollar account', async () => {
    serverRows = [SAVED_WITH_CENTS]
    const harness = await offlinePage()

    const dialog = await openEdit(harness, 'Assinatura')
    await harness.person.selectOptions(dialog.getByLabelText('Conta (opcional)'), 'Reserva dólar')
    await save(harness, dialog)

    expect(harness.api.vault.entries).toHaveLength(1)
    expect(harness.api.vault.entries[0]).toMatchObject({
      operation: 'UPDATE',
      payload: { accountId: 11, amount: 40.5 },
    })
  })

  it('lets a refused account change queued by an older version be sent without it', async () => {
    serverRows = [SAVED_WITH_CENTS]
    const harness = await offlinePage()
    await rowOf('Assinatura')
    await queueUpdate(harness, { accountId: 30, amount: 40.5 })
    harness.answers.push('WRONG_ACCOUNT')
    await harness.sync()
    await reopen(harness)
    harness.openSyncPage()

    await harness.person.click(
      await screen.findByRole('button', { name: /Editar.*Assinatura|Editar e tentar/ }),
    )
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByLabelText('Valor (USD)')).toHaveValue('40,50')
    expect(dialog.getByRole('status')).toHaveTextContent(
      'A conta escolhida é em BRL e o lançamento é em USD: ele será reenviado sem a troca de conta.',
    )
    await harness.person.click(dialog.getByRole('button', { name: 'Salvar e tentar de novo' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(harness.api.vault.entries).toHaveLength(1)
    expect(harness.api.vault.entries[0]).toMatchObject({
      status: 'PENDING',
      payload: { accountId: 10, amount: 40.5 },
    })
  })

  it('keeps an old entry in reais on the row and through an edit after the base changes', async () => {
    const harness = await offlinePage()
    await act(async () => {
      await harness.api.vault.queue({
        ...LEGACY_CREATE,
        payload: { ...LEGACY_CREATE.payload, amount: 100.5 },
      })
    })
    serverBase = 'JPY'
    act(() => {
      harness.client.setQueryData(['settings'], { baseCurrency: 'JPY' })
    })
    await reopen(harness)

    expect(await amountOf('Antiga')).toBe(formatMoney(-100.5, 'BRL'))
    await saveEdit(harness, 'Antiga', 'Descrição', 'Corrigida')
    await reopen(harness)

    expect(await amountOf('Corrigida')).toBe(formatMoney(-100.5, 'BRL'))
    const [sent] = await harness.sync()
    expect(sent).toMatchObject({ baseCurrency: 'BRL', payload: { amount: 100.5 } })
    expect(sent.payload).not.toHaveProperty('currency')
  })

  it.each([
    ['yen, which has no cents', 'JPY'],
    ['reais', 'BRL'],
  ] as const)('shows the cents of an old entry under a base in %s', async (_, base) => {
    serverBase = base
    const harness = await offlinePage()
    await act(async () => {
      await harness.api.vault.queue({
        ...LEGACY_CREATE,
        payload: { ...LEGACY_CREATE.payload, amount: 100.5 },
      })
    })
    act(() => {
      harness.client.setQueryData(['settings'], { baseCurrency: base })
    })
    const [before] = harness.api.vault.entries

    const dialog = await openEdit(harness, 'Antiga')
    // The entry was typed in reais, whatever the base is now.
    expect(dialog.getByLabelText('Valor (BRL)')).toHaveValue('100,50')
    await harness.person.clear(dialog.getByLabelText('Descrição'))
    await fill(harness, dialog.getByLabelText('Descrição'), 'Corrigida')
    await save(harness, dialog)

    expect(harness.api.vault.entries[0]).toMatchObject({
      baseCurrency: before.baseCurrency,
      payload: { description: 'Corrigida', amount: 100.5 },
    })
    const [sent] = await harness.sync()
    expect(sent.payload).toMatchObject({ amount: 100.5 })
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

  /** A server transaction moved to the real account offline, which the server refuses. */
  async function refusedMove() {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()
    await rowOf('Assinatura')
    await queueUpdate(harness, { accountId: 30 })
    harness.answers.push('REFUSED')
    await harness.sync()
    return harness
  }

  /** The server row as it is after a change, read again by the page. */
  async function serverNow(harness: Harness, changes: Partial<Transaction>) {
    serverRows = [{ ...SERVER_ROW, ...changes }]
    await act(async () => {
      await harness.client.invalidateQueries({ queryKey: ['transactions'] })
    })
  }

  const RESERVE = { account: { id: 11, name: 'Reserva dólar', type: 'CHECKING' as const } }

  it('shows a refused change, to be corrected, while nothing later was accepted', async () => {
    const harness = await refusedMove()

    expect(await rowText('Assinatura')).toContain('Conta real')
    expect(await rowText('Assinatura')).toContain('Falha')
    const dialog = await openEdit(harness, 'Assinatura')
    expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue('Conta real')
  })

  it.each([
    ['another account', 'queued', 11, 'Reserva dólar', 4],
    // The server changes nothing, so the version it holds stays the same.
    ['the original account again', 'queued', 10, 'Conta dólar', 3],
    ['another account', 'made online', 11, 'Reserva dólar', 4],
  ] as const)(
    'does not lay a refused change over a later accepted one (%s, %s)',
    async (_, how, accountId, accountName, version) => {
      const harness = await refusedMove()
      const changes = { ...(accountId === 11 ? RESERVE : {}), version }

      if (how === 'queued') {
        await queueUpdate(harness, { accountId })
        await serverNow(harness, changes)
        await harness.sync()
        expect(harness.api.vault.entries).toHaveLength(1)
      }
      await serverNow(harness, changes)

      await waitFor(async () => expect(await rowText('Assinatura')).toContain(accountName))
      expect(await rowText('Assinatura')).not.toContain('Conta real')
      expect(await rowText('Assinatura')).not.toContain('Falha')
      const dialog = await openEdit(harness, 'Assinatura')
      expect(dialog.getByLabelText('Conta (opcional)')).toHaveDisplayValue(accountName)
      await harness.person.click(dialog.getByRole('button', { name: 'Cancelar' }))

      // Still explained in the sync page, and removable there.
      harness.openSyncPage()
      expect(await screen.findByText(REFUSAL)).toBeInTheDocument()
      await harness.person.click(screen.getByRole('button', { name: 'Descartar: Assinatura' }))
      const confirm = within(await screen.findByRole('dialog'))
      await harness.person.click(confirm.getByRole('button', { name: /^(Descartar|Confirmar)/ }))
      await waitFor(() => expect(harness.api.vault.entries).toEqual([]))
    },
  )

  it.each([
    ['refused too', 'REFUSED', 'FAILED_PERMANENT'],
    ['not answered', 'NO_ANSWER', 'FAILED_RETRYABLE'],
  ] as const)(
    'keeps both changes when the one after a refusal is %s',
    async (_, answer, status) => {
      const harness = await refusedMove()
      await queueUpdate(harness, { accountId: 11 })
      harness.answers.push(answer)
      await harness.sync()

      expect(harness.api.vault.entries.map((entry) => entry.status)).toEqual([
        'FAILED_PERMANENT',
        status,
      ])
      // The row shows the last change, marked as not saved.
      expect(await rowText('Assinatura')).toContain('Reserva dólar')
      expect(await rowText('Assinatura')).toContain('Falha')
    },
  )

  it('stays when the create is edited while it is being sent', async () => {
    const harness = await offlinePage()
    await create(harness, { description: 'Hotel', amount: '100', currency: 'USD' })
    // The stored copy as it is while the request is out.
    const stored = (await loadVault())!
    const { payload, session } = await unlockVault(stored, password)
    const inFlight = { ...payload.outbox[0], status: 'SYNCING' as const }
    await saveVault(await resealVault({ ...payload, outbox: [inFlight] }, session))
    await act(async () => {
      await harness.api.vault.resync()
    })

    await saveEdit(harness, 'Hotel', 'Descrição', 'Pousada')

    const [first, second] = harness.api.vault.entries
    expect(harness.api.vault.entries).toHaveLength(2)
    expect(first).toEqual(inFlight)
    expect(second).toMatchObject({
      operation: 'UPDATE',
      payload: { amount: 100, description: 'Pousada', currency: 'USD' },
    })
    // The row is the create as the edit waiting behind it left it.
    expect(await amountOf('Pousada')).toBe(formatMoney(-100, 'USD'))
  })
})
