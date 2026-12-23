import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type WireEnvelope } from '../../offline/outbox/replay'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import { useCreateGoal } from './api'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/** Editing goals without a connection, over the real queue. */

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    payload: null as unknown,
    queue: null as unknown,
    listeners,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
})

vi.mock('../../offline/VaultProvider', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  return {
    ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
    useOptionalVault: () => {
      const payload = useSyncExternalStore(store.subscribe, () => store.payload) as VaultPayload
      return {
        state: 'UNLOCKED_OFFLINE',
        entries: payload.outbox,
        mappings: payload.resourceMappings,
        counts: { total: payload.outbox.length },
        queue: store.queue,
      }
    },
  }
})

const vaultPayload = () => store.payload as VaultPayload

function setPayload(next: VaultPayload) {
  store.payload = next
  store.listeners.forEach((listener) => listener())
}

const SERVER_GOAL: Goal = {
  id: 1,
  name: 'Viagem',
  currency: 'BRL',
  targetAmount: 5000,
  currentAmount: 1250,
  remainingAmount: 3750,
  percentAchieved: 25,
  targetDate: '2027-06-15',
  status: 'IN_PROGRESS',
  suggestedMonthlyContribution: null,
  version: 0,
}

let client: QueryClient
let goals: Goal[] = []

beforeEach(() => {
  setPayload(
    emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    ),
  )
  store.queue = async (request: QueueRequest) => {
    const result = queueMutation(vaultPayload(), request)
    setPayload(result.payload)
    return result.entry
  }
  goals = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/settings') ? { baseCurrency: 'BRL' } : goals
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

function renderPage() {
  client.setQueryData(['goals'], goals)
  render(<GoalsPage />, { wrapper })
}

async function openEdit(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Editar ${name}` }))
  return screen.findByRole('dialog', { name: 'Editar meta' })
}

async function retype(dialog: HTMLElement, label: RegExp, value: string) {
  const field = within(dialog).getByLabelText(label)
  await userEvent.clear(field)
  if (value) await userEvent.type(field, value)
}

async function save(dialog: HTMLElement) {
  await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))
}

const rowOf = async (name: string) =>
  (await screen.findByRole('heading', { name })).closest('li')!

describe('editing a goal without a connection', () => {
  it('keeps a cleared target date cleared when the name is edited next', async () => {
    goals = [SERVER_GOAL]
    renderPage()

    const clearing = await openEdit('Viagem')
    await retype(clearing, /Data alvo/, '')
    await save(clearing)
    expect(await rowOf('Viagem')).not.toHaveTextContent('Data alvo')

    const renaming = await openEdit('Viagem')
    expect(within(renaming).getByLabelText(/Data alvo/)).toHaveValue('')
    await retype(renaming, /Nome da meta/, 'Viagem longa')
    await save(renaming)

    expect(await rowOf('Viagem longa')).not.toHaveTextContent('Data alvo')
    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0].payload).toMatchObject({ name: 'Viagem longa' })
    expect(vaultPayload().outbox[0].payload).not.toHaveProperty('targetDate')
  })

  it('does not lay a refused change over a later accepted one', async () => {
    goals = [SERVER_GOAL]
    renderPage()
    const send = (status: 'APPLIED' | 'REJECTED') => async (envelopes: WireEnvelope[]) =>
      envelopes.map((envelope) => ({
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        status,
        clientResourceId: null,
        resourceId: SERVER_GOAL.id,
        version: SERVER_GOAL.version,
        result: null,
        conflict: null,
        error: null,
      }))
    const sync = async (status: 'APPLIED' | 'REJECTED') => {
      const outcome = await replayOnce(vaultPayload(), send(status))
      act(() => setPayload(outcome.payload))
    }

    const refused = await openEdit('Viagem')
    await retype(refused, /Nome da meta/, 'Nome recusado')
    await save(refused)
    await sync('REJECTED')
    expect(await rowOf('Nome recusado')).toHaveTextContent('Falha')

    // Back to what the server has: it is accepted and no version moves.
    const corrected = await openEdit('Nome recusado')
    await retype(corrected, /Nome da meta/, 'Viagem')
    await save(corrected)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await sync('APPLIED')

    expect(await rowOf('Viagem')).not.toHaveTextContent('Falha')
    expect(screen.queryByRole('heading', { name: 'Nome recusado' })).not.toBeInTheDocument()
    expect(vaultPayload().outbox).toMatchObject([{ status: 'FAILED_PERMANENT' }])
  })

  it('keeps the chosen currency of a goal created offline when it is edited', async () => {
    const created = renderHook(() => useCreateGoal(), { wrapper })
    await act(() =>
      created.result.current.mutateAsync({
        name: 'Carro',
        currency: 'USD',
        targetAmount: 10000,
        currentAmount: 0,
      }),
    )
    created.unmount()
    renderPage()

    const renaming = await openEdit('Carro')
    await retype(renaming, /Nome da meta/, 'Carro novo')
    await save(renaming)

    expect(await rowOf('Carro novo')).toHaveTextContent('US$')
    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0]).toMatchObject({
      operation: 'CREATE',
      payload: { name: 'Carro novo', currency: 'USD' },
    })
  })
})
