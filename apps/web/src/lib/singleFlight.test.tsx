import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as accounts from '../features/accounts/api'
import * as commitments from '../features/commitments/api'
import * as cards from '../features/credit-cards/api'
import * as goals from '../features/goals/api'
import * as conversions from '../features/legacy-conversions/api'
import * as imports from '../features/statement-imports/api'
import * as transactions from '../features/transactions/api'
import * as wishlist from '../features/wishlist/api'

/**
 * Two presses in the same instant arrive before any button is disabled. Every
 * write that creates money or moves a balance sends the first one only.
 */

type Callbacks = { onSuccess?: () => void; onError?: () => void; onSettled?: () => void }

interface Mutation {
  isPending: boolean
  /* eslint-disable @typescript-eslint/no-explicit-any */
  mutate: (variables: any, callbacks?: Callbacks) => void
  mutateAsync: (variables: any) => Promise<unknown>
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

/** `other` is a different write of the same hook; a write without items has none. */
type Row = [name: string, hook: () => Mutation, variables: unknown, other?: unknown]

const transaction = { type: 'EXPENSE', amount: 10, description: 'Mercado', date: '2026-01-05', categoryId: 1 }
const occurrence = { date: '2026-01-05', action: 'materialize' }

const moneyWrites: Row[] = [
  ['transaction creation', () => transactions.useCreateTransaction(), transaction, { ...transaction, amount: 11 }],
  ['transaction edit', () => transactions.useUpdateTransaction(), { id: 1, request: transaction }, { id: 2, request: transaction }],
  ['transaction deletion', () => transactions.useDeleteTransaction(), { id: 1, description: 'Mercado' }, { id: 2, description: 'Padaria' }],
  ['invoice payment', () => cards.usePayInvoice(1, 2), { accountId: 1, amount: 10 }, { accountId: 1, amount: 11 }],
  ['payment reversal', () => cards.useReversePayment(1, 2), 3, 4],
  ['invoice adjustment', () => cards.useCreateAdjustment(1, 2), { kind: 'FEE', amount: 10 }, { kind: 'FEE', amount: 11 }],
  ['adjustment reversal', () => cards.useReverseAdjustment(1, 2), 3, 4],
  ['card purchase', () => cards.useCreatePurchase(1), { totalAmount: 10 }, { totalAmount: 11 }],
  ['card purchase edit', () => cards.useUpdatePurchase(1), { purchaseId: 3, request: {} }, { purchaseId: 4, request: {} }],
  ['card purchase cancel', () => cards.useCancelPurchase(1), 3, 4],
  ['goal creation', () => goals.useCreateGoal(), { name: 'Meta', targetAmount: 10, currentAmount: 5 }, { name: 'Outra', targetAmount: 10 }],
  ['goal edit', () => goals.useUpdateGoal(), { id: 1, request: { name: 'Meta', targetAmount: 10 } }, { id: 2, request: { name: 'Meta', targetAmount: 10 } }],
  ['goal contribution', () => goals.useContributeToGoal(), { id: 1, amount: 5 }, { id: 2, amount: 5 }],
  ['wishlist purchase', () => wishlist.useExecutePurchase(7), { optionId: 1 }, { optionId: 2 }],
  ['occurrence recorded', () => commitments.useOccurrenceAction(1), occurrence, { ...occurrence, date: '2026-02-05' }],
  ['due occurrences run', () => commitments.useProcessDue(), undefined],
  ['recurring definition creation', () => commitments.useCreateCommitment(), { description: 'Aluguel' }, { description: 'Luz' }],
  ['legacy conversion', () => conversions.useConvertLegacy(), { transactionId: 1 }, { transactionId: 2 }],
  ['legacy conversion reversal', () => conversions.useReverseConversion(), { id: 1 }, { id: 2 }],
  ['legacy batch conversion', () => conversions.useBatchConvert(), { items: [{ transactionId: 1 }] }, { items: [{ transactionId: 2 }] }],
  ['import confirmation', () => imports.useConfirmImport(), { batchId: 1, itemIds: [2] }, { batchId: 1, itemIds: [3] }],
  ['import item undo', () => imports.useUndoItem(), { batchId: 1, itemId: 2 }, { batchId: 1, itemId: 3 }],
  ['import batch undo', () => imports.useUndoBatch(), { batchId: 1 }, { batchId: 2 }],
  ['account creation', () => accounts.useCreateAccount(), { name: 'Carteira', initialBalance: 10 }, { name: 'Banco', initialBalance: 10 }],
  ['account edit', () => accounts.useUpdateAccount(), { account: { id: 1 }, request: {} }, { account: { id: 2 }, request: {} }],
]

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

/** Every write stays unanswered until the test says how it ended. */
function installServer() {
  const writes: Array<{ path: string; succeed: () => void; refuse: () => void; lose: () => void }> = []
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
    if (!init?.method) return Promise.resolve(json({}))
    return new Promise<Response>((resolve, reject) => {
      writes.push({
        path: String(input),
        succeed: () => resolve(json({})),
        refuse: () => resolve(json({ detail: 'Recusa sintética.' }, 422)),
        lose: () => reject(new TypeError('sem resposta')),
      })
    })
  })
  return writes
}

