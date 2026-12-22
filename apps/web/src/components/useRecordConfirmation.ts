import { useState } from 'react'

type RecordId = string | number

/** The parts of a TanStack mutation a confirmation needs. */
interface ConfirmedMutation<TVariables, TData> {
  isPending: boolean
  reset: () => void
  mutate(
    variables: TVariables,
    callbacks: { onSuccess: (data: TData) => void; onError: (error: unknown) => void },
  ): void
}

export interface Refusal<TRecord> {
  id: RecordId
  record: TRecord
  error: unknown
}

/**
 * Where a list shows its late refusals: each in the row of its record while that
 * row is on screen (`of`), and above the list only when it is not (`unlisted`),
 * so a refusal is shown exactly once and never lost.
 */
export function placeRefusals<TRecord>(refusals: Refusal<TRecord>[], listedIds: RecordId[]) {
  const listed = new Set(listedIds)
  return {
    of: (id: RecordId) => refusals.filter((refusal) => refusal.id === id),
    unlisted: refusals.filter((refusal) => !listed.has(refusal.id)),
  }
}

/**
 * The confirmation of one record and the mutation it sends, for a mutation that
 * serves every record of a page. The dialog may be closed, or opened about
 * another record, while the request is still on its way.
 *
 * - `sending` and `blocked` tell the record's own request apart from another's:
 *   only the first is busy; the second just cannot send yet.
 * - A refusal is kept with its record: `error` is for the open dialog,
 *   `lateRefusals` for the page. Only opening or closing the dialog of that same
 *   record forgets it.
 * - A success closes the dialog only if it is still about the record sent.
 * - The mutation is never reset while pending, which would detach from it and
 *   drop the callbacks below.
 */
export default function useRecordConfirmation<TRecord, TVariables, TData>({
  mutation,
  idOf,
  variablesOf,
}: {
  mutation: ConfirmedMutation<TVariables, TData>
  idOf: (record: TRecord) => RecordId
  variablesOf: (record: TRecord) => TVariables
}) {
  const [record, setRecord] = useState<TRecord | null>(null)
  const [sentId, setSentId] = useState<RecordId | null>(null)
  const [refusals, setRefusals] = useState<Refusal<TRecord>[]>([])

  const currentId = record === null ? null : idOf(record)
  const sending = mutation.isPending && currentId !== null && sentId === currentId

  function forget(id: RecordId) {
    setRefusals((list) => list.filter((refusal) => refusal.id !== id))
  }

  function open(next: TRecord) {
    forget(idOf(next))
    setRecord(() => next)
  }

  function close() {
    if (currentId === null) return
    forget(currentId)
    if (!mutation.isPending && sentId === currentId) mutation.reset()
    setRecord(null)
  }

  function send(onSuccess?: (data: TData, sent: TRecord) => void) {
    if (record === null || mutation.isPending) return
    const sent = record
    const id = idOf(sent)
    setSentId(id)
    forget(id)
    mutation.mutate(variablesOf(sent), {
      onSuccess: (data) => {
        onSuccess?.(data, sent)
        setRecord((current) => (current !== null && idOf(current) === id ? null : current))
      },
      onError: (error) =>
        setRefusals((list) => [
          ...list.filter((refusal) => refusal.id !== id),
          { id, record: sent, error },
        ]),
    })
  }

  return {
    record,
    open,
    close,
    send,
    sending,
    blocked: mutation.isPending && !sending,
    error: refusals.find((refusal) => refusal.id === currentId)?.error ?? null,
    lateRefusals: refusals.filter((refusal) => refusal.id !== currentId),
  }
}
