import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import type { OutboxStatus } from '../../offline/outbox/types'
import { resealVault, unlockVault } from '../../offline/vaultCrypto'
import { deleteVault, loadVault, saveVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * Editing a record again while an earlier change of it has no answer: the row
 * and the form show what the person last saved, so the next edit builds on it,
 * and the server ends with every change. The real vault and page; the server is
 * a double.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }

const SERVER_ROW: Transaction = {
  id: 5,
  type: 'EXPENSE',
  amount: 40,
  currency: 'BRL',
  description: 'Assinatura',
  date: '2026-08-10',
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

let serverRows: Transaction[] = []

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  serverRows = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify(user))
      const body = url.includes('/settings')
        ? { baseCurrency: 'BRL' }
        : url.includes('/categories')
          ? [CATEGORY]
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

async function offlinePage() {
  const records = new Map<number, Record<string, unknown>>()
  let unanswered = 0
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
    if (unanswered > 0) {
      unanswered -= 1
      throw new Error('Sem resposta.')
    }
    return envelopes.map((envelope) => {
      const id = envelope.target.serverId ?? 100
      if (envelope.operation === 'DELETE') records.delete(id)
      else records.set(id, envelope.payload)
      return {
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        status: 'APPLIED',
        clientResourceId: envelope.target.clientResourceId ?? null,
        resourceId: id,
        version: envelope.operation === 'CREATE' ? 0 : (envelope.baseVersion ?? 0) + 1,
        result: null,
        conflict: null,
        error: null,
      }
    })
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

  async function goOffline() {
    act(() => api.vault.lock())
    await act(async () => {
      await api.vault.unlock(password, false)
    })
    expect(api.vault.state).toBe('UNLOCKED_OFFLINE')
  }
  async function sync() {
    act(() => {
      api.vault.reconcileOnline(user)
    })
    await act(async () => {
      await api.vault.replay()
    })
  }
  await goOffline()
  act(() => showPage())

  /** Sends the queue, gets no answer and loses the connection again. */
  async function sendWithoutAnswer() {
    unanswered = 1
    await sync()
    await goOffline()
  }

  /** The first queued entry as it is stored while its request is out. */
  async function setStoredStatus(status: OutboxStatus) {
    const { payload, session } = await unlockVault((await loadVault())!, password)
    const [first, ...rest] = payload.outbox
    const { notOnServer: _unsent, ...sent } = first
    void _unsent
    await saveVault(
      await resealVault({ ...payload, outbox: [{ ...sent, status }, ...rest] }, session),
    )
    await act(async () => {
      await api.vault.resync()
    })
  }

  return { api, records, sync, sendWithoutAnswer, setStoredStatus, person: userEvent.setup() }
}

type Harness = Awaited<ReturnType<typeof offlinePage>>

async function create({ api, person }: Harness, description: string, amount: string) {
  await person.click(await screen.findByRole('button', { name: /^(Começar|Nova transação)/ }))
  const dialog = within(await screen.findByRole('dialog'))
  await person.type(dialog.getByLabelText(/^Valor \(/), amount)
  await person.type(dialog.getByLabelText('Descrição'), description)
  await dialog.findByRole('option', { name: CATEGORY.name })
  await person.selectOptions(dialog.getByLabelText('Categoria'), CATEGORY.name)
  await person.click(dialog.getByRole('button', { name: 'Adicionar transação' }))
  await waitFor(() => expect(api.vault.entries).toHaveLength(1))
}

async function openAction({ person }: Harness, description: string, action: string) {
  await person.click(await screen.findByRole('button', { name: `Ações de ${description}` }))
  await person.click(await screen.findByRole('menuitem', { name: action }))
  return within(await screen.findByRole('dialog'))
}

async function saveEdit(
  harness: Harness,
  description: string,
  field: RegExp | string,
  value: string,
) {
  const dialog = await openAction(harness, description, 'Editar')
  await harness.person.clear(dialog.getByLabelText(field))
  await harness.person.type(dialog.getByLabelText(field), value)
  await harness.person.click(dialog.getByRole('button', { name: 'Salvar alterações' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

async function amountOf(description: string): Promise<string> {
  const row = (await screen.findByText(description)).closest('li') as HTMLElement
  return row.querySelector('.money')?.textContent ?? ''
}

/** Edits the description, then the amount, and checks the row and the form. */
async function editTwice(harness: Harness, description: string) {
  await saveEdit(harness, description, 'Descrição', 'Pousada')
  expect(await amountOf('Pousada')).toBeTruthy()

  const dialog = await openAction(harness, 'Pousada', 'Editar')
  expect(dialog.getByLabelText('Descrição')).toHaveValue('Pousada')
  await harness.person.click(dialog.getByRole('button', { name: 'Cancelar' }))

  await saveEdit(harness, 'Pousada', /^Valor \(/, '120')

  expect(await amountOf('Pousada')).toBe(formatMoney(-120, 'BRL'))
  expect(screen.queryByText(description)).not.toBeInTheDocument()
}

const BOTH_CHANGES = [expect.objectContaining({ description: 'Pousada', amount: 120 })]

// Each flow creates and reopens an encrypted copy and types in several forms:
// seconds when run alone, more than the default limit under the full suite.
describe('a second edit while an earlier change has no answer', { timeout: 20_000 }, () => {
  it('S9: builds on the first one when the create was sent and not answered', async () => {
    const harness = await offlinePage()
    await create(harness, 'Hotel', '100')
    await harness.sendWithoutAnswer()

    await editTwice(harness, 'Hotel')

    await harness.sync()
    expect([...harness.records.values()]).toEqual(BOTH_CHANGES)
    expect(harness.api.vault.entries).toEqual([])
  })

  it('S9: does the same while the create is being sent', async () => {
    const harness = await offlinePage()
    await create(harness, 'Hotel', '100')
    await harness.setStoredStatus('SYNCING')

    await editTwice(harness, 'Hotel')

    // The request ends without an answer, so the create is asked again.
    await harness.setStoredStatus('FAILED_RETRYABLE')
    await harness.sync()
    expect([...harness.records.values()]).toEqual(BOTH_CHANGES)
    expect(harness.api.vault.entries).toEqual([])
  })

  it('builds on an unanswered edit of a saved record', async () => {
    serverRows = [SERVER_ROW]
    const harness = await offlinePage()
    await saveEdit(harness, 'Assinatura', /^Valor \(/, '55')
    await harness.sendWithoutAnswer()

    await editTwice(harness, 'Assinatura')

    await harness.sync()
    expect([...harness.records.values()]).toEqual(BOTH_CHANGES)
    expect(harness.api.vault.entries).toEqual([])
  })

  it('keeps a record hidden once its deletion waits behind the create', async () => {
    const harness = await offlinePage()
    await create(harness, 'Hotel', '100')
    await harness.sendWithoutAnswer()
    await saveEdit(harness, 'Hotel', 'Descrição', 'Pousada')

    const dialog = await openAction(harness, 'Pousada', 'Excluir')
    await harness.person.click(dialog.getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(screen.queryByText('Pousada')).not.toBeInTheDocument())
    expect(screen.queryByText('Hotel')).not.toBeInTheDocument()
    await harness.sync()
    expect(harness.records.size).toBe(0)
    expect(harness.api.vault.entries).toEqual([])
  })
})
