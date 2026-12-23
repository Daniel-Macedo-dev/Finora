import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { QueueRequest } from '../../offline/outbox/queue'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * A refused edit of a server record that names no currency is in the currency
 * that record has, whatever the base is. When that is not known, none is shown
 * and nothing is saved.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

/** What the server answers per path; anything else is an empty list. */
let answers: Record<string, unknown> = {}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  answers = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^.*\/api/, '')
      if (path === '/auth/me') return new Response(JSON.stringify(user))
      const body = path.startsWith('/settings') ? { baseCurrency: 'BRL' } : (answers[path] ?? [])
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

/** The sync page over one queued edit the server refused. */
async function refused(request: QueueRequest, seed?: (client: QueryClient) => void) {
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'REJECTED',
      clientResourceId: null,
      resourceId: null,
      version: null,
      result: null,
      conflict: null,
      error: { code: 'VALIDATION', detail: 'O servidor recusou o valor.' },
    }))
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible ? <OfflineSyncPage /> : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  seed?.(client)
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
  await act(async () => {
    await api.vault.queue(request)
  })
  await act(async () => {
    await api.vault.replay()
  })
  expect(api.vault.entries[0]?.status).toBe('FAILED_PERMANENT')
  act(() => showPage())
  const person = userEvent.setup()
  await person.click(screen.getByRole('button', { name: `Editar e tentar de novo: ${request.label}` }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Editar e tentar de novo' }))
  return { api, person, dialog }
}

function update(
  resourceType: QueueRequest['resourceType'],
  serverId: number,
  payload: Record<string, unknown>,
): QueueRequest {
  return {
    resourceType,
    operation: 'UPDATE',
    clientResourceId: String(serverId),
    serverId,
    baseVersion: 0,
    baseCurrency: 'BRL',
    payload,
    label: 'Ramen',
  }
}

const goalEdit = update('GOAL', 3, { name: 'Viagem', targetAmount: 1500 })
const itemEdit = update('WISHLIST_ITEM', 4, { name: 'Camera', priority: 'HIGH', targetPrice: 1500 })
const expenseEdit = update('TRANSACTION', 12, {
  type: 'EXPENSE',
  amount: 1500,
  description: 'Ramen',
  date: '2026-07-01',
  categoryId: 1,
})

const GOAL = { id: 3, name: 'Viagem', targetAmount: 1500, currentAmount: 0, currency: 'JPY', version: 0 }
const ITEM = { id: 4, name: 'Camera', currency: 'JPY', version: 0 }
const EXPENSE = { id: 12, amount: 1500, description: 'Ramen', currency: 'JPY', version: 0 }

describe('a refused edit of a record in yen', () => {
  it.each([
    ['cached goal', goalEdit, 'Valor alvo', (client: QueryClient) => {
      client.setQueryData(['goals'], [GOAL])
      answers['/goals'] = [GOAL]
    }],
    ['goal read from the server', goalEdit, 'Valor alvo', () => { answers['/goals'] = [GOAL] }],
    ['cached wishlist item', itemEdit, 'Preço alvo', (client: QueryClient) => {
      client.setQueryData(['wishlist'], [ITEM])
      answers['/wishlist'] = [ITEM]
    }],
    ['wishlist item read from the server', itemEdit, 'Preço alvo', () => { answers['/wishlist'] = [ITEM] }],
    ['cached transaction', expenseEdit, 'Valor', (client: QueryClient) =>
      client.setQueryData(['transactions', { month: '2026-07', page: 0 }], { content: [EXPENSE] })],
    ['transaction read from the server', expenseEdit, 'Valor', () => { answers['/transactions/12'] = EXPENSE }],
  ] as const)('is typed and saved in yen (%s)', async (_, request, label, seed) => {
    const { api, person, dialog } = await refused(request, seed)

    expect(await dialog.findByLabelText(`${label} (JPY)`)).toHaveValue('1500')
    expect(dialog.queryByLabelText(`${label} (BRL)`)).not.toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(api.vault.entries[0]?.status).toBe('PENDING'))
    expect(api.vault.entries[0]).toMatchObject({ baseCurrency: 'JPY', payload: request.payload })
  })

  it.each([
    ['goal', goalEdit, 'Valor alvo'],
    ['wishlist item', itemEdit, 'Preço alvo'],
    ['transaction', expenseEdit, 'Valor'],
  ] as const)('shows no currency and saves nothing for a %s that is not known', async (_, request, label) => {
    const { api, person, dialog } = await refused(request)
    await act(async () => {})

    expect(dialog.queryByLabelText(`${label} (BRL)`)).not.toBeInTheDocument()
    expect(dialog.getByLabelText(label)).toBeDisabled()
    const save = dialog.getByRole('button', { name: 'Salvar e tentar de novo' })
    expect(save).toBeDisabled()
    expect(save).toHaveAccessibleDescription(
      'A moeda deste registro ainda não é conhecida. Salve quando o Finora responder.',
    )
    await person.click(save)
    expect(api.vault.entries[0].status).toBe('FAILED_PERMANENT')
  })

  it('keeps a refused budget edit in the base, which is what a budget is in', async () => {
    const { dialog } = await refused(update('BUDGET', 5, { month: '2026-07', limitAmount: 400 }))

    expect(await dialog.findByLabelText('Limite (BRL)')).toHaveValue('400,00')
  })
})
