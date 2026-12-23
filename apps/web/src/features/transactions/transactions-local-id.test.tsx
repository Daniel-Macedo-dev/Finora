import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import TransactionsPage from './TransactionsPage'

/**
 * A row still waiting in the queue has only a local, negative id. That id never
 * reaches the API, and a refusal is read where the action was made. The real
 * vault and the real page, with only the server stubbed.
 */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'
const UNAVAILABLE = /Este registro não pode mais ser alterado aqui/

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

const SERVER_ROW = {
  id: 5,
  type: 'EXPENSE',
  amount: 40,
  currency: 'BRL',
  description: 'Assinatura',
  date: todayIso(),
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
  account: null,
  paymentMethod: null,
  legacyCredit: false,
  financiallyActive: true,
  legacyConversionStatus: null,
  generatedCardPurchaseId: null,
  wishlistItemId: null,
  notes: null,
  version: 3,
}

let serverRows: (typeof SERVER_ROW)[] = []
let writes: string[] = []

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  serverRows = []
  writes = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (method !== 'GET') writes.push(`${method} ${path}`)
      if (path === '/auth/me') return new Response(JSON.stringify(user))
      const body = path.startsWith('/settings')
        ? { baseCurrency: 'BRL' }
        : path.startsWith('/categories')
          ? [{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }]
          : path.startsWith('/transactions')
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
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible && api.vault.state.startsWith('UNLOCKED') ? <TransactionsPage /> : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send}>
        <ConnectionProvider>
          <MemoryRouter>
            <Gate />
          </MemoryRouter>
        </ConnectionProvider>
      </VaultProvider>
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
  act(() => showPage())

  /** Back online, with nothing sent yet. */
  function reconnect() {
    act(() => {
      api.vault.reconcileOnline(user)
    })
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
  }

  return { api, sent, reconnect, person: userEvent.setup() }
}

type Harness = Awaited<ReturnType<typeof offlinePage>>

async function queueExpense({ api }: Harness) {
  await act(async () => {
    await api.vault.queue({
      resourceType: 'TRANSACTION',
      operation: 'CREATE',
      clientResourceId: 'resource-bakery',
      baseVersion: null,
      baseCurrency: 'BRL',
      payload: {
        type: 'EXPENSE',
        amount: 12,
        description: 'Padaria',
        date: todayIso(),
        categoryId: 1,
      },
      label: 'Padaria',
    })
  })
}

/** What another tab does: the queued creation is cancelled by its deletion. */
async function deleteElsewhere({ api }: Harness) {
  await act(async () => {
    await api.vault.queue({
      resourceType: 'TRANSACTION',
      operation: 'DELETE',
      clientResourceId: 'resource-bakery',
      baseVersion: null,
      payload: {},
      label: 'Padaria',
    })
  })
  expect(api.vault.entries).toHaveLength(0)
}

async function openAction({ person }: Harness, description: string, action: 'Editar' | 'Excluir') {
  await person.click(await screen.findByRole('button', { name: `Ações de ${description}` }))
  await person.click(await screen.findByRole('menuitem', { name: action }))
  const dialog = within(await screen.findByRole('dialog'))
  if (action === 'Editar') await dialog.findByRole('option', { name: 'Alimentação' })
  return dialog
}

const save = ({ person }: Harness, dialog: ReturnType<typeof within>) =>
  person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))

const confirmDelete = ({ person }: Harness, dialog: ReturnType<typeof within>) =>
  person.click(dialog.getByRole('button', { name: 'Excluir' }))

describe('a queued row once the connection is back', () => {
  it('refuses the edit with a message, sending nothing and leaving the queue alone', async () => {
    const harness = await offlinePage()
    await queueExpense(harness)
    harness.reconnect()
    const queued = harness.api.vault.entries

    const dialog = await openAction(harness, 'Padaria', 'Editar')
    await save(harness, dialog)

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
    expect(harness.api.vault.entries).toEqual(queued)
  })

  it('refuses the deletion the same way', async () => {
    const harness = await offlinePage()
    await queueExpense(harness)
    harness.reconnect()
    const queued = harness.api.vault.entries

    const dialog = await openAction(harness, 'Padaria', 'Excluir')
    await confirmDelete(harness, dialog)

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
    expect(harness.api.vault.entries).toEqual(queued)
  })

  it('saves a form open while the queue was sent under the server id', async () => {
    const harness = await offlinePage()
    await queueExpense(harness)
    harness.reconnect()

    const dialog = await openAction(harness, 'Padaria', 'Editar')
    await harness.person.clear(dialog.getByLabelText('Descrição'))
    await harness.person.type(dialog.getByLabelText('Descrição'), 'Padaria da esquina')
    await act(async () => {
      await harness.api.vault.replay()
    })
    expect(screen.getByDisplayValue('Padaria da esquina')).toBeInTheDocument()
    await save(harness, dialog)

    await waitFor(() => expect(writes).toEqual(['PUT /transactions/100']))
    expect(harness.api.vault.entries).toHaveLength(0)
    expect(harness.sent.map((envelope) => envelope.operation)).toEqual(['CREATE'])
  })

  it('still sends the edit of a server record to its own id', async () => {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()
    harness.reconnect()

    await save(harness, await openAction(harness, 'Assinatura', 'Editar'))

    await waitFor(() => expect(writes).toContain('PUT /transactions/5'))
  })

  it('still sends the deletion of a server record to its own id', async () => {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()
    harness.reconnect()

    await confirmDelete(harness, await openAction(harness, 'Assinatura', 'Excluir'))

    await waitFor(() => expect(writes).toContain('DELETE /transactions/5'))
  })
})

describe('what the queue refuses', () => {
  it('is read in the form that was saving', async () => {
    const harness = await offlinePage()
    await queueExpense(harness)

    const dialog = await openAction(harness, 'Padaria', 'Editar')
    await deleteElsewhere(harness)
    await save(harness, dialog)

    expect(await dialog.findByRole('alert')).toHaveTextContent(UNAVAILABLE)
  })

  it('is read in the deletion confirmation', async () => {
    const harness = await offlinePage()
    await queueExpense(harness)

    const dialog = await openAction(harness, 'Padaria', 'Excluir')
    await deleteElsewhere(harness)
    await confirmDelete(harness, dialog)

    expect(await dialog.findByRole('alert')).toHaveTextContent(UNAVAILABLE)
  })
})
