import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * A saved dollar transaction was moved offline to a yen account and refused for
 * some other reason. Its amount is in the record's currency: until the record
 * is read, none is shown, and never the new account's.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'owner',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

const ACCOUNTS = [
  { id: 1, name: 'Conta em dólar', currency: 'USD', archived: false },
  { id: 2, name: 'Conta em iene', currency: 'JPY', archived: false },
]
const SAVED = {
  id: 12,
  amount: 25.5,
  description: 'Ramen',
  currency: 'USD',
  account: { id: 1, name: 'Conta em dólar' },
  version: 0,
}

/** What `GET /transactions/12` does in each test. */
let record: () => Promise<Response>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^.*\/api/, '')
      if (path === '/auth/me') return json(user)
      if (path === '/transactions/12') return record()
      if (path.startsWith('/settings')) return json({ baseCurrency: 'JPY' })
      if (path.startsWith('/accounts')) return json(ACCOUNTS)
      return json([])
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function refused() {
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'REJECTED',
      clientResourceId: null,
      resourceId: null,
      version: null,
      result: null,
      conflict: null,
      error: { code: 'VALIDATION', detail: 'O servidor recusou o valor.' },
    }))
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible ? <OfflineSyncPage /> : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send}>
          <MemoryRouter>
            <Gate />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  await act(async () => {
    await api.vault.queue({
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '12',
      serverId: 12,
      baseVersion: 0,
      baseCurrency: 'JPY',
      payload: {
        type: 'EXPENSE',
        amount: 25.5,
        description: 'Ramen',
        date: '2026-07-01',
        categoryId: 1,
        accountId: 2,
      },
      label: 'Ramen',
    })
  })
  await act(async () => {
    await api.vault.replay()
  })
  expect(api.vault.entries[0]?.status).toBe('FAILED_PERMANENT')
  act(() => showPage())
  const person = userEvent.setup()
  await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo: Ramen' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Editar e tentar de novo' }))
  return { api, person, dialog }
}

type Dialog = Awaited<ReturnType<typeof refused>>['dialog']

/** No currency on the amount, and nothing can be sent. */
function expectWaiting(dialog: Dialog) {
  expect(dialog.queryByLabelText('Valor (JPY)')).not.toBeInTheDocument()
  expect(dialog.getByLabelText('Valor')).toBeDisabled()
  expect(dialog.getByLabelText('Valor')).toHaveValue('25,5')
  expect(dialog.getByRole('button', { name: 'Salvar e tentar de novo' })).toBeDisabled()
}

describe('the retry dialog of a saved transaction moved to another account', () => {
  it('waits while the record is being read', async () => {
    record = () => new Promise<Response>(() => {})
    const { dialog } = await refused()
    // The accounts have arrived by now: theirs must still not be used.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expectWaiting(dialog)
    expect(
      dialog.getByRole('button', { name: 'Salvar e tentar de novo' }),
    ).toHaveAccessibleDescription(
      'A moeda deste registro ainda não é conhecida. Salve quando o Finora responder.',
    )
  })

  it('says the record could not be read when it fails to load', async () => {
    record = async () => json({ detail: 'Falhou.' }, 500)
    const { dialog } = await refused()

    await waitFor(() =>
      expect(
        dialog.getByRole('button', { name: 'Salvar e tentar de novo' }),
      ).toHaveAccessibleDescription(/Não foi possível ler o lançamento/),
    )
    expectWaiting(dialog)
  })

  it('is in the record currency once the record is read', async () => {
    record = async () => json(SAVED)
    const { dialog } = await refused()

    expect(await dialog.findByLabelText('Valor (USD)')).toHaveValue('25,50')
    expect(dialog.queryByLabelText('Valor (JPY)')).not.toBeInTheDocument()
    expect(
      dialog.getByText(/A conta escolhida é em JPY e o lançamento é em USD/),
    ).toBeInTheDocument()
  })
})
