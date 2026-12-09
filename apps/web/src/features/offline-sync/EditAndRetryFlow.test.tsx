import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

type ConflictShape = NonNullable<WireResult['conflict']>

const VERSION_MISMATCH: ConflictShape = {
  conflictType: 'VERSION_MISMATCH',
  localBaseVersion: 0,
  serverVersion: 5,
  serverSnapshot: { amount: 80, currency: 'JPY' },
  resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
  detail: 'Alterado em outro dispositivo.',
}

/** What the server answers after the base moved: no snapshot to compare against. */
const BASE_CURRENCY_CHANGED: ConflictShape = {
  conflictType: 'BASE_CURRENCY_CHANGED',
  localBaseVersion: 0,
  serverVersion: 0,
  serverSnapshot: null,
  resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
  detail: 'A moeda base mudou desde que esta alteração foi feita.',
}

function conflictFor(
  clientMutationId: string,
  operation: 'UPDATE' | 'DELETE',
  conflict: ConflictShape,
): WireResult {
  return {
    clientMutationId,
    resourceType: 'TRANSACTION',
    operation,
    status: 'CONFLICT',
    clientResourceId: null,
    resourceId: null,
    version: null,
    result: null,
    conflict,
    error: null,
  }
}

/** What GET /settings answers; everything else is an empty list. */
let settingsBody: unknown = []

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  settingsBody = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/settings') ? settingsBody : []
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

async function conflictedVault(conflict: ConflictShape = VERSION_MISMATCH) {
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const send = vi.fn(async (envelopes: { clientMutationId: string; operation: 'UPDATE' | 'DELETE' }[]) =>
    envelopes.map((envelope) =>
      conflictFor(envelope.clientMutationId, envelope.operation, conflict),
    ),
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

async function queueUpdate(
  api: Awaited<ReturnType<typeof conflictedVault>>,
  extra: { payload?: Record<string, unknown>; baseCurrency?: 'BRL' } = {},
) {
  await act(async () => {
    await api.current!.queue({
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '11',
      serverId: 11,
      baseVersion: 0,
      payload: extra.payload ?? {
        type: 'EXPENSE',
        amount: 2500,
        description: 'Mercado',
        date: '2026-07-01',
        currency: 'JPY',
      },
      ...(extra.baseCurrency ? { baseCurrency: extra.baseCurrency } : {}),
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

describe('a conflict raised by a base currency change', () => {
  it('is edited in the new base, refuses centavos and stamps that base on save', async () => {
    // Queued while the base was reais; the server has since moved to yen. Real
    // writes carry no currency in the payload, and the refusal has no snapshot.
    settingsBody = { baseCurrency: 'JPY' }
    const person = userEvent.setup()
    const api = await conflictedVault(BASE_CURRENCY_CHANGED)
    await queueUpdate(api, {
      baseCurrency: 'BRL',
      payload: { type: 'EXPENSE', amount: 2500, description: 'Mercado', date: '2026-07-01' },
    })
    const before = api.current!.entries[0]
    expect(before.baseCurrency).toBe('BRL')
    expect(before.conflict?.conflictType).toBe('BASE_CURRENCY_CHANGED')
    expect(before.conflict?.serverSnapshot).toBeNull()

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    const amount = await screen.findByLabelText('Valor (JPY)')
    expect(screen.queryByLabelText('Valor (BRL)')).not.toBeInTheDocument()

    await person.clear(amount)
    await person.type(amount, '100,50')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
    expect(await screen.findByText('JPY não tem centavos: informe um valor inteiro.')).toBeVisible()
    expect(api.current!.entries[0]).toEqual(before)

    await person.clear(amount)
    await person.type(amount, '1.500')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(api.current!.entries[0].status).toBe('PENDING'))
    const after = api.current!.entries[0]
    expect(after.payload).toMatchObject({ amount: 1500, description: 'Mercado' })
    expect(after.baseCurrency).toBe('JPY')
    expect(after.clientMutationId).not.toBe(before.clientMutationId)
  })
})
