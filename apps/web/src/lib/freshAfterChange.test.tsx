import type { ReactNode } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCreditCard, useDeleteCreditCard } from '../features/credit-cards/api'
import { useDashboard } from '../features/dashboard/api'
import { useCreateGoal, useGoals } from '../features/goals/api'
import { createQueryClient } from '../offline/connection'
import { fetchOfflineDataset, hydrateAllowedQueries } from '../offline/queryPersistence'
import { setOfflineUnlocked } from '../offline/session'
import { keepFreshAfterChange } from './freshAfterChange'

interface Read {
  path: string
  /** Sends the answer, with the amount the server had when it was asked. */
  answer(): Promise<void>
  /** The connection fails instead of answering. */
  drop(): Promise<void>
}

/** An API whose reads are answered only when the test says so. */
function slowServer() {
  const server = {
    amount: 1000,
    refuses: false,
    reads: [] as Read[],
    readsOf: (path: string) => server.reads.filter((read) => read.path === path),
  }
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const path = url.replace(/^\/api/, '').split('?')[0]
    if ((init?.method ?? 'GET') !== 'GET') {
      if (server.refuses) {
        return Promise.resolve(new Response('{"detail":"Recusado"}', { status: 422 }))
      }
      server.amount += 1000
      return Promise.resolve(new Response('{}', { status: 200 }))
    }
    const body = JSON.stringify({ amount: server.amount })
    return new Promise<Response>((resolve, reject) => {
      const settle = (send: () => void) =>
        act(async () => {
          send()
          await new Promise((done) => setTimeout(done, 0))
        })
      server.reads.push({
        path,
        answer: () => settle(() => resolve(new Response(body, { status: 200 }))),
        drop: () => settle(() => reject(new TypeError('offline'))),
      })
    })
  }))
  return server
}

let server: ReturnType<typeof slowServer>
let client: QueryClient

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=test'
  server = slowServer()
  client = createQueryClient({ queries: { staleTime: 30_000, retry: false } })
  keepFreshAfterChange(client)
})

afterEach(() => {
  client.clear()
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
})

function open<T>(hook: () => T) {
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
}

const amountIn = (data: unknown) => (data as { amount: number } | undefined)?.amount

const askAgain = (root: string) =>
  act(() => void client.refetchQueries({ queryKey: [root] }))

const openDashboard = () => open(() => useDashboard('2026-01'))
const openGoalsPage = () => open(() => ({ goals: useGoals(), create: useCreateGoal() }))

async function saveGoal() {
  const form = open(() => useCreateGoal())
  await act(() => form.result.current.mutateAsync({ name: 'Viagem', targetAmount: 5000 }))
  form.unmount()
}

