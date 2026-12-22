import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import { useCreateGoal, useUpdateGoal } from './api'

/** An edit of a queued goal replaces its creation, which must keep its currency. */

const store = vi.hoisted(() => ({ payload: null as unknown, queue: null as unknown }))

vi.mock('../../offline/VaultProvider', () => ({
  useOptionalVault: () => ({
    state: 'UNLOCKED_OFFLINE',
    entries: (store.payload as VaultPayload).outbox,
    mappings: [],
    queue: store.queue,
  }),
}))

const vaultPayload = () => store.payload as VaultPayload

beforeEach(() => {
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  store.queue = async (request: QueueRequest) => {
    const result = queueMutation(vaultPayload(), request)
    store.payload = result.payload
    return result.entry
  }
})

async function run<T>(hook: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  const rendered = renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  let result: unknown
  await act(async () => {
    result = await rendered.result.current.mutateAsync(input)
  })
  rendered.unmount()
  return result as { clientResourceId: string }
}

describe('a yen goal created offline over a base in reais', () => {
  it('is still in yen after being renamed twice and archived', async () => {
    const goal = await run(useCreateGoal, { name: 'Viagem', currency: 'JPY', targetAmount: 1500 })
    const id = localId(goal.clientResourceId)

    await run(useUpdateGoal, { id, request: { name: 'Japão', targetAmount: 1500 } })
    await run(useUpdateGoal, { id, request: { name: 'Quioto', targetAmount: 1500, archived: true } })

    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0]).toMatchObject({
      operation: 'CREATE',
      payload: { name: 'Quioto', currency: 'JPY', targetAmount: 1500, archived: true },
    })
  })
})
