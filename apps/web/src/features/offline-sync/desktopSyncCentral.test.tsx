import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import type { OutboxEntry } from '../../offline/outbox/types'
import { VaultProvider } from '../../offline/VaultProvider'
import {
  createVault,
  emptyPayload,
  unlockVault,
  type VaultPayload,
} from '../../offline/vaultCrypto'
import { deleteVault, loadVault, saveVault } from '../../offline/vaultStorage'
import { AUTH_ME_KEY } from '../auth/api'
import OfflineSyncPage from './OfflineSyncPage'

/** The sync centre of the Windows app, over what an earlier version queued. */

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const stranger = { ...owner, id: 8, displayName: 'Outra', username: 'outra.sintetica' }
const browserAgent = navigator.userAgent
let signedIn = owner

beforeEach(async () => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  await deleteVault()
  resetCoordination()
  signedIn = owner
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input)
      const body = url.endsWith('/auth/me')
        ? signedIn
        : url.endsWith('/settings')
          ? { baseCurrency: 'USD' }
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  vi.unstubAllGlobals()
})

const goal = (
  id: string,
  name: string,
  targetAmount: number,
  extra: Partial<QueueRequest> = {},
): QueueRequest => ({
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: id,
  baseVersion: null,
  payload: { name, targetAmount },
  label: name,
  ...extra,
})

/** A server that knows one goal, at version 1, and checks versions. */
function fakeServer() {
  const record = { version: 1, payload: { name: 'Outro aparelho', targetAmount: 100 } as object }
  const send = vi.fn(async (envelopes: WireEnvelope[]) =>
    envelopes.map((envelope): WireResult => {
      const answer: WireResult = {
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        status: 'APPLIED',
        clientResourceId: envelope.target.clientResourceId ?? null,
        resourceId: envelope.target.serverId ?? 101,
        version: 0,
        result: null,
        conflict: null,
        error: null,
      }
      if (envelope.operation === 'CREATE') return answer
      if (envelope.baseVersion !== record.version) {
        return {
          ...answer,
          status: 'CONFLICT',
          conflict: {
            conflictType: 'VERSION_MISMATCH',
            localBaseVersion: envelope.baseVersion ?? null,
            serverVersion: record.version,
            serverSnapshot: { ...record.payload },
            resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
            detail: 'O servidor tem uma versão mais recente.',
          },
        }
      }
      record.version += 1
      record.payload = envelope.payload
      return { ...answer, version: record.version }
    }),
  )
  return { send, record }
}

async function store(build: (empty: VaultPayload) => VaultPayload) {
  const payload = build(emptyPayload(owner, '2026-07-01T00:00:00.000Z', []))
  await saveVault((await createVault(payload, password)).encrypted)
}

/** Version 1.1.0 never wrote `notOnServer`. */
function asVersion110(entry: OutboxEntry): OutboxEntry {
  const { notOnServer: _field, ...rest } = entry
  void _field
  return rest as OutboxEntry
}

/** One creation waiting and one the server refused, as 1.1.0 stored them. */
async function storeOldQueue() {
  await store((empty) => {
    let payload = queueMutation(
      empty,
      goal('g1', 'Viagem', 1500, { baseCurrency: 'BRL' }),
    ).payload
    payload = queueMutation(payload, goal('g2', 'Recusada', 250)).payload
    return {
      ...payload,
      outbox: payload.outbox.map((entry) =>
        asVersion110(
          entry.label === 'Recusada'
            ? {
                ...entry,
                status: 'FAILED_PERMANENT',
                attemptCount: 1,
                lastError: { code: 'SYNC_REJECTED', detail: 'O servidor recusou esta alteração.' },
              }
            : entry,
        ),
      ),
    }
  })
}

async function queued() {
  return (await unlockVault((await loadVault())!, password)).payload.outbox
}

function renderCentral(send: ReturnType<typeof fakeServer>['send']) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(AUTH_ME_KEY, signedIn)
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send}>
          <OfflineSyncPage />
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return client
}

async function unlock(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Senha offline'), password)
  await user.click(screen.getByRole('button', { name: 'Desbloquear cópia offline' }))
}

const row = (title: string) =>
  within(screen.getByText(title, { selector: '.sync-entry-title' }).closest('li')!)

const typed = (title: string) =>
  within(row(title).getByRole('group', { name: 'O que foi digitado' }))

const spaced = (text: string | null) => text?.replace(/\s/g, ' ')

