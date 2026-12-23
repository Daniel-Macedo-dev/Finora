import 'fake-indexeddb/auto'
import { onlineManager, QueryClientProvider, useMutation, useQuery, type QueryClient } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorMessage } from '../components/states'
import { AUTH_ME_KEY } from '../features/auth/api'
import RequireAuth from '../features/auth/RequireAuth'
import { api, NetworkError } from '../lib/api'
import { ConnectionProvider, createQueryClient, reportApiReachability, useConnection } from './connection'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault } from './vaultStorage'

const UNREACHABLE = new NetworkError().message
const NOT_SENT = 'O Finora não respondeu: nada foi salvo.'
const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const owner = { id: 7, displayName: 'Dona', username: 'owner', hasRecoveryCode: true, createdAt: '2026-07-01T00:00:00Z' }
const password = 'senha-local-segura'

/** The API as the browser sees it: it answers, or the fetch itself fails. */
const server = {
  up: true,
  status: 200,
  calls: [] as string[],
  posts: () => server.calls.filter((call) => call.startsWith('POST ')).length,
}

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  server.calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
  if (!server.up) throw new TypeError('Failed to fetch')
  const body = String(input).endsWith('/auth/me') ? owner : ['Mercado']
  return new Response(JSON.stringify(body), {
    status: server.status,
    headers: { 'Content-Type': 'application/json' },
  })
})

/** A page with one list and one form, driven by a real query and a real mutation. */
function Screen() {
  const connection = useConnection()
  const [description, setDescription] = useState('')
  const [open, setOpen] = useState(true)
  const list = useQuery({ queryKey: ['transactions'], queryFn: () => api.get<string[]>('/transactions') })
  const save = useMutation({ mutationFn: () => api.post('/transactions', { description }) })

  return (
    <>
      <output aria-label="Conexão">{connection.state}</output>
      <button type="button" onClick={connection.retry}>Tentar novamente</button>
      <button type="button" onClick={() => void list.refetch()}>Atualizar</button>
      {list.isPending ? <p>Carregando…</p> : list.isError ? <p>{errorMessage(list.error)}</p> : <p>{list.data.join()}</p>}
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <label>
            Descrição
            <input value={description} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <button type="submit">{save.isPending ? 'Salvando…' : 'Salvar'}</button>
          <button type="button" disabled={save.isPending} onClick={() => setOpen(false)}>Cancelar</button>
          {save.isError && <p role="alert">{errorMessage(save.error)}</p>}
          {save.isSuccess && <p>Transação salva</p>}
        </form>
      )}
    </>
  )
}

function renderScreen(client: QueryClient = createQueryClient({ queries: { retry: false } })) {
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <Screen />
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return client
}

const state = () => screen.getByRole('status', { name: 'Conexão' }).textContent

/** What a browser does when the computer loses its network. */
async function dropNetwork() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await act(async () => {
    window.dispatchEvent(new Event('offline'))
  })
}

async function save(user: ReturnType<typeof userEvent.setup>, description = 'Padaria') {
  await user.type(screen.getByLabelText('Descrição'), description)
  await user.click(screen.getByRole('button', { name: 'Salvar' }))
}

function VaultStatus() {
  const vault = useVault()
  return (
    <>
      <output aria-label="Cofre">{vault.state}</output>
      <button type="button" onClick={() => void vault.enable(owner, password)}>Criar cópia</button>
    </>
  )
}

/** Stands for the protected app, with the sync page's unlock form. */
function ProtectedApp() {
  const vault = useVault()
  const connection = useConnection()
  const [typed, setTyped] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void vault.unlock(typed, connection.state === 'ONLINE')
      }}
    >
      <p>Aplicativo aberto</p>
      <label>
        Senha offline
        <input value={typed} onChange={(event) => setTyped(event.target.value)} />
      </label>
      <button type="submit">Desbloquear</button>
      <button type="button" onClick={connection.retry}>Verificar de novo</button>
    </form>
  )
}

function renderProtected() {
  const client = createQueryClient({ queries: { retry: false } })
  const view = render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <MemoryRouter>
            <VaultStatus />
            <RequireAuth>
              <ProtectedApp />
            </RequireAuth>
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return { client, unmount: view.unmount }
}

const vaultState = () => screen.getByRole('status', { name: 'Cofre' }).textContent

/** Leaves a locked offline copy on the device, as after a reload. */
async function createCopy(user: ReturnType<typeof userEvent.setup>) {
  const first = renderProtected()
  await waitFor(() => expect(vaultState()).toBe('ABSENT'))
  await user.click(screen.getByRole('button', { name: 'Criar cópia' }))
  await waitFor(() => expect(vaultState()).toBe('UNLOCKED_ONLINE'), { timeout: 5_000 })
  first.unmount()
}

beforeEach(async () => {
  await deleteVault()
  setOfflineUnlocked(false)
  server.up = true
  server.status = 200
  server.calls = []
  fetchStub.mockClear()
  vi.stubGlobal('fetch', fetchStub)
  document.cookie = 'XSRF-TOKEN=token'
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('the computer loses its network but the API still answers', () => {
  it('stays online, and a query and a save complete', async () => {
    const user = userEvent.setup()
    renderScreen()
    await screen.findByText('Mercado')

    await dropNetwork()
    expect(state()).toBe('ONLINE')

    const before = server.calls.length
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(server.calls.length).toBeGreaterThan(before))
    await save(user)
    expect(await screen.findByText('Transação salva')).toBeInTheDocument()
    expect(state()).toBe('ONLINE')
  })

  it('counts any HTTP response as an answer', async () => {
    renderScreen()
    await screen.findByText('Mercado')
    server.status = 500

    await dropNetwork()

    expect(state()).toBe('ONLINE')
  })

  it('opens, reads and saves when the browser already says offline at start', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const user = userEvent.setup()
    renderScreen()
    expect(state()).toBe('ONLINE')

    expect(await screen.findByText('Mercado')).toBeInTheDocument()
    await save(user)

    expect(await screen.findByText('Transação salva')).toBeInTheDocument()
    expect(state()).toBe('ONLINE')
  })
})

