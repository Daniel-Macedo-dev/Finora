import 'fake-indexeddb/auto'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider, createQueryClient, useConnection } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { setOfflineUnlocked } from '../../offline/session'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import { AUTH_ME_KEY } from '../auth/api'
import RequireAuth from '../auth/RequireAuth'
import TransactionDialog from './TransactionDialog'

/**
 * Windows app, copy unlocked without a connection: once the API answers again
 * with the form open, the connection code takes the copy back online by itself,
 * and the first press saves.
 */

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const browserAgent = navigator.userAgent

let answering = true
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
      const body = url.endsWith('/auth/me')
        ? owner
        : url.includes('/settings')
          ? { baseCurrency: 'BRL' }
          : url.includes('/categories')
            ? [CATEGORY]
            : init?.method === 'POST'
              ? { id: 1 }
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
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
})

async function offlineDialog() {
  const app = {
    vault: null as unknown as ReturnType<typeof useVault>,
    connection: '',
    closed: vi.fn(),
    open: () => {},
  }
  function Gate() {
    app.vault = useVault()
    app.connection = useConnection().state
    const [open, setOpen] = useState(false)
    app.open = () => setOpen(true)
    return (
      <TransactionDialog
        open={open}
        onClose={() => {
          app.closed()
          setOpen(false)
        }}
      />
    )
  }
  const client = createQueryClient({ queries: { retry: false } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <MemoryRouter>
            <RequireAuth>
              <Gate />
            </RequireAuth>
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  client.setQueryData(AUTH_ME_KEY, owner)
  await waitFor(() => expect(app.vault.state).toBe('ABSENT'))
  await act(async () => {
    await app.vault.enable(owner, password)
  })

  // As a start with no answer: the session check fails, then the copy is unlocked.
  answering = false
  act(() => app.vault.lock())
  await act(async () => {
    await client.refetchQueries({ queryKey: AUTH_ME_KEY })
  })
  await act(async () => {
    await app.vault.unlock(password, false)
  })
  expect(app.vault.state).toBe('UNLOCKED_OFFLINE')
  act(() => app.open())
  return app
}

// The connection asks again every three seconds: real time passes in this test.
describe('a API volta com o formulário aberto sobre a cópia offline', { timeout: 30_000 }, () => {
  it.each(['nada foi tentado', 'um envio já foi recusado'])(
    'o primeiro toque em adicionar salva quando %s',
    async (before) => {
      const app = await offlineDialog()
      const user = userEvent.setup()
      const dialog = within(screen.getByRole('dialog', { name: 'Nova transação' }))
      const press = () => user.click(dialog.getByRole('button', { name: 'Adicionar transação' }))
      await user.type(dialog.getByLabelText('Valor (BRL)'), '12,50')
      await user.type(dialog.getByLabelText('Descrição'), 'Café')
      await dialog.findByRole('option', { name: 'Alimentação' })
      await user.selectOptions(dialog.getByLabelText('Categoria'), 'Alimentação')
      await waitFor(() => expect(app.connection).not.toBe('ONLINE'))
      if (before === 'um envio já foi recusado') {
        await press()
        expect(await dialog.findByRole('alert')).toHaveTextContent('nada foi salvo')
      }

      answering = true
      await waitFor(() => expect(app.vault.state).toBe('UNLOCKED_ONLINE'), { timeout: 10_000 })
      await press()

      await waitFor(() => expect(app.closed).toHaveBeenCalledTimes(1))
      expect(writes).toEqual(['POST /api/transactions'])
    },
  )
})