describe('the sync centre of the Windows app', () => {
  it('shows, sends and removes what version 1.1.0 left', async () => {
    await storeOldQueue()
    const server = fakeServer()
    const user = userEvent.setup()
    renderCentral(server.send)

    expect(await screen.findByText('Cópia offline bloqueada')).toBeInTheDocument()
    await unlock(user)

    await screen.findByText('Viagem', { selector: '.sync-entry-title' })
    // The stamp of when it was typed, not the base of today (USD).
    expect(typed('Viagem').getByText('Viagem')).toBeInTheDocument()
    expect(spaced(typed('Viagem').getByText(/1\.500/).textContent)).toBe('R$ 1.500,00')
    // Nothing names its currency: a plain number.
    expect(typed('Recusada').getByText('250')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
    await waitFor(() =>
      expect(
        screen.queryByText('Viagem', { selector: '.sync-entry-title' }),
      ).not.toBeInTheDocument(),
    )
    expect(server.send).toHaveBeenCalledTimes(1)

    expect(
      screen.queryByRole('button', { name: /Editar e tentar de novo/ }),
    ).not.toBeInTheDocument()
    expect(typed('Recusada').getByText('Recusada')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Descartar: Recusada' }))
    await user.click(screen.getByRole('button', { name: 'Descartar definitivamente' }))

    expect(await screen.findByText('Nenhuma alteração pendente')).toBeInTheDocument()
    expect(await queued()).toEqual([])
  })

  it('neither opens nor sends for another account, and sends when the owner returns', async () => {
    await storeOldQueue()
    const server = fakeServer()
    const user = userEvent.setup()
    signedIn = stranger
    const client = renderCentral(server.send)
    const before = await queued()

    await unlock(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('pertence a outra conta')
    expect(server.send).not.toHaveBeenCalled()
    expect(await queued()).toStrictEqual(before)

    signedIn = owner
    client.setQueryData(AUTH_ME_KEY, owner)
    await unlock(user)
    await screen.findByText('Viagem', { selector: '.sync-entry-title' })
    expect(typed('Viagem').getByText('Viagem')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))

    await waitFor(() => expect(server.send).toHaveBeenCalledTimes(1))
    expect(server.send.mock.calls[0][0].map((envelope) => envelope.payload.name)).toEqual([
      'Viagem',
    ])
  })

  it('does not apply an older change over a later one still queued', async () => {
    const edit = (name: string, baseVersion: number): QueueRequest =>
      goal('5', name, 100, { operation: 'UPDATE', serverId: 5, baseVersion, label: name })
    await store((empty) => {
      const older = queueMutation(empty, edit('Antes', 0)).payload
      const refused: VaultPayload = {
        ...older,
        outbox: older.outbox.map((entry) => ({
          ...entry,
          status: 'CONFLICT',
          conflict: {
            conflictType: 'VERSION_MISMATCH',
            localBaseVersion: 0,
            serverVersion: 1,
            serverSnapshot: { name: 'Outro aparelho', targetAmount: 100 },
            resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
            detail: 'O servidor tem uma versão mais recente.',
          },
        })),
      }
      return queueMutation(refused, edit('Depois', 1)).payload
    })
    const server = fakeServer()
    const user = userEvent.setup()
    renderCentral(server.send)
    await unlock(user)

    await user.click(await screen.findByRole('button', { name: 'Resolver conflito: Antes' }))
    expect(screen.getByRole('button', { name: 'Manter o do servidor' })).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Aplicar minha alteração' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Editar e tentar de novo' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
    await user.click(await screen.findByRole('button', { name: 'Aplicar minha alteração' }))
    const confirm = screen.getByRole('dialog', { name: 'Aplicar sua alteração' })
    await user.click(within(confirm).getByRole('button', { name: 'Aplicar minha alteração' }))
    await screen.findByText('Pendente', { selector: '.badge' })

    // Sent against the version the older one saw, the server refuses it and
    // answers with what it holds now.
    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
    await user.click(await screen.findByRole('button', { name: 'Resolver conflito: Antes' }))
    const comparison = within(screen.getByRole('table'))
    const name = comparison.getByRole('rowheader', { name: 'Nome' }).closest('tr')!
    expect(within(name).getAllByRole('cell')[0]).toHaveTextContent('Depois')
    expect(server.record.payload).toMatchObject({ name: 'Depois' })
  })
})