describe('the API cannot be reached', () => {
  it('goes offline, fails a save at once, keeps what was typed and lets the form be cancelled', async () => {
    const user = userEvent.setup()
    renderScreen()
    await screen.findByText('Mercado')
    server.up = false

    await dropNetwork()
    await waitFor(() => expect(state()).toBe('OFFLINE'))
    await save(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SENT)
    expect(server.posts()).toBe(0)
    expect(screen.queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Descrição')).toHaveValue('Padaria')
    expect(state()).toBe('OFFLINE')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByLabelText('Descrição')).not.toBeInTheDocument()
  })

  it('sends a failed write once, also after the connection returns', async () => {
    const user = userEvent.setup()
    renderScreen()
    await screen.findByText('Mercado')
    server.up = false
    await dropNetwork()

    await save(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SENT)

    server.up = true
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(state()).toBe('ONLINE'))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(server.posts()).toBe(0)
  })

  it('sends a write whose answer is lost once, also after the connection returns', async () => {
    const user = userEvent.setup()
    renderScreen()
    await screen.findByText('Mercado')
    server.up = false

    await save(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(LOST)
    expect(state()).toBe('RECONNECTING')

    server.up = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(state()).toBe('ONLINE'))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(server.posts()).toBe(1)
  })

  it('shows offline when the browser says offline at start', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    server.up = false
    renderScreen()

    await waitFor(() => expect(state()).toBe('OFFLINE'))
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument()
  })

  it('does not spin forever on a page with no cached data', async () => {
    renderScreen()
    await screen.findByText('Mercado')
    server.up = false
    await dropNetwork()

    const client = createQueryClient({ queries: { retry: false } })
    renderScreen(client)

    await waitFor(() => expect(screen.getByText(UNREACHABLE)).toBeInTheDocument())
    expect(screen.queryByText('Carregando…')).not.toBeInTheDocument()
  })

  it('keeps showing the cached data instead of an error when a refresh fails', async () => {
    const user = userEvent.setup()
    renderScreen()
    await screen.findByText('Mercado')
    server.up = false

    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(state()).toBe('RECONNECTING'))

    expect(screen.getByText('Mercado')).toBeInTheDocument()
    expect(screen.queryByText(UNREACHABLE)).not.toBeInTheDocument()
  })

  it('shows data loaded from the offline copy instead of an error', async () => {
    server.up = false
    const client = createQueryClient({ queries: { retry: false } })
    client.setQueryData(['transactions'], ['Da cópia offline'], { updatedAt: 1 })
    renderScreen(client)

    await waitFor(() => expect(state()).toBe('RECONNECTING'))

    expect(screen.getByText('Da cópia offline')).toBeInTheDocument()
    expect(screen.queryByText(UNREACHABLE)).not.toBeInTheDocument()
  })

  it('comes back through retry() when no online event will ever fire, and refetches', async () => {
    const user = userEvent.setup()
    server.up = false
    renderScreen()
    await waitFor(() => expect(state()).toBe('RECONNECTING'))
    expect(onlineManager.isOnline()).toBe(false)

    server.up = true
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    await waitFor(() => expect(state()).toBe('ONLINE'))
    expect(onlineManager.isOnline()).toBe(true)
    expect(await screen.findByText('Mercado')).toBeInTheDocument()
  })

  it('lets retry() reach an API that answers while the browser still says offline', async () => {
    const user = userEvent.setup()
    server.up = false
    renderScreen()
    await dropNetwork()
    await waitFor(() => expect(state()).toBe('OFFLINE'))

    server.up = true
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    await waitFor(() => expect(state()).toBe('ONLINE'))
  })

  it.each([
    ['online', true],
    ['offline since before the page opened', false],
  ])('does not promote a copy unlocked offline to online because of a cached session (browser %s)', async (_name, onLine) => {
    const user = userEvent.setup()
    await createCopy(user)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(onLine)
    const { client } = renderProtected()
    await screen.findByText('Aplicativo aberto')
    await waitFor(() => expect(vaultState()).toBe('LOCKED'))

    server.up = false
    await user.click(screen.getByRole('button', { name: 'Verificar de novo' }))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    await user.type(screen.getByLabelText('Senha offline'), password)
    await user.click(screen.getByRole('button', { name: 'Desbloquear' }))
    await waitFor(() => expect(['LOCKED', 'UNLOCKING']).not.toContain(vaultState()), { timeout: 5_000 })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(vaultState()).toBe('UNLOCKED_OFFLINE')
  })

  it('keeps the app open when the session check fails after the network dropped', async () => {
    const user = userEvent.setup()
    await createCopy(user)
    const { client } = renderProtected()
    await screen.findByText('Aplicativo aberto')
    server.up = false
    await dropNetwork()

    await act(async () => {
      await client.refetchQueries({ queryKey: AUTH_ME_KEY })
    })

    expect(screen.getByText('Aplicativo aberto')).toBeInTheDocument()
  })

  it('ignores a probe answer older than a later reachability report', async () => {
    renderScreen()
    await screen.findByText('Mercado')
    let fail: (reason: Error) => void = () => {}
    fetchStub.mockImplementationOnce(
      () => new Promise<Response>((_resolve, reject) => {
        fail = reject
      }),
    )
    await dropNetwork()

    await act(async () => {
      reportApiReachability(true)
      fail(new TypeError('Failed to fetch'))
    })

    expect(state()).toBe('ONLINE')
  })
})
