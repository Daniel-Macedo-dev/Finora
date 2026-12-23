import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { VaultProvider, useVault } from '../../offline/VaultProvider'
import { deleteVault } from '../../offline/vaultStorage'
import { AUTH_ME_KEY } from '../auth/api'
import RequireAuth from '../auth/RequireAuth'
import OfflineSyncPage from './OfflineSyncPage'
import { useReplayTriggers } from './useReplayTriggers'

/**
 * The whole path on a shared computer: account A leaves unsent changes in the
 * offline copy, account B signs in and types in the sync screen. Real provider,
 * real page, real automatic triggers; only the transport is a double.
 */

const password = 'senha-local-segura'
const message =
  'A sessão aberta no Finora pertence a outra conta. A cópia offline permaneceu bloqueada e não foi mesclada.'
const accountA = {
  id: 7,
  displayName: 'Ana',
  username: 'ana', hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB = {
  id: 8,
  displayName: 'Bia',
  username: 'bia', hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

function Triggers() {
  useReplayTriggers()
  return null
}

async function lockedCopyOfA({ automatic, gated = false }: { automatic: boolean; gated?: boolean }) {
  const send = vi.fn(async (envelopes: WireEnvelope[]): Promise<WireResult[]> =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: null,
      resourceId: 42,
      version: 0,
      result: { id: 42 },
      conflict: null,
      error: null,
    })),
  )
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const tree = (page: boolean) => (
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send}>
          <Probe />
          {page && automatic && <Triggers />}
          {page && !gated && <OfflineSyncPage />}
          {page && gated && (
            <MemoryRouter>
              <RequireAuth>
                <OfflineSyncPage />
              </RequireAuth>
            </MemoryRouter>
          )}
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>
  )
  const view = render(tree(false))
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  await act(async () => {
    await api.current!.enable(accountA, password)
  })
  await act(async () => {
    await api.current!.queue({
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: 'goal-1',
      baseVersion: null,
      payload: { name: 'Reserva da Ana' },
      label: 'Reserva da Ana',
    })
  })
  act(() => api.current!.lock())
  view.rerender(tree(true))
  return { api, client, send }
}

async function submitPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Senha offline'), password)
  await user.click(screen.getByRole('button', { name: 'Desbloquear cópia offline' }))
  // Either outcome ends the wait, so a wrong one is reported by what follows.
  await waitFor(
    () =>
      expect(
        screen.queryByRole('button', { name: 'Sincronizar agora' }) ?? screen.queryByRole('alert'),
      ).not.toBeNull(),
    { timeout: 10_000 },
  )
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) =>
      new Response(JSON.stringify(String(input).endsWith('/auth/me') ? accountA : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sync screen with another account signed in', () => {
  it.each([
    ['manual', false],
    ['automatic', true],
  ])('never sends the other account queue through %s sync', async (_name, automatic) => {
    const user = userEvent.setup()
    const { client, send } = await lockedCopyOfA({ automatic })
    client.setQueryData(AUTH_ME_KEY, accountB)

    await submitPassword(user)
    const manual = screen.queryByRole('button', { name: 'Sincronizar agora' })
    if (manual && !automatic) await user.click(manual)

    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText('Reserva da Ana')).not.toBeInTheDocument()
    // Refused like a wrong password: the field does not keep it.
    expect(screen.getByLabelText('Senha offline')).toHaveValue('')
  })

  it('locks an open copy on sync after the session changes, with no stale feedback later', async () => {
    const user = userEvent.setup()
    const { client, send } = await lockedCopyOfA({ automatic: false })
    client.setQueryData(AUTH_ME_KEY, accountA)
    await submitPassword(user)

    // Another tab signs in: the server knows, this tab's cache does not yet.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        new Response(JSON.stringify(String(input).includes('/auth/me') ? accountB : []), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(send).not.toHaveBeenCalled()

    client.setQueryData(AUTH_ME_KEY, accountA)
    await user.clear(screen.getByLabelText('Senha offline'))
    await user.type(screen.getByLabelText('Senha offline'), password)
    await user.click(screen.getByRole('button', { name: 'Desbloquear cópia offline' }))

    expect(
      await screen.findByRole('button', { name: 'Sincronizar agora' }, { timeout: 10_000 }),
    ).toBeEnabled()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('keeps refusing after a refused sync, once the app has read the session again', async () => {
    const user = userEvent.setup()
    let session = accountA
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        new Response(JSON.stringify(String(input).includes('/auth/me') ? session : []), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    // Behind the real gate, which is what reads /auth/me in the app.
    const { client, send } = await lockedCopyOfA({ automatic: false, gated: true })
    await screen.findByLabelText('Senha offline')
    await submitPassword(user)

    // Another tab signs in: this tab finds out when it is asked to sync.
    session = accountB
    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
    await waitFor(() => expect(client.getQueryData(AUTH_ME_KEY)).toEqual(accountB))

    await user.type(await screen.findByLabelText('Senha offline'), password)
    await user.click(screen.getByRole('button', { name: 'Desbloquear cópia offline' }))

    await waitFor(() => expect(screen.getByLabelText('Senha offline')).toHaveValue(''), {
      timeout: 10_000,
    })
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText('Reserva da Ana')).not.toBeInTheDocument()
    expect(send).not.toHaveBeenCalled()
  })
})
