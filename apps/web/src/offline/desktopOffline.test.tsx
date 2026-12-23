import 'fake-indexeddb/auto'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import { useCreateGoal } from '../features/goals/api'
import GoalsPage from '../features/goals/GoalsPage'
import { useCreateTransaction } from '../features/transactions/api'
import AppShell from '../components/AppShell'
import { ConnectionProvider, createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { queueMutation, type QueueRequest } from './outbox/queue'
import { useOfflineOutbox } from './outbox/useOutbox'
import { setOfflineUnlocked } from './session'
import { VaultProvider, useVault } from './VaultProvider'
import { resealVault, unlockVault } from './vaultCrypto'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/** In the Windows app nothing a person types enters the offline queue. */

vi.mock('../features/notifications/NotificationBell', () => ({ default: () => null }))
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const browserAgent = navigator.userAgent
const refusal = 'O Finora não respondeu: nada foi salvo.'

/** False while the API does not answer. */
let answering = true
/** Every write that reached the API. */
let writes: string[] = []

beforeEach(async () => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  answering = true
  writes = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      if (!answering) throw new TypeError('sem resposta')
      const url = String(input)
      if (init?.method && init.method !== 'GET') writes.push(`${init.method} ${url}`)
      const body = url.endsWith('/auth/me') ? owner : init?.method === 'POST' ? { id: 1 } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
})

const api = {
  vault: null as unknown as ReturnType<typeof useVault>,
  outbox: null as unknown as ReturnType<typeof useOfflineOutbox>,
  goal: null as unknown as ReturnType<typeof useCreateGoal>,
  transaction: null as unknown as ReturnType<typeof useCreateTransaction>,
}

function Probe() {
  api.vault = useVault()
  api.outbox = useOfflineOutbox()
  api.goal = useCreateGoal()
  api.transaction = useCreateTransaction()
  return null
}

function renderApp() {
  const client = createQueryClient({ queries: { retry: false } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <Probe />
          <MemoryRouter initialEntries={['/goals']}>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="/goals" element={<GoalsPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  client.setQueryData(AUTH_ME_KEY, owner)
  return client
}

async function enableCopy() {
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(owner, password)
  })
}

async function unlockOffline() {
  act(() => api.vault.lock())
  await act(async () => {
    await api.vault.unlock(password, false)
  })
  expect(api.vault.state).toBe('UNLOCKED_OFFLINE')
}

async function queued() {
  const stored = await loadVault()
  return stored ? (await unlockVault(stored, password)).payload.outbox : []
}

const request: QueueRequest = {
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: 'g1',
  baseVersion: null,
  payload: { name: 'Viagem', targetAmount: 100 },
  label: 'Viagem',
}

/** A change an earlier version left waiting. */
async function leaveQueued() {
  const { payload, session } = await unlockVault((await loadVault())!, password)
  await saveVault(await resealVault(queueMutation(payload, request).payload, session))
}

async function fillGoal(user: ReturnType<typeof userEvent.setup>) {
  await user.click((await screen.findAllByRole('button', { name: 'Nova meta' }))[0])
  const dialog = within(screen.getByRole('dialog', { name: 'Nova meta' }))
  await user.type(dialog.getByLabelText('Nome da meta'), 'Reserva')
  await user.type(dialog.getByLabelText(/^Valor alvo/), '150')
  return dialog
}

describe('the offline queue in the Windows app', () => {
  it('takes nothing from any hook, and both backstops refuse', async () => {
    renderApp()
    await enableCopy()
    await leaveQueued()
    await unlockOffline()
    const before = await queued()

    expect(api.outbox.enabled).toBe(false)
    await act(async () => {
      await expect(
        api.goal.mutateAsync({ name: 'Reserva', targetAmount: 150, currentAmount: 0 }),
      ).rejects.toThrow(refusal)
      await expect(
        api.transaction.mutateAsync({
          type: 'EXPENSE',
          amount: 10,
          description: 'Mercado',
          date: '2026-07-01',
        } as never),
      ).rejects.toThrow(refusal)
      await expect(api.vault.queue({ ...request, clientResourceId: 'g2' })).rejects.toThrow(refusal)
      await expect(
        api.vault.reviseAndRetry(
          before[0].clientMutationId,
          { name: 'Outra' },
          { expectedCurrency: null },
        ),
      ).rejects.toThrow(refusal)
    })

    expect(await queued()).toStrictEqual(before)
    expect(writes).toEqual([])
  })

  it.each(['absent', 'unlocked'])(
    'fails a save at once and keeps the form when the API stops answering (copy %s)',
    async (copy) => {
      renderApp()
      if (copy === 'unlocked') await enableCopy()
      else await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
      const user = userEvent.setup()
      const dialog = await fillGoal(user)

      answering = false
      const asked = vi.mocked(fetch).mock.calls.length
      await user.click(dialog.getByRole('button', { name: 'Criar meta' }))

      expect(await dialog.findByText(refusal)).toBeInTheDocument()
      // `writes` only holds what was answered, so look at what was attempted.
      expect(
        vi.mocked(fetch).mock.calls.slice(asked).filter(([, init]) => init?.method && init.method !== 'GET'),
      ).toEqual([])
      expect(dialog.getByLabelText('Nome da meta')).toHaveValue('Reserva')
      expect(dialog.getByLabelText(/^Valor alvo/)).toHaveValue('150')
      expect(screen.getByRole('dialog', { name: 'Nova meta' })).toBeInTheDocument()
      expect(document.body).not.toHaveTextContent(/Meta (criada|salva)/)
      expect(
        screen.getByText('Sem resposta do Finora. Nada novo pode ser salvo agora.'),
      ).toBeInTheDocument()
      expect(await queued()).toEqual([])
    },
  )

  it('still refreshes an older copy with waiting changes, carrying the queue whole', async () => {
    renderApp()
    await enableCopy()
    await leaveQueued()
    // An older copy, the one that is rebuilt even with changes waiting in it.
    const { payload, session } = await unlockVault((await loadVault())!, password)
    await saveVault(await resealVault({ ...payload, ownViews: undefined }, session))
    act(() => api.vault.lock())
    await act(async () => {
      await api.vault.unlock(password, true)
    })
    const before = await queued()

    await act(async () => {
      await api.vault.refresh(owner, password)
    })

    // Rebuilt, with the same change in it. Its attempts are not compared: the
    // shell may try to send it once the copy is open online.
    const rebuilt = (await unlockVault((await loadVault())!, password)).payload
    expect(rebuilt.ownViews).toBe(true)
    expect(rebuilt.outbox).toHaveLength(1)
    expect(rebuilt.outbox[0]).toMatchObject({
      clientMutationId: before[0].clientMutationId,
      operation: 'CREATE',
      payload: before[0].payload,
    })
  })

  it('refuses a save on the copy unlocked offline, and saves once the API answers', async () => {
    renderApp()
    await enableCopy()
    await leaveQueued()
    await unlockOffline()
    const goal = { name: 'Reserva', targetAmount: 150, currentAmount: 0 }

    await act(async () => {
      await expect(api.goal.mutateAsync(goal)).rejects.toThrow(refusal)
    })
    for (const button of await screen.findAllByRole('button', { name: 'Nova meta' })) {
      expect(button).toBeDisabled()
    }
    expect(await queued()).toHaveLength(1)

    act(() => {
      api.vault.reconcileOnline(owner)
    })
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Nova meta' })[0]).toBeEnabled(),
    )
    await act(async () => {
      await api.goal.mutateAsync(goal)
    })

    expect(writes).toEqual(['POST /api/goals'])
    expect(await queued()).toHaveLength(1)
  })
})
