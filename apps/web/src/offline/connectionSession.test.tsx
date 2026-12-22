import 'fake-indexeddb/auto'
import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import RequireAuth from '../features/auth/RequireAuth'
import { api } from '../lib/api'
import { ConnectionProvider, createQueryClient, useConnection } from './connection'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault } from './vaultStorage'

const owner = { id: 7, displayName: 'Dona', username: 'owner', hasRecoveryCode: true, createdAt: '2026-07-01T00:00:00Z' }
const password = 'senha-local-segura'

const server = { up: true, sessionStatus: 200, sessionChecks: 0 }

const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
  const isSession = String(input).endsWith('/auth/me')
  if (isSession) server.sessionChecks += 1
  if (!server.up) throw new TypeError('Failed to fetch')
  return new Response(JSON.stringify(isSession ? owner : []), {
    status: isSession ? server.sessionStatus : 200,
    headers: { 'Content-Type': 'application/json' },
  })
})

/** The vault and the connection, outside the gate so that they stay reachable. */
function Controls() {
  const vault = useVault()
  const connection = useConnection()
  return (
    <>
      <output aria-label="Cofre">{vault.state}</output>
      <button type="button" onClick={() => void vault.enable(owner, password)}>Criar cópia</button>
      <button type="button" onClick={() => void vault.unlock(password, false)}>Abrir cópia sem conexão</button>
      <button type="button" onClick={connection.retry}>Verificar de novo</button>
    </>
  )
}

function mount({ gated = true } = {}) {
  const client = createQueryClient({ queries: { retry: false } })
  const view = render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <MemoryRouter>
            <Controls />
            {gated && (
              <RequireAuth>
                <p>Aplicativo aberto</p>
              </RequireAuth>
            )}
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return { client, unmount: view.unmount }
}

type Client = ReturnType<typeof mount>['client']

const vaultState = () => screen.getByRole('status', { name: 'Cofre' }).textContent
const sessionStatus = (client: Client) => client.getQueryState(AUTH_ME_KEY)?.status
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 30))
})

/** Leaves a locked offline copy on the device, as after a reload. */
async function createCopy(user: UserEvent) {
  const first = mount()
  await waitFor(() => expect(vaultState()).toBe('ABSENT'))
  await user.click(screen.getByRole('button', { name: 'Criar cópia' }))
  await waitFor(() => expect(vaultState()).toBe('UNLOCKED_ONLINE'), { timeout: 5_000 })
  first.unmount()
}

/** Opens the app online, with a good session and a locked copy. */
async function openWithLockedCopy(user: UserEvent) {
  await createCopy(user)
  const { client } = mount()
  await screen.findByText('Aplicativo aberto')
  await waitFor(() => expect(vaultState()).toBe('LOCKED'))
  return client
}

async function checkSession(client: Client) {
  await act(async () => {
    await client.refetchQueries({ queryKey: AUTH_ME_KEY })
  })
}

async function dropNetwork() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await act(async () => {
    window.dispatchEvent(new Event('offline'))
  })
  await settle()
}

/** Runs what makes the app check the session again, and waits for that check. */
async function recheck(client: Client, trigger: () => Promise<unknown>) {
  const before = server.sessionChecks
  await trigger()
  await waitFor(() => expect(server.sessionChecks).toBeGreaterThan(before))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  await settle()
}

async function unlockOnScreen(user: UserEvent) {
  await user.type(screen.getByLabelText('Senha offline'), password)
  await user.click(screen.getByRole('button', { name: 'Desbloquear' }))
  await waitFor(() => expect(['LOCKED', 'UNLOCKING']).not.toContain(vaultState()), { timeout: 5_000 })
  await settle()
}

const triggers: Array<[string, (user: UserEvent) => Promise<unknown>]> = [
  ['retry', (user) => user.click(screen.getByRole('button', { name: 'Verificar de novo' }))],
  [
    'window focus',
    () => act(async () => {
      window.dispatchEvent(new Event('visibilitychange'))
    }),
  ],
]

beforeEach(async () => {
  await deleteVault()
  setOfflineUnlocked(false)
  server.up = true
  server.sessionStatus = 200
  vi.stubGlobal('fetch', fetchStub)
  document.cookie = 'XSRF-TOKEN=token'
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('a failed session check is not shown as a good one', { timeout: 20_000 }, () => {
  /** The API stops answering while the browser is online: the unlock screen. */
  async function reachUnlockScreen(user: UserEvent) {
    const client = await openWithLockedCopy(user)
    server.up = false
    await checkSession(client)
    await screen.findByLabelText('Senha offline')
    return client
  }

  it.each(triggers)('keeps a copy unlocked offline when the network then drops (%s)', async (_name, trigger) => {
    const user = userEvent.setup()
    const client = await reachUnlockScreen(user)
    await unlockOnScreen(user)
    expect(vaultState()).toBe('UNLOCKED_OFFLINE')

    await dropNetwork()
    await recheck(client, () => trigger(user))

    expect(vaultState()).toBe('UNLOCKED_OFFLINE')
    expect(sessionStatus(client)).toBe('error')
  })

  it.each(triggers)('stays on the unlock screen when the network then drops (%s)', async (_name, trigger) => {
    const user = userEvent.setup()
    const client = await reachUnlockScreen(user)

    await dropNetwork()
    await recheck(client, () => trigger(user))

    expect(screen.queryByText('Aplicativo aberto')).not.toBeInTheDocument()
    expect(sessionStatus(client)).toBe('error')
    await unlockOnScreen(user)
    expect(vaultState()).toBe('UNLOCKED_OFFLINE')
  })

  it('does not keep a session that was good at the drop once a copy is unlocked offline', async () => {
    const user = userEvent.setup()
    await createCopy(user)
    // No gate here: it would reconcile the copy as soon as it is unlocked.
    const { client } = mount({ gated: false })
    await act(async () => {
      await client.fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => api.get('/auth/me') })
    })
    await dropNetwork()
    server.up = false
    await user.click(screen.getByRole('button', { name: 'Abrir cópia sem conexão' }))
    await waitFor(() => expect(vaultState()).toBe('UNLOCKED_OFFLINE'), { timeout: 5_000 })

    await checkSession(client)

    expect(sessionStatus(client)).toBe('error')
  })

  it('does not turn a check the server failed into a good one when the network drops', async () => {
    const user = userEvent.setup()
    const client = await openWithLockedCopy(user)
    server.sessionStatus = 500
    await checkSession(client)

    await dropNetwork()
    server.up = false
    await checkSession(client)

    expect(sessionStatus(client)).toBe('error')
  })

  it('keeps the session again after a later check succeeds', async () => {
    const user = userEvent.setup()
    const client = await reachUnlockScreen(user)
    server.up = true
    await checkSession(client)
    await screen.findByText('Aplicativo aberto')

    await dropNetwork()
    server.up = false
    await checkSession(client)

    expect(screen.getByText('Aplicativo aberto')).toBeInTheDocument()
    expect(sessionStatus(client)).toBe('success')
  })
})
