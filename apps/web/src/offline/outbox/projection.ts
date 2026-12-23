import type { OutboxEntry, OutboxStatus, ResourceMapping, SyncResourceType } from './types'

/**
 * How a queued mutation should be shown next to the server's own data.
 *
 * The base snapshot is never rewritten. Instead the queue is projected over it
 * at render time, so discarding a pending change restores the server view
 * exactly, with nothing to undo.
 */
export type PendingState =
  | 'CREATED'
  | 'UPDATED'
  | 'DELETED'
  | 'SYNCING'
  | 'CONFLICT'
  | 'FAILED'

export interface Projected<T> {
  item: T
  /** Null when the row is exactly what the server last sent. */
  pending: PendingState | null
  entry: OutboxEntry | null
}

/** Portuguese labels. Status is always text — never colour alone. */
export const PENDING_LABELS: Record<PendingState, string> = {
  CREATED: 'Criado offline',
  UPDATED: 'Pendente',
  DELETED: 'Exclusão pendente',
  SYNCING: 'Sincronizando',
  CONFLICT: 'Conflito',
  FAILED: 'Falha',
}

function stateFor(entry: OutboxEntry): PendingState {
  switch (entry.status) {
    case 'CONFLICT':
      return 'CONFLICT'
    case 'FAILED_PERMANENT':
    case 'FAILED_RETRYABLE':
      return 'FAILED'
    case 'SYNCING':
      return 'SYNCING'
    default:
      return entry.operation === 'CREATE'
        ? 'CREATED'
        : entry.operation === 'DELETE'
          ? 'DELETED'
          : 'UPDATED'
  }
}

const VISIBLE_STATUSES: readonly OutboxStatus[] = [
  'PENDING',
  'BLOCKED',
  'SYNCING',
  'CONFLICT',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
]

/**
 * Locally created rows need an id the list can key on before the server has
 * assigned one. Negative ids are used so they can never collide with a real
 * one, and so any code that accidentally sends one fails loudly instead of
 * addressing someone else's row.
 */
export function localId(clientResourceId: string): number {
  let hash = 0
  for (let index = 0; index < clientResourceId.length; index += 1) {
    hash = (hash * 31 + clientResourceId.charCodeAt(index)) | 0
  }
  return -Math.abs(hash === 0 ? 1 : hash)
}

/** Still on its way: not yet refused or in conflict. */
export function isUnanswered(entry: OutboxEntry): boolean {
  return entry.status !== 'CONFLICT' && entry.status !== 'FAILED_PERMANENT'
}

/**
 * A queued creation as the person last left it, for the screens to show.
 *
 * While its send has no answer, a later edit cannot be folded into it and waits
 * behind it, with no server id to lay it over a row. The edit carries the whole
 * record, except that not every form names the currency, which never changes.
 */
export function asEdited(creation: OutboxEntry, entries: readonly OutboxEntry[]): OutboxEntry {
  const edit = entries
    .filter(
      (entry) =>
        entry.operation === 'UPDATE'
        && entry.resourceType === creation.resourceType
        && entry.clientResourceId === creation.clientResourceId
        && isUnanswered(entry),
    )
    .at(-1)
  if (!edit) return creation
  const { currency } = creation.payload
  return {
    ...creation,
    payload: { ...(currency === undefined ? {} : { currency }), ...edit.payload },
    label: edit.label,
  }
}

/**
 * Whether the record has moved on since the server refused this change: a later
 * one was accepted. The queue's own are seen in the mappings, even one that
 * changed nothing on the server; any other, in the version of the server's row.
 * The refused entry stays in the queue, to be read and removed.
 */
function isOutdated(
  entry: OutboxEntry,
  item: { version?: number },
  mappings: readonly ResourceMapping[],
): boolean {
  if (isUnanswered(entry)) return false
  const refusedAt = entry.conflict?.serverVersion ?? entry.baseVersion
  if (refusedAt != null && item.version != null && item.version > refusedAt) return true
  return mappings.some(
    (mapping) =>
      mapping.resourceType === entry.resourceType
      && mapping.serverId === entry.target.serverId
      && mapping.mappedAt > entry.updatedAt,
  )
}

/**
 * Combines the last server snapshot with the queue.
 *
 * Locally created resources appear first (they are the newest thing the user
 * did), edits show their pending values, and deletions stay visible but marked
 * — hiding them outright would make a failed sync look like data loss. A record
 * deleted before its creation was answered is the exception: it was already
 * gone from the list, and does not come back while the server is asked.
 */
export function projectList<T extends { id: number; version?: number }>(
  serverItems: readonly T[],
  entries: readonly OutboxEntry[],
  resourceType: SyncResourceType,
  build: (base: T | null, entry: OutboxEntry) => T | null,
  mappings: readonly ResourceMapping[] = [],
): Projected<T>[] {
  const relevant = entries.filter(
    (entry) => entry.resourceType === resourceType && VISIBLE_STATUSES.includes(entry.status),
  )
  const byServerId = new Map<number, OutboxEntry>()
  const creations: OutboxEntry[] = []
  for (const entry of relevant) {
    if (entry.operation === 'CREATE') {
      if (!entry.withdrawn) creations.push(entry)
    } else if (entry.target.serverId != null) {
      // An edit revised after the deletion was queued waits behind it.
      const earlier = byServerId.get(entry.target.serverId)
      if (earlier?.operation !== 'DELETE' || !isUnanswered(earlier)) {
        byServerId.set(entry.target.serverId, entry)
      }
    }
  }

  const existing = serverItems.flatMap((item): Projected<T>[] => {
    const entry = byServerId.get(item.id)
    if (!entry || isOutdated(entry, item, mappings)) return [{ item, pending: null, entry: null }]
    if (entry.undoesCreation && isUnanswered(entry)) return []
    const projected = entry.operation === 'DELETE' ? item : (build(item, entry) ?? item)
    return [{ item: projected, pending: stateFor(entry), entry }]
  })

  const created: Projected<T>[] = creations.flatMap((creation) => {
    const entry = asEdited(creation, relevant)
    const item = build(null, entry)
    return item ? [{ item, pending: stateFor(entry), entry }] : []
  })

  return [...created, ...existing]
}

/**
 * Whether derived figures on this screen may be out of date.
 *
 * Dashboards, forecasts and balances stay on the last server snapshot on
 * purpose: recomputing them locally would mean maintaining a second financial
 * engine in the browser, and a subtly different one is worse than an honestly
 * stale one. So the screens say so instead of pretending.
 */
export const STALE_TOTALS_WARNING =
  'Alguns totais ainda não incluem alterações offline pendentes.'
