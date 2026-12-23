import 'fake-indexeddb/auto'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_ME_KEY,
  useGenerateRecoveryCode,
  useLogin,
  useRecover,
} from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { useCreateGoal } from '../features/goals/api'
import LegacyBatchConversion from '../features/legacy-conversions/LegacyBatchConversion'
import ReportsPage from '../features/reports/ReportsPage'
import DataExportSettings from '../features/settings/DataExportSettings'
import { ApiError } from '../lib/api'
import { todayIso } from '../lib/month'
import { createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { unlockVault } from './vaultCrypto'
import { deleteVault, loadVault } from './vaultStorage'

/** A 401 on a protected mutation ends the session that sent it, and no other. */

const password = 'senha-local-segura'
const accountA: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB: AuthUser = { ...accountA, id: 8, displayName: 'Bia', username: 'bia' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const server = {
  /** Who `/auth/me` and `/auth/login` answer. */
  account: accountA,
  /** Paths answered with 401; a promise holds the answer back until it resolves. */
  refused: new Map<string, Promise<void> | null>(),
  /** Paths answered with 403. */
  forbidden: new Set<string>(),
  asked: [] as string[],
}

const year = Number(todayIso().slice(0, 4))

/** A year with one movement, enough for the report to offer its file. */
function annualReport() {
  const converted = { currency: 'BRL', amount: 10, status: 'COMPLETE', appliedRates: [], missing: [] }
  const totals = {
    baseCurrency: 'BRL',
    byCurrency: [{ currency: 'BRL', amount: 10 }],
    homogeneous: true,
    homogeneousCurrency: 'BRL',
    nativeTotal: 10,
    baseComplete: true,
    baseTotal: 10,
    unconvertedCurrencies: [],
    converted,
  }
  const category = {
    categoryId: 1,
    categoryName: 'Mercado',
    type: 'EXPENSE',
    nativeByCurrency: [{ currency: 'BRL', amount: 10, converted }],
    converted,
  }
  const flow = { income: totals, expense: totals, monthResult: totals }
  return {
    year,
    baseCurrency: 'BRL',
    months: Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      byCategory: index === 0 ? [category] : [],
      totals: flow,
    })),
    yearTotals: flow,
  }
}

const card = {
  id: 20,
  name: 'Cartão Roxo',
  archived: false,
  currency: 'BRL',
  limit: { currency: 'BRL', creditLimit: 1000, usedLimit: 0, availableLimit: 1000, utilizationPercent: 0 },
}

function body(path: string): unknown {
  if (path === '/auth/me' || path === '/auth/login') return server.account
  if (path.startsWith('/reports/annual?')) return annualReport()
  if (path === '/credit-cards') return [card]
  return []
}

async function answer(input: unknown): Promise<Response> {
  const path = String(input).replace(/^\/api/, '')
  server.asked.push(path)
  if (server.refused.has(path)) {
    await server.refused.get(path)
    return json({ code: 'AUTH_UNAUTHENTICATED', detail: 'Sessão encerrada.' }, 401)
  }
  if (server.forbidden.has(path)) return json({ detail: 'Recusado.' }, 403)
  return json(body(path))
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, { account: accountA, refused: new Map(), forbidden: new Set(), asked: [] })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mount(page?: ReactNode) {
  const ref = {} as {
    vault: ReturnType<typeof useVault>
    goal: ReturnType<typeof useCreateGoal>
    code: ReturnType<typeof useGenerateRecoveryCode>
    login: ReturnType<typeof useLogin>
    recover: ReturnType<typeof useRecover>
  }
  function Probe() {
    ref.vault = useVault()
    ref.goal = useCreateGoal()
    ref.code = useGenerateRecoveryCode(() => {})
    ref.login = useLogin()
    ref.recover = useRecover(() => {})
    return null
  }
  // As main.tsx does for queries.
  const client = createQueryClient({
    queries: { retry: false },
    onQueryError: (error) => {
      if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
    },
  })
  client.setQueryData(AUTH_ME_KEY, accountA)
  render(
    <QueryClientProvider client={client}>
      <VaultProvider>
        <Probe />
        <MemoryRouter>{page}</MemoryRouter>
      </VaultProvider>
    </QueryClientProvider>,
  )
  return { client, ref }
}

/** Account A with one change waiting in its open copy. */
async function openCopyOfA(page?: ReactNode) {
  const context = mount(page)
  const { ref } = context
  await waitFor(() => expect(ref.vault.state).toBe('ABSENT'))
  await act(async () => {
    await ref.vault.enable(accountA, password)
  })
  await act(async () => {
    await ref.vault.queue({
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: 'goal-1',
      baseVersion: null,
      payload: { name: 'Reserva' },
      label: 'Reserva',
    })
  })
  return context
}

