import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { VaultProvider, useVault } from '../../offline/VaultProvider'
import { deleteVault, loadVault } from '../../offline/vaultStorage'
import { AUTH_ME_KEY } from '../auth/api'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * ABSENT with a message. Only a failed read of the storage leaves it unknown
 * whether there is a copy; other messages are left over after it is known there
 * is none. Real provider, so the messages are the ones it really sets.
 */

vi.mock('../../offline/vaultStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../offline/vaultStorage')>()
  return { ...actual, loadVault: vi.fn(actual.loadVault) }
})

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Ana',
  username: 'ana.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

function open() {
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <Probe />
          <MemoryRouter>
            <OfflineSyncPage />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return { api, client }
}

function expectNeverTurnedOn() {
  expect(screen.getByRole('heading', { name: 'O acesso offline não está ativado' })).toBeInTheDocument()
  expect(document.body).not.toHaveTextContent(/não respondeu|Não foi possível saber|bloqueada/)
}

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

describe('the sync screen when ABSENT comes with a message', () => {
  it('claims nothing about a copy when the storage could not be read', async () => {
    vi.mocked(loadVault).mockRejectedValueOnce(new Error('refused'))
    open()

    expect(
      await screen.findByRole('heading', { name: 'O armazenamento offline não respondeu' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'O armazenamento offline não está disponível neste computador. Não foi possível saber se há uma cópia offline ou alterações guardadas neste computador.',
      ),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/não está ativado|Não há cópia|bloqueada|servidor/)
    expect(screen.getByRole('link', { name: 'Abrir Acesso offline' })).toHaveAttribute(
      'href',
      '/settings#settings-offline',
    )
  })

  it('says there is no copy once an unreadable one was deleted', async () => {
    const { api, client } = open()
    await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
    client.setQueryData(AUTH_ME_KEY, owner)
    await act(() => api.current!.enable(owner, password))
    await act(async () => {
      await api.current!.unlock('senha-errada', true).catch(() => {})
    })
    expect(api.current!.state).toBe('CORRUPTED')

    await act(() => api.current!.remove())

    expect(api.current!.state).toBe('ABSENT')
    expect(api.current!.error).not.toBeNull()
    expectNeverTurnedOn()
  })

  it('says there is no copy after an activation refused for another account', async () => {
    const { api, client } = open()
    await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
    client.setQueryData(AUTH_ME_KEY, { ...owner, id: 8, username: 'bia.sintetica' })

    await act(async () => {
      await api.current!.enable(owner, password).catch(() => {})
    })

    expect(api.current!.state).toBe('ABSENT')
    expect(api.current!.error).not.toBeNull()
    expectNeverTurnedOn()
  })
})
