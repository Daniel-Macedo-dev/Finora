import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import useRecordConfirmation, { placeRefusals, type Refusal } from './useRecordConfirmation'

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

type Requests = Array<{ succeed: () => void; refuse: () => void }>

/** A list wired as the pages are: one record on each of two pages at a time, or both. */
function List({ requests }: { requests: Requests }) {
  const [rows, setRows] = useState([A, B])
  const [hidden, setHidden] = useState(false)
  const deletion = useRecordConfirmation<Row, number, number>({
    mutation: useMutation({
      mutationFn: (id: number) =>
        new Promise<number>((resolve, reject) => {
          requests.push({ succeed: () => resolve(id), refuse: () => reject(REFUSED) })
        }),
    }),
    idOf: (row) => row.id,
    variablesOf: (row) => row.id,
  })
  const shown = hidden ? [] : rows
  const refusals = placeRefusals(
    deletion.lateRefusals,
    shown.map((row) => row.id),
  )
  const note = ({ id, record }: Refusal<Row>) => (
    <p key={id} role="alert">
      Recusado: {record.name}
    </p>
  )
  return (
    <>
      <button type="button" onClick={() => setHidden((value) => !value)}>
        Trocar página
      </button>
      {refusals.unlisted.map(note)}
      <ul>
        {shown.map((row) => (
          <li key={row.id}>
            <button type="button" onClick={() => deletion.open(row)}>
              Excluir {row.name}
            </button>
            {refusals.of(row.id).map(note)}
          </li>
        ))}
      </ul>
      {deletion.record && (
        <div role="dialog">
          <button
            type="button"
            onClick={() =>
              deletion.send((id) => setRows((list) => list.filter((row) => row.id !== id)))
            }
          >
            Confirmar
          </button>
          <button type="button" onClick={deletion.close}>
            Fechar
          </button>
        </div>
      )}
    </>
  )
}

describe('placeRefusals in a list', () => {
  function renderList() {
    const requests: Requests = []
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <List requests={requests} />
      </QueryClientProvider>,
    )
    const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))
    /** Confirms the delete of a row and closes the dialog before the answer. */
    const send = async (row: Row) => {
      await press(`Excluir ${row.name}`)
      await press('Confirmar')
      await press('Fechar')
    }
    const answer = (index: number, how: 'succeed' | 'refuse') =>
      act(async () => requests[index][how]())
    const rowOf = (row: Row) =>
      screen.getByRole('button', { name: `Excluir ${row.name}` }).closest('li')!
    return { press, send, answer, rowOf }
  }

  it('S1: a refusal after the dialog closed is inside the listed row', async () => {
    const { send, answer, rowOf } = renderList()
    await send(A)

    await answer(0, 'refuse')

    expect(rowOf(A)).toContainElement(await screen.findByRole('alert'))
  })

  it('S2: rows changed before the answer: above the list, then in the row, never twice', async () => {
    const { press, send, answer, rowOf } = renderList()
    await send(A)
    await press('Trocar página')

    await answer(0, 'refuse')

    const above = await screen.findByRole('alert')
    expect(above).toHaveTextContent('Recusado: A')
    expect(above.compareDocumentPosition(screen.getByRole('list'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    await press('Trocar página')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(rowOf(A)).toContainElement(screen.getByRole('alert'))
  })

  it('S3: two refused records each keep their own message in their row', async () => {
    const { send, answer, rowOf } = renderList()
    await send(A)
    await answer(0, 'refuse')
    await send(B)

    await answer(1, 'refuse')

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2))
    expect(within(rowOf(A)).getByRole('alert')).toHaveTextContent('Recusado: A')
    expect(within(rowOf(B)).getByRole('alert')).toHaveTextContent('Recusado: B')
  })

  it('S4: deleted again with success, the old message leaves with the row', async () => {
    const { send, answer } = renderList()
    await send(A)
    await answer(0, 'refuse')
    await screen.findByRole('alert')
    await send(A)

    await answer(1, 'succeed')

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Excluir A' })).not.toBeInTheDocument(),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