describe('a change saved while an older answer is on its way', () => {
  it('asks a page nobody is reading again when it is opened after the old answer arrived', async () => {
    const first = openDashboard()
    await server.reads[0].answer()
    askAgain('dashboard')
    first.unmount()

    await saveGoal()
    await server.reads[1].answer()
    expect(server.readsOf('/dashboard')).toHaveLength(2)

    const back = openDashboard()
    expect(server.readsOf('/dashboard')).toHaveLength(3)
    await server.reads[2].answer()
    await waitFor(() => expect(amountIn(back.result.current.data)).toBe(2000))
    expect(server.readsOf('/dashboard')).toHaveLength(3)
  })

  it('ends a first load with the new amount without the person doing anything', async () => {
    const page = openGoalsPage()

    await act(() => page.result.current.create.mutateAsync({ name: 'Viagem', targetAmount: 5000 }))
    await server.reads[0].answer()

    expect(server.readsOf('/goals')).toHaveLength(2)
    await server.reads[1].answer()
    await waitFor(() => expect(amountIn(page.result.current.goals.data)).toBe(2000))
    expect(server.readsOf('/goals')).toHaveLength(2)
  })

  it('completes the load of a page whose change the server refused', async () => {
    server.refuses = true
    const page = openGoalsPage()

    await act(async () => {
      await expect(
        page.result.current.create.mutateAsync({ name: 'Viagem', targetAmount: 5000 }),
      ).rejects.toThrow('Recusado')
    })
    await server.reads[0].answer()

    await waitFor(() => expect(amountIn(page.result.current.goals.data)).toBe(1000))
    expect(page.result.current.goals.isFetching).toBe(false)
    expect(server.reads).toHaveLength(1)
  })

  it('keeps the last state when the answers of two changes arrive in the wrong order', async () => {
    const page = openGoalsPage()
    await server.reads[0].answer()
    const save = () =>
      act(() => page.result.current.create.mutateAsync({ name: 'Viagem', targetAmount: 5000 }))

    await save()
    await save()
    await server.reads[2].answer()
    await server.reads[1].answer()

    await waitFor(() => expect(amountIn(page.result.current.goals.data)).toBe(3000))
    expect(server.reads).toHaveLength(3)
  })

  it('asks once more after two changes made during a first load', async () => {
    const page = openGoalsPage()
    const save = () =>
      act(() => page.result.current.create.mutateAsync({ name: 'Viagem', targetAmount: 5000 }))

    await save()
    await save()
    await server.reads[0].answer()
    expect(server.reads).toHaveLength(2)
    await server.reads[1].answer()

    await waitFor(() => expect(amountIn(page.result.current.goals.data)).toBe(3000))
    expect(server.reads).toHaveLength(2)
  })

  it('remembers a second change made after the person left a page still being asked', async () => {
    const first = openDashboard()
    await server.reads[0].answer()
    await saveGoal()
    first.unmount()

    await saveGoal()
    await server.reads[1].answer()

    const back = openDashboard()
    expect(server.readsOf('/dashboard')).toHaveLength(3)
    await server.reads[2].answer()
    await waitFor(() => expect(amountIn(back.result.current.data)).toBe(3000))
  })

  it('does not let an old answer overwrite what a save wrote into the cache', async () => {
    const page = open(() => useDashboard('2026-01'))
    await server.reads[0].answer()
    askAgain('dashboard')

    server.amount = 2000
    act(() => void client.setQueryData(['dashboard', '2026-01'], { amount: 2000 }))
    await server.reads[1].answer()

    expect(server.reads).toHaveLength(3)
    await server.reads[2].answer()
    await waitFor(() => expect(amountIn(page.result.current.data)).toBe(2000))
    expect(server.reads).toHaveLength(3)
  })

  it('does not ask again for what nobody changed', async () => {
    open(() => useCreditCard(7))

    await saveGoal()
    await server.reads[0].answer()

    expect(server.reads).toHaveLength(1)
  })

  it('does not ask again for a deleted record', async () => {
    const page = open(() => ({ card: useCreditCard(7), remove: useDeleteCreditCard() }))
    await server.reads[0].answer()
    askAgain('credit-cards')

    await act(() => page.result.current.remove.mutateAsync(7))
    await server.reads[1].answer()

    expect(server.readsOf('/credit-cards/7')).toHaveLength(2)
    page.unmount()
    expect(client.getQueryData(['credit-cards', 7])).toBeUndefined()
  })

  it('leaves the copies of a vault unlocked offline readable and sends nothing', async () => {
    const page = openDashboard()
    setOfflineUnlocked(true)

    act(() => hydrateAllowedQueries(client, [
      { queryKey: ['dashboard', '2026-01'], data: { amount: 700 }, dataUpdatedAt: Date.now() },
      { queryKey: ['goals'], data: { amount: 800 }, dataUpdatedAt: Date.now() },
    ]))
    await server.reads[0].drop()

    await waitFor(() => expect(amountIn(page.result.current.data)).toBe(700))
    expect(page.result.current.isError).toBe(false)
    expect(amountIn(client.getQueryData(['goals']))).toBe(800)
    expect(server.reads).toHaveLength(1)
  })

  it('does not reject the offline copy being fetched when something is invalidated', async () => {
    const copy = fetchOfflineDataset(client, '2026-01')
    const asked = server.reads.length

    act(() => void client.invalidateQueries())
    for (const read of server.reads.slice(0, asked)) await read.answer()

    await expect(copy).resolves.toBeUndefined()
    const states = client.getQueryCache().getAll().map((query) => query.state.status)
    expect(states).toEqual(Array(asked).fill('success'))
    expect(server.reads).toHaveLength(asked)
  })
})
