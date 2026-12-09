import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * The whole path, with the real vault: a conflicted update is edited in the
 * dialog and comes back out of the queue as a fresh pending mutation.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}

function conflictFor(clientMutationId: string, operation: 'UPDATE' | 'DELETE'): WireResult {
  return {
    clientMutationId,
    resourceType: 'TRANSACTION',
    operation,
    status: 'CONFLICT',
    clientResourceId: null,
    resourceId: null,
    version: null,
    result: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH',
      localBaseVersion: 0,
      serverVersion: 5,
      serverSnapshot: { amount: 80, currency: 'JPY' },
      resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
      detail: 'Alterado em outro dispositivo.',
    },
    error: null,
  }
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

async function conflictedVault() {
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const send = vi.fn(async (envelopes: { clientMutationId: string; operation: 'UPDATE' | 'DELETE' }[]) =>
    envelopes.map((envelope) => conflictFor(envelope.clientMutationId, envelope.operation)),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send as never}>
          <Probe />
          <OfflineSyncPage />
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  await act(async () => {
    await api.current!.enable(user, password)
  })
  await waitFor(() => expect(api.current?.state).toBe('UNLOCKED_ONLINE'))
  return api
}

async function queueUpdate(api: Awaited<ReturnType<typeof conflictedVault>>) {
  await act(async () => {
    await api.current!.queue({
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '11',
      serverId: 11,
      baseVersion: 0,
      payload: {
        type: 'EXPENSE',
        amount: 2500,
        description: 'Mercado',
        date: '2026-07-01',
        currency: 'JPY',
      },
      label: 'Mercado',
    })
  })
  await act(async () => {
    await api.current!.replay()
  })
  await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
}

describe('editing a conflicted entry end to end', () => {
  it('saves the edit and the entry becomes pending again under a new key', async () => {
    const person = userEvent.setup()
    const api = await conflictedVault()
    await queueUpdate(api)
    const before = api.current!.entries[0]

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    // Yen: shown whole, in the resource's own currency.
    const amount = screen.getByLabelText('Valor (JPY)')
    expect(amount).toHaveValue('2500')
    await person.clear(amount)
    await person.type(amount, '3100')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(api.current!.entries[0].status).toBe('PENDING'))
    const after = api.current!.entries[0]
    expect(after.payload).toMatchObject({ amount: 3100, description: 'Mercado', currency: 'JPY' })
    expect(after.clientMutationId).not.toBe(before.clientMutationId)
    expect(after.baseVersion).toBe(5)
    expect(after.conflict).toBeNull()
    expect(screen.getByText('Pendente')).toBeVisible()
  })

  it('leaves the entry exactly as it was when the dialog is cancelled', async () => {
    const person = userEvent.setup()
    const api = await conflictedVault()
    await queueUpdate(api)
    const before = api.current!.entries[0]

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))
    await person.type(screen.getByLabelText('Descrição'), ' editado')
    await person.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.current!.entries[0]).toEqual(before)
    expect(api.current!.entries[0].status).toBe('CONFLICT')
  })
})
