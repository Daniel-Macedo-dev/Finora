import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import useRecordConfirmation from './useRecordConfirmation'

interface Row {
  id: number
  name: string
}

const A: Row = { id: 1, name: 'A' }
const B: Row = { id: 2, name: 'B' }
const REFUSED = new Error('Recusa sintética.')

/** A real mutation whose requests stay pending until the test answers them. */
function setup() {
  const requests: Array<{ id: number; succeed: () => void; refuse: () => void }> = []
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const { result } = renderHook(
    () => {
      const mutation = useMutation({
        mutationFn: (id: number) =>
          new Promise<string>((resolve, reject) => {
            requests.push({ id, succeed: () => resolve('ok'), refuse: () => reject(REFUSED) })
          }),
      })
      const confirmation = useRecordConfirmation<Row, number, string>({
        mutation,
        idOf: (row) => row.id,
        variablesOf: (row) => row.id,
      })
      return { mutation, confirmation }
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  const state = () => result.current.confirmation
  const run = (change: () => void) => act(async () => change())
  const send = async (row: Row, onSuccess?: (data: string, sent: Row) => void) => {
    await run(() => state().open(row))
    await run(() => state().send(onSuccess))
    await waitFor(() => expect(result.current.mutation.isPending).toBe(true))
  }
  const answer = async (index: number, how: 'succeed' | 'refuse') => {
    await run(() => requests[index][how]())
    await waitFor(() => expect(result.current.mutation.isPending).toBe(false))
  }
  return { result, requests, state, run, send, answer }
}

describe('useRecordConfirmation', () => {
  it('is busy only for the record sent, and blocks the others', async () => {
    const { state, run, send } = setup()
    await send(A)
    expect(state().sending).toBe(true)
    expect(state().blocked).toBe(false)

    await run(() => state().close())
    await run(() => state().open(B))
    expect(state().sending).toBe(false)
    expect(state().blocked).toBe(true)

    await run(() => state().open(A))
    expect(state().sending).toBe(true)
  })

  it('does not send a second request while one is on its way', async () => {
    const { requests, state, run, send } = setup()
    await send(A)
    await run(() => state().open(B))
    await run(() => state().send())
    expect(requests).toHaveLength(1)
  })

  it('shows a refusal in the open dialog of that record, and forgets it on close', async () => {
    const { result, state, run, send, answer } = setup()
    await send(A)
    await answer(0, 'refuse')
    expect(state().error).toBe(REFUSED)
    expect(state().lateRefusals).toEqual([])

    await run(() => state().close())
    expect(state().lateRefusals).toEqual([])
    await waitFor(() => expect(result.current.mutation.isError).toBe(false))
  })

  it('keeps a late refusal, with its record, until that record is asked about again', async () => {
    const { state, run, send, answer } = setup()
    await send(A)
    await run(() => state().close())
    await answer(0, 'refuse')
    expect(state().lateRefusals).toEqual([{ id: 1, record: A, error: REFUSED }])

    await run(() => state().open(A))
    expect(state().lateRefusals).toEqual([])
    expect(state().error).toBeNull()
  })

  it("keeps A's late refusal through opening, closing and sending B", async () => {
    const { result, state, run, send, answer } = setup()
    await send(A)
    await run(() => state().close())
    await answer(0, 'refuse')

    await run(() => state().open(B))
    expect(state().error).toBeNull()
    await run(() => state().close())
    expect(state().lateRefusals).toHaveLength(1)
    // Closing B must not reset an answer that belongs to A.
    expect(result.current.mutation.isError).toBe(true)

    await send(B)
    await answer(1, 'succeed')
    expect(state().lateRefusals).toEqual([{ id: 1, record: A, error: REFUSED }])
  })

  it('closes on success only a dialog that is still about the record sent', async () => {
    const onSuccess = vi.fn()
    const { state, run, send, answer } = setup()
    await send(A, onSuccess)
    await run(() => state().open(B))
    await answer(0, 'succeed')

    expect(state().record).toBe(B)
    expect(onSuccess).toHaveBeenCalledWith('ok', A)

    await send(B)
    await answer(1, 'succeed')
    expect(state().record).toBeNull()
  })
})