/** Lets whatever is on its way, requests and notifications included, arrive. */
async function arrive() {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  }
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

const spies = () => ({ onSuccess: vi.fn(), onError: vi.fn(), onSettled: vi.fn() })

afterEach(() => vi.unstubAllGlobals())

describe.each(moneyWrites)('%s', (_name, hook, variables, other) => {
  it('sends one request for two calls in the same tick', async () => {
    const writes = installServer()
    const { result } = renderHook(hook, { wrapper: wrapper() })
    const first = spies()
    const second = spies()

    act(() => {
      result.current.mutate(variables, first)
      result.current.mutate(structuredClone(variables), second)
    })
    await arrive()

    expect(writes).toHaveLength(1)
    expect(result.current.isPending).toBe(true)

    writes[0].succeed()
    await arrive()

    expect(first.onSuccess).toHaveBeenCalledOnce()
    expect(first.onError).not.toHaveBeenCalled()
    for (const callback of Object.values(second)) expect(callback).not.toHaveBeenCalled()
    expect(result.current.isPending).toBe(false)
  })

  it('never settles the promise of the dropped call', async () => {
    const writes = installServer()
    const { result } = renderHook(hook, { wrapper: wrapper() })
    const first = vi.fn()
    const second = vi.fn()

    act(() => {
      void result.current.mutateAsync(variables).then(
        () => first('saved'),
        () => first('refused'),
      )
      void result.current.mutateAsync(variables).then(second, second).finally(second)
    })
    await arrive()
    expect(writes).toHaveLength(1)

    writes[0].refuse()
    await arrive()

    expect(first).toHaveBeenCalledExactlyOnceWith('refused')
    expect(second).not.toHaveBeenCalled()
  })

  it.each(['succeed', 'refuse', 'lose'] as const)(
    'sends the next call as soon as the answer is in (%s)',
    async (answer) => {
      const writes = installServer()
      const { result } = renderHook(hook, { wrapper: wrapper() })

      act(() => {
        // Sent again from the caller's own callback: nothing to wait for.
        result.current.mutate(variables, { onSettled: () => result.current.mutate(variables) })
      })
      await arrive()
      writes[0][answer]()
      await arrive()

      expect(writes).toHaveLength(2)
    },
  )

  it.skipIf(other === undefined)('does not hold back a different write', async () => {
    const writes = installServer()
    const { result } = renderHook(hook, { wrapper: wrapper() })

    act(() => {
      result.current.mutate(variables)
      result.current.mutate(other)
    })
    await arrive()

    expect(writes).toHaveLength(2)
  })
})

describe('the same values sent to another target', () => {
  it.each([
    ['another recurring definition', (id: number) => commitments.useOccurrenceAction(id), occurrence],
    ['another invoice', (id: number) => cards.usePayInvoice(1, id), { accountId: 1, amount: 10 }],
    ['another wish', (id: number) => wishlist.useExecutePurchase(id), { optionId: 1 }],
  ] as Array<[string, (id: number) => Mutation, unknown]>)(
    'are sent while the first is unanswered: %s',
    async (_name, hook, variables) => {
      const writes = installServer()
      const { result, rerender } = renderHook(hook, { wrapper: wrapper(), initialProps: 1 })

      act(() => result.current.mutate(variables))
      rerender(2)
      act(() => result.current.mutate(variables))
      await arrive()

      expect(writes).toHaveLength(2)

      // The first answer frees its own target, not the one still on its way.
      writes[0].succeed()
      await arrive()
      act(() => result.current.mutate(variables))
      await arrive()

      expect(writes).toHaveLength(2)
    },
  )
})