async function storedQueue() {
  const { payload } = await unlockVault((await loadVault())!, password)
  return payload.outbox
}

const session = (client: ReturnType<typeof mount>['client']) =>
  client.getQueryData<AuthUser | null>(AUTH_ME_KEY)

/** Refuses `path` with a 401 that only arrives when the returned function runs. */
function holdRefusal(path: string) {
  let open = () => {}
  server.refused.set(path, new Promise<void>((resolve) => (open = resolve)))
  return open
}

type Tab = ReturnType<typeof mount>

const mutations = [
  {
    name: 'the recovery code form',
    path: '/profile/recovery-code',
    send: ({ ref }: Tab) => ref.code.mutate({ currentPassword: 'senha-atual-1' }),
    result: ({ ref }: Tab) => ref.code,
  },
  {
    name: 'a financial change',
    path: '/goals',
    send: ({ ref }: Tab) => ref.goal.mutate({ name: 'Viagem', targetAmount: 100 }),
    result: ({ ref }: Tab) => ref.goal,
  },
]

describe('a 401 on a protected mutation', () => {
  it.each(mutations)('ends the session and locks the copy: $name', async (mutation) => {
    const context = await openCopyOfA()
    server.refused.set(mutation.path, null)

    act(() => mutation.send(context))

    await waitFor(() => expect(mutation.result(context).error).toBeInstanceOf(ApiError))
    expect(session(context.client)).toBeNull()
    expect(context.ref.vault.state).toBe('LOCKED')
    expect(context.ref.vault.entries).toEqual([])
    // The form that asked is told, not left waiting.
    expect(mutation.result(context).isPending).toBe(false)
    expect(await storedQueue()).toMatchObject([{ status: 'PENDING', label: 'Reserva' }])
  })

  it.each(mutations)(
    'arriving late does not sign out who signed in since: $name',
    async (mutation) => {
      const context = await openCopyOfA()
      const release = holdRefusal(mutation.path)
      act(() => mutation.send(context))
      await waitFor(() => expect(server.asked).toContain(mutation.path))

      server.account = accountB
      act(() => context.ref.login.mutate({ username: 'bia', password: 'x' }))
      await waitFor(() => expect(session(context.client)?.id).toBe(accountB.id))
      await act(async () => {
        release()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(session(context.client)).toEqual(accountB)
    },
  )

  it('arriving late does not sign out an account a later read named', async () => {
    const context = await openCopyOfA()
    const release = holdRefusal('/goals')
    act(() => context.ref.goal.mutate({ name: 'Viagem', targetAmount: 100 }))
    await waitFor(() => expect(server.asked).toContain('/goals'))

    act(() => void context.client.setQueryData(AUTH_ME_KEY, accountB))
    await act(async () => {
      release()
    })

    await waitFor(() => expect(context.ref.goal.isError).toBe(true))
    expect(session(context.client)).toEqual(accountB)
  })

  it('arriving late does not end the same account signed in again', async () => {
    const context = await openCopyOfA()
    const release = holdRefusal('/goals')
    act(() => context.ref.goal.mutate({ name: 'Viagem', targetAmount: 100 }))
    await waitFor(() => expect(server.asked).toContain('/goals'))

    act(() => void context.client.setQueryData(AUTH_ME_KEY, null))
    act(() => context.ref.login.mutate({ username: 'ana', password: 'x' }))
    await waitFor(() => expect(session(context.client)?.id).toBe(accountA.id))
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(session(context.client)).toEqual(accountA)
  })
})

describe('a 401 that is about the credentials sent', () => {
  it.each([
    {
      name: 'login',
      path: '/auth/login',
      send: ({ ref }: Tab) => ref.login.mutate({ username: 'ana', password: 'x' }),
      result: ({ ref }: Tab) => ref.login,
    },
    {
      name: 'recovery',
      path: '/auth/recover',
      send: ({ ref }: Tab) =>
        ref.recover.mutate({ username: 'ana', recoveryCode: 'x', newPassword: 'nova-senha-123' }),
      result: ({ ref }: Tab) => ref.recover,
    },
  ])('changes nothing: $name', async (mutation) => {
    const context = await openCopyOfA()
    server.refused.set(mutation.path, null)

    act(() => mutation.send(context))

    await waitFor(() => expect(mutation.result(context).error).toBeInstanceOf(ApiError))
    expect(session(context.client)).toEqual(accountA)
    expect(context.ref.vault.state).toBe('UNLOCKED_ONLINE')
  })
})

async function click(name: string) {
  await userEvent.click(await screen.findByRole('button', { name }))
}

/** Requests sent outside of any hook, each from where the person sends it. */
const requests: {
  name: string
  path: string
  page?: ReactNode
  send: (tab: Tab) => Promise<unknown>
}[] = [
  {
    name: 'data export',
    path: '/exports/transactions.csv',
    page: <DataExportSettings />,
    send: () => click('Baixar Transações (CSV)'),
  },
  {
    name: 'annual CSV',
    path: `/reports/annual.csv?year=${year}`,
    page: <ReportsPage />,
    send: () => click('Baixar CSV'),
  },
  {
    name: 'legacy conversion preview',
    path: '/legacy-conversions/preview',
    page: (
      <LegacyBatchConversion
        sources={[
          {
            transactionId: 101,
            description: 'Compra antiga',
            amount: 100,
            currency: 'BRL',
            date: '2025-11-20',
            category: { id: 1, name: 'Compras' },
            accountName: null,
            state: 'ELIGIBLE',
            stateReasonCode: null,
            stateMessage: null,
            conversionId: null,
            generatedCardPurchaseId: null,
            cardId: null,
          },
        ]}
        onClose={() => {}}
        onFinished={() => {}}
      />
    ),
    send: async () => {
      await screen.findByRole('option', { name: /Cartão Roxo/ })
      await userEvent.selectOptions(screen.getByLabelText('Cartão'), '20')
      await click('Calcular faturas')
    },
  },
]

const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

describe('a 401 on a request sent outside of any hook', () => {
  it.each(requests)('ends the session and locks the copy: $name', async (request) => {
    const context = await openCopyOfA(request.page)
    server.refused.set(request.path, null)

    await request.send(context)

    await waitFor(() => expect(session(context.client)).toBeNull())
    expect(context.ref.vault.state).toBe('LOCKED')
    expect(await storedQueue()).toMatchObject([{ status: 'PENDING', label: 'Reserva' }])
  })

  it.each(requests)('arriving late does not sign out who signed in since: $name', async (request) => {
    const context = await openCopyOfA(request.page)
    const release = holdRefusal(request.path)
    await request.send(context)
    await waitFor(() => expect(server.asked).toContain(request.path))

    server.account = accountB
    act(() => context.ref.login.mutate({ username: 'bia', password: 'x' }))
    await waitFor(() => expect(session(context.client)?.id).toBe(accountB.id))
    release()
    await settled()

    expect(session(context.client)).toEqual(accountB)
  })

  it.each(requests)('arriving late does not end the same account signed in again: $name', async (request) => {
    const context = await openCopyOfA(request.page)
    const release = holdRefusal(request.path)
    await request.send(context)
    await waitFor(() => expect(server.asked).toContain(request.path))

    act(() => void context.client.setQueryData(AUTH_ME_KEY, null))
    act(() => context.ref.login.mutate({ username: 'ana', password: 'x' }))
    await waitFor(() => expect(session(context.client)?.id).toBe(accountA.id))
    release()
    await settled()

    expect(session(context.client)).toEqual(accountA)
  })

  it.each(requests)('keeps nothing of the answer once it is over: $name', async (request) => {
    const context = await openCopyOfA(request.page)
    const before = context.client.getMutationCache().getAll()

    await request.send(context)
    await waitFor(() => expect(server.asked).toContain(request.path))
    await settled()

    expect(context.client.getMutationCache().getAll()).toEqual(before)
  })

  it.each(requests)('a 403 leaves the session as it is: $name', async (request) => {
    const context = await openCopyOfA(request.page)
    server.forbidden.add(request.path)

    await request.send(context)
    await waitFor(() => expect(server.asked).toContain(request.path))
    await settled()

    expect(session(context.client)).toEqual(accountA)
    expect(context.ref.vault.state).toBe('UNLOCKED_ONLINE')
  })
})

describe('a 401 on the download of a copy', () => {
  it('arriving late does not sign out who signed in since', async () => {
    const context = mount()
    await waitFor(() => expect(context.ref.vault.state).toBe('ABSENT'))
    const release = holdRefusal('/goals')
    let preparing!: Promise<unknown>
    act(() => {
      preparing = context.ref.vault.enable(accountA, password).catch((error: unknown) => error)
    })
    await waitFor(() => expect(server.asked).toContain('/goals'))

    server.account = accountB
    act(() => context.ref.login.mutate({ username: 'bia', password: 'x' }))
    await waitFor(() => expect(session(context.client)?.id).toBe(accountB.id))
    await act(async () => {
      release()
      await preparing
    })

    expect(session(context.client)).toEqual(accountB)
    expect(await loadVault()).toBeNull()
  })
})
