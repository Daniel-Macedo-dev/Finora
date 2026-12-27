import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { localId, projectList } from '../../offline/outbox/projection'
import type { QueueRequest } from '../../offline/outbox/queue'
import { RETRY_POLICY, type WireEnvelope, type WireResult } from '../../offline/outbox/replay'
import { VaultProvider, useVault } from '../../offline/VaultProvider'
import { unlockVault } from '../../offline/vaultCrypto'
import { deleteVault, loadVault } from '../../offline/vaultStorage'
import { AUTH_ME_KEY } from '../auth/api'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * An entry the server never answers. Real provider, real page; only the
 * transport is a double, which answers 500 until the retries run out.
 */

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Ana',
  username: 'ana.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const exhaustedText =
  'Descartar "Mercado"? O Finora não respondeu depois de várias tentativas, e esta alteração '
  + 'pode já estar salva nele. Ela sai deste computador, junto com o que está esperando por ela. '
  + 'Depois de sincronizar, confira a lista.'

function fakeServer({ savesBeforeFailing = false } = {}) {
  const records = new Map<number, string>()
  const applied = new Map<string, WireResult>()
  let failures: number = RETRY_POLICY.maxAttempts
  let nextId = 100

  function apply(envelope: WireEnvelope): WireResult {
    const receipt = applied.get(envelope.clientMutationId)
    if (receipt) return { ...receipt, status: 'ALREADY_APPLIED' }
    let id = envelope.target.serverId
    if (envelope.operation === 'CREATE') {
      nextId += 1
      id = nextId
      records.set(id, String(envelope.payload.name))
    }
    if (envelope.operation === 'DELETE') records.delete(id!)
    const result: WireResult = {
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: id ?? null,
      version: 0,
      result: { id },
      conflict: null,
      error: null,
    }
    applied.set(envelope.clientMutationId, result)
    return result
  }

  return {
    records,
    send: vi.fn(async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
      if (failures === 0) return envelopes.map(apply)
      failures -= 1
      if (savesBeforeFailing) envelopes.forEach(apply)
      throw new Error('O servidor respondeu com erro 500.')
    }),
  }
}

async function openCopy(server: ReturnType<typeof fakeServer>) {
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={server.send}>
          <Probe />
          <MemoryRouter>
            <OfflineSyncPage />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  client.setQueryData(AUTH_ME_KEY, owner)
  await act(async () => {
    await api.current!.enable(owner, password)
  })
  return api
}

type Api = Awaited<ReturnType<typeof openCopy>>

const create = (id: string, name: string): QueueRequest => ({
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: id,
  baseVersion: null,
  payload: { name },
  label: name,
})

async function queue(api: Api, request: QueueRequest) {
  await act(async () => {
    await api.current!.queue(request)
  })
}

async function sync(api: Api, times = 1) {
  for (let run = 0; run < times; run += 1) {
    await act(async () => {
      await api.current!.replay()
    })
  }
}

const history = async () =>
  (await unlockVault((await loadVault())!, password)).payload.syncHistory.map((record) => [
    record.label,
    record.outcome,
  ])

async function openDiscard(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole('button', { name: `Descartar: ${label}` }))
  return screen.getByRole('dialog', { name: 'Descartar alteração offline' })
}

const row = (label: string) =>
  screen.queryByText(label, { selector: '.sync-entry-title' })?.closest('li') ?? null

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) =>
      new Response(JSON.stringify(String(input).endsWith('/auth/me') ? owner : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('an entry the server never answers', () => {
  it('S6: can be removed once retries run out, and an unrelated entry stays and syncs', async () => {
    const user = userEvent.setup()
    const server = fakeServer()
    const api = await openCopy(server)
    await queue(api, create('g0', 'Mercado'))
    await queue(api, create('g1', 'Viagem'))
    await sync(api, RETRY_POLICY.maxAttempts)

    const dialog = await openDiscard(user, 'Mercado')
    expect(within(dialog).getByText(exhaustedText)).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: 'Remover deste computador' }))

    await waitFor(() => expect(row('Mercado')).toBeNull())
    expect(row('Viagem')).not.toBeNull()
    expect(await history()).toEqual([['Mercado', 'REMOVED_UNCONFIRMED']])

    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
    await waitFor(() => expect(row('Viagem')).toBeNull())
    expect([...server.records.values()]).toEqual(['Viagem'])
    const lastBatch = server.send.mock.lastCall![0]
    expect(lastBatch.map((envelope) => envelope.operation)).toEqual(['CREATE'])
  })

  it('S7: is not removed before retries run out, and the row explains it', async () => {
    const user = userEvent.setup()
    const api = await openCopy(fakeServer())
    await queue(api, create('g0', 'Mercado'))
    await sync(api, RETRY_POLICY.maxAttempts - 1)

    const dialog = await openDiscard(user, 'Mercado')
    expect(dialog).toHaveTextContent('depois o registro é excluído')
    await user.click(within(dialog).getByRole('button', { name: 'Excluir o registro' }))

    // Two rows are named "Mercado" now: the creation and the deletion behind it.
    expect(await screen.findByText(/pode estar no Finora/)).toBeVisible()
    expect(api.current!.entries.map((entry) => entry.operation)).toEqual(['CREATE', 'DELETE'])
    expect(await history()).toEqual([])
  })

  it('S8: leaves a saved record to show up once, as a normal one that can be deleted', async () => {
    const user = userEvent.setup()
    const server = fakeServer({ savesBeforeFailing: true })
    const api = await openCopy(server)
    await queue(api, create('g0', 'Mercado'))
    await sync(api, RETRY_POLICY.maxAttempts)

    const dialog = await openDiscard(user, 'Mercado')
    await user.click(within(dialog).getByRole('button', { name: 'Remover deste computador' }))
    await screen.findByText('Nenhuma alteração pendente')
    // Nothing on screen says it reached the server: nobody knows.
    expect(screen.getByText('Nada está esperando para ser enviado.')).toBeVisible()

    // The next read of the list carries what the server saved.
    const rows = [...server.records].map(([id, name]) => ({ id, name }))
    const listed = projectList(rows, api.current!.entries, 'GOAL', (item, entry) => ({
      id: item?.id ?? localId(entry.clientResourceId),
      name: String(entry.payload.name),
    }))
    expect(listed.map(({ item, pending }) => [item.name, pending])).toEqual([['Mercado', null]])

    const [{ id }] = rows
    await queue(api, {
      resourceType: 'GOAL',
      operation: 'DELETE',
      clientResourceId: String(id),
      serverId: id,
      baseVersion: 0,
      payload: {},
      label: 'Mercado',
    })
    await sync(api)

    expect(server.records.size).toBe(0)
    expect(api.current!.entries).toEqual([])
  })
})
