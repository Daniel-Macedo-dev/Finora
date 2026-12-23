import { isCurrencyCode, type CurrencyCode } from '../../lib/money'
import type { VaultPayload } from '../vaultCrypto'
import { isUnanswered, localId } from './projection'
import {
  isActive,
  isSendable,
  newId,
  OUTBOX_LIMITS,
  type OutboxEntry,
  type ResourceMapping,
  type ResourceRef,
  type SyncHistoryEntry,
  type SyncOperation,
  type SyncResourceType,
} from './types'

/** What a domain hook asks the outbox to remember. */
export interface QueueRequest {
  resourceType: SyncResourceType
  operation: SyncOperation
  /** Stable identity of the resource being changed. */
  clientResourceId: string
  /** Server id when the resource already exists; absent for offline creations. */
  serverId?: number
  /** The version the user was looking at; null for a create. */
  baseVersion: number | null
  /** The base currency observed in the cached settings; absent when none was cached. */
  baseCurrency?: CurrencyCode
  payload: Record<string, unknown>
  /** Client resource ids that must land first (parents created offline). */
  dependencies?: string[]
  label: string
}

export type QueueRejection =
  | 'QUEUE_FULL'
  | 'QUEUE_TOO_LARGE'
  | 'PAYLOAD_TOO_LARGE'
  | 'DELETE_PENDING'
  | 'RECORD_UNAVAILABLE'
  | 'CREATE_UNRESOLVED'

export interface QueueResult {
  payload: VaultPayload
  /** The entry now representing this change; null when it cancelled out. */
  entry: OutboxEntry | null
  /** Mutation ids removed by compaction or dependent cancellation. */
  removed: string[]
}

export class QueueRejectedError extends Error {
  readonly reason: QueueRejection

  constructor(reason: QueueRejection, message: string) {
    super(message)
    this.name = 'QueueRejectedError'
    this.reason = reason
  }
}

const REJECTION_MESSAGES: Record<QueueRejection, string> = {
  QUEUE_FULL:
    'A fila offline está cheia. Sincronize as alterações pendentes antes de registrar novas.',
  QUEUE_TOO_LARGE:
    'A fila offline atingiu o tamanho máximo. Sincronize as alterações pendentes antes de registrar novas.',
  PAYLOAD_TOO_LARGE: 'Esta alteração é grande demais para ser guardada offline.',
  DELETE_PENDING:
    'Este registro já está marcado para exclusão offline. Descarte a exclusão antes de editá-lo.',
  RECORD_UNAVAILABLE:
    'Este registro não pode mais ser alterado aqui: ele foi excluído ou já saiu da cópia offline. '
    + 'Conecte-se e atualize os dados antes de tentar de novo.',
  CREATE_UNRESOLVED:
    'A criação deste registro ainda não foi aceita pelo servidor. Resolva-a na central de '
    + 'sincronização antes de alterá-lo ou excluí-lo.',
}

function reject(reason: QueueRejection): never {
  throw new QueueRejectedError(reason, REJECTION_MESSAGES[reason])
}

/**
 * The base currency recorded in the cached `['settings']` query, or undefined.
 *
 * No fallback on purpose: an unknown base is left off the entry, and the server
 * then reads BRL and fails closed rather than trusting a guess made here.
 */
export function observedBaseCurrency(settings: unknown): CurrencyCode | undefined {
  if (!settings || typeof settings !== 'object') return undefined
  const value = (settings as { baseCurrency?: unknown }).baseCurrency
  return isCurrencyCode(value) ? value : undefined
}

function serializedSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

type ResourceIdentity = Pick<OutboxEntry, 'resourceType' | 'clientResourceId'>

/**
 * Whether two references name the same record. The client resource id alone does
 * not: a record the server named carries its server id there, and records of
 * other types repeat it.
 */
export function sameResource(left: ResourceIdentity, right: ResourceIdentity): boolean {
  return left.resourceType === right.resourceType
    && left.clientResourceId === right.clientResourceId
}

/**
 * Whether the server may already hold what this entry asks for: it was, or may
 * have been, sent and no answer says otherwise. Such an entry is never folded
 * away, removed or rewritten. It is asked again as it is, and a later change
 * waits behind it. A conflict, a refusal or a block is an answer: not applied.
 */
export function mayBeOnServer(entry: OutboxEntry): boolean {
  return !entry.notOnServer
    && (entry.status === 'PENDING'
      || entry.status === 'SYNCING'
      || entry.status === 'FAILED_RETRYABLE')
}

/** Entries compaction is allowed to touch: never one the server may have seen. */
function isCompactable(entry: OutboxEntry): boolean {
  return (
    !mayBeOnServer(entry)
    && (entry.status === 'PENDING'
      || entry.status === 'FAILED_RETRYABLE'
      || entry.status === 'BLOCKED')
  )
}

/**
 * Whether two entries change the same record, under its client identity or its
 * server id.
 */
export function sameRecord(
  left: ResourceIdentity & { target: ResourceRef },
  right: ResourceIdentity & { target: ResourceRef },
): boolean {
  return sameResource(left, right)
    || (left.resourceType === right.resourceType
      && left.target.serverId != null
      && left.target.serverId === right.target.serverId)
}

/**
 * Whether a change has to wait for another one of the same record:
 * - its creation, while still queued in any state: one that is blocked, refused
 *   or in conflict has not made the record the change is about;
 * - an earlier one that is unanswered;
 * - an earlier one that is still to be sent, blocked or re-queued: sent after
 *   the later one it would put the older value back.
 */
function waitsForAnswer(entries: OutboxEntry[], index: number): boolean {
  const entry = entries[index]
  return entries.some(
    (other, position) =>
      ((position < index
        && (mayBeOnServer(other)
          || other.status === 'BLOCKED'
          // One that depends on its own record is damage which only a later
          // one can free: holding that one would hold both for ever.
          || (isSendable(other) && !other.dependencies.includes(other.clientResourceId))))
        || (other.operation === 'CREATE' && entry.operation !== 'CREATE'))
      && sameRecord(other, entry),
  )
}

function changes(later: OutboxEntry, created: OutboxEntry): boolean {
  return later.operation !== 'CREATE'
    && sameResource(later, created)
    && isUnanswered(later)
}

/**
 * The queue as the screens and the automatic triggers read it.
 *
 * A change waiting behind an unanswered one is marked `waiting`: it is not due
 * before that one is. A creation still being asked about that the person has
 * since deleted is marked `withdrawn` and no longer counts as anything's child.
 * One edited since keeps what was sent: see `asEdited` for what the rows show.
 */
export function screenEntries(entries: OutboxEntry[]): OutboxEntry[] {
  return entries.map((entry, index) => {
    if (waitsForAnswer(entries, index)) return { ...entry, waiting: true }
    if (entry.operation !== 'CREATE') return entry
    const deleted = entries.some(
      (candidate) => candidate.operation === 'DELETE' && changes(candidate, entry),
    )
    return deleted ? { ...entry, withdrawn: true, dependencies: [] } : entry
  })
}

/**
 * The version a kept mapping carries once the queue has deleted the record. The
 * server's versions start at zero, and null is what some creations answer.
 */
const DELETED_VERSION = -1

/**
 * Restates a change in terms of what is stored now.
 *
 * The request was built from a screen, which may be older than the queue: the
 * record it shows as pending may have been created, updated or deleted since.
 * This runs on the stored vault, inside the write lock, and refuses what the
 * server could only refuse later.
 */
function asStored(vault: VaultPayload, request: QueueRequest): QueueRequest {
  if (request.operation === 'CREATE') return request
  let named = request
  // A row that existed only in the queue is listed under a negative id, which
  // is not a server id. Its own identity is found again from that number.
  if (named.serverId != null && named.serverId < 0) {
    const listId = named.serverId
    const known = [...vault.resourceMappings, ...vault.outbox].find(
      (candidate) =>
        candidate.resourceType === named.resourceType
        && localId(candidate.clientResourceId) === listId,
    )
    named = {
      ...named,
      clientResourceId: known?.clientResourceId ?? named.clientResourceId,
      serverId: undefined,
      baseVersion: null,
    }
  }

  // One record can be mapped twice: under the id it was created with and, once
  // edited as a server row, under its server id.
  const mappings = vault.resourceMappings.filter(
    (mapping) =>
      mapping.resourceType === named.resourceType
      && (mapping.clientResourceId === named.clientResourceId
        || mapping.serverId === named.serverId),
  )
  if (mappings.some((mapping) => mapping.serverVersion === DELETED_VERSION)) {
    reject('RECORD_UNAVAILABLE')
  }

  const serverId =
    named.serverId
    ?? mappings[0]?.serverId
    ?? vault.outbox.find((entry) => sameResource(entry, named) && entry.target.serverId != null)
      ?.target.serverId

  if (serverId == null) {
    const creations = vault.outbox.filter(
      (entry) => sameResource(entry, named) && entry.operation === 'CREATE',
    )
    if (creations.length === 0) reject('RECORD_UNAVAILABLE')
    if (creations.every((entry) => entry.status === 'CONFLICT' || entry.status === 'FAILED_PERMANENT')) {
      reject('CREATE_UNRESOLVED')
    }
    return named
  }

  // A change already waiting for this server record, under either identity, is
  // the one to fold into.
  const waiting = vault.outbox.filter(
    (entry) => entry.resourceType === named.resourceType && isCompactable(entry),
  )
  const sibling = waiting.some((entry) => sameResource(entry, named))
    ? undefined
    : waiting.find((entry) => entry.target.serverId === serverId)

  return {
    ...named,
    clientResourceId: sibling?.clientResourceId ?? named.clientResourceId,
    serverId,
    // A screen that only knew the client id never saw a server version.
    baseVersion:
      named.serverId != null
        ? named.baseVersion
        : Math.max(0, ...mappings.map((mapping) => mapping.serverVersion ?? 0)),
  }
}

/**
 * The client id of an option a price names that nothing here has or will create:
 * its creation was discarded, or the option was deleted.
 */
function lostOption(vault: VaultPayload, request: QueueRequest): string | undefined {
  if (request.resourceType !== 'PRICE_SNAPSHOT' || request.operation === 'DELETE') return
  const id = (request.payload.purchaseOption as ResourceRef | undefined)?.clientResourceId
  if (id === undefined) return
  const option: ResourceIdentity = { resourceType: 'PURCHASE_OPTION', clientResourceId: id }
  const mapping = vault.resourceMappings.find((candidate) => sameResource(candidate, option))
  if (mapping) return mapping.serverVersion === DELETED_VERSION ? id : undefined
  return vault.outbox.some((entry) => sameResource(entry, option)) ? undefined : id
}

/**
 * Folds a new change into the queue.
 *
 * Compaction is not an optimization here — it is what keeps the queue honest.
 * A user who creates a transaction offline, corrects it twice and then deletes
 * it has, in the end, done nothing; sending four mutations would make the
 * server briefly hold values the user already abandoned, and would produce four
 * chances to conflict where there should be none.
 *
 * The rules only ever fold operations on the *same* resource, and never touch
 * an entry the server may already have seen (see {@link mayBeOnServer}).
 *
 * `keepTypedPrices` is for a deletion that drops a queued option without the
 * person having asked about its prices: new observations on it are kept, the
 * sent and unanswered ones exactly as they were sent.
 */
export function queueMutation(
  vault: VaultPayload,
  asked: QueueRequest,
  now = new Date().toISOString(),
  keepTypedPrices = false,
): QueueResult {
  if (serializedSize(asked.payload) > OUTBOX_LIMITS.maxPayloadBytes) {
    reject('PAYLOAD_TOO_LARGE')
  }
  const request = asStored(vault, asked)

  const own = vault.outbox.filter(
    (entry) => sameResource(entry, request) && isCompactable(entry),
  )
  const identity = { ...request, target: { serverId: request.serverId } }
  const sent = vault.outbox.filter(
    (entry) => mayBeOnServer(entry) && sameRecord(entry, identity),
  )
  const pendingDelete = [...own, ...sent].find((entry) => entry.operation === 'DELETE')
  if (pendingDelete && request.operation !== 'DELETE') {
    // Editing something already queued for deletion is contradictory. Silently
    // dropping either side would lose an instruction the user gave, so the
    // conflict is surfaced instead.
    reject('DELETE_PENDING')
  }
  // Already asked for, and what was sent stands: nothing to add.
  if (pendingDelete && request.operation === 'DELETE' && sent.length > 0) {
    return { payload: vault, entry: pendingDelete, removed: [] }
  }

  const creation = [...own, ...sent].find((entry) => entry.operation === 'CREATE')
  let removed: string[]
  let rest: OutboxEntry[]
  let entry: OutboxEntry | null
  if (request.operation === 'DELETE' && creation) {
    ;({ rest, removed, entry } = withdraw(vault, creation, request.label, now, keepTypedPrices))
  } else {
    removed = own.map((candidate) => candidate.clientMutationId)
    entry = foldInto(own, request, now)
    // A form left open may still name an option that is gone by now.
    const lost = lostOption(vault, request)
    if (lost !== undefined) entry = untie(vault, entry, lost, now)
    rest = [...vault.outbox.filter((candidate) => !own.includes(candidate)), entry]
  }

  const active = rest.filter(isActive)
  if (active.length > OUTBOX_LIMITS.maxEntries) reject('QUEUE_FULL')
  if (serializedSize(rest) > OUTBOX_LIMITS.maxOutboxBytes) reject('QUEUE_TOO_LARGE')

  return {
    payload: { ...vault, outbox: rest },
    entry,
    removed: [...new Set(removed)],
  }
}

/**
 * Deletes a record whose creation is still queued, along with whatever was
 * queued under it.
 *
 * What the server never saw simply disappears. What it may hold stays, and a
 * deletion is queued behind it, children first.
 */
function withdraw(
  vault: VaultPayload,
  creation: OutboxEntry,
  label: string,
  now: string,
  keepTypedPrices: boolean,
): { rest: OutboxEntry[]; removed: string[]; entry: OutboxEntry | null } {
  const { outbox } = vault
  const under = collectDependents(outbox, creation.clientResourceId)
  // A typed price the server may hold is neither undone nor rewritten: it is
  // asked again as it was, and the option is deleted after its answer.
  const held = keepTypedPrices ? unansweredPrices(outbox, creation) : []
  const isHeld = (entry: OutboxEntry) => held.some((price) => sameResource(price, entry))
  const untied = [
    ...tiedPrices(outbox, creation, keepTypedPrices),
    // Edits waiting behind such a price were never sent: untied like the others.
    ...outbox.filter(
      (entry) =>
        under.has(entry.clientMutationId)
        && entry.operation === 'UPDATE'
        && isHeld(entry)
        && !mayBeOnServer(entry),
    ),
  ]
  // The records that exist because of the creation: all their changes go.
  const family = [
    ...outbox.filter(
      (entry) =>
        under.has(entry.clientMutationId)
        && !isHeld(entry)
        && !updatesOtherRecord(outbox, under, entry),
    ),
    creation,
  ]
  // Every queued change of those records, not only the ones that name a parent.
  const gone = outbox.filter(
    (entry) =>
      !mayBeOnServer(entry)
      && !untied.includes(entry)
      && (under.has(entry.clientMutationId)
        || family.some((member) => sameResource(member, entry) && isCompactable(entry))),
  )
  let rest = outbox
    .filter((entry) => !gone.includes(entry))
    .map((entry) =>
      untied.includes(entry) ? untie(vault, entry, creation.clientResourceId, now) : entry,
    )

  const depth = (entry: OutboxEntry) => collectDependents(outbox, entry.clientResourceId).size
  const createdSomewhere = family
    .filter((entry) => entry.operation === 'CREATE' && mayBeOnServer(entry))
    .sort((left, right) => depth(left) - depth(right))
  let own: OutboxEntry | null = null
  createdSomewhere.forEach((created, index) => {
    const at = new Date(Date.parse(now) + index).toISOString()
    const deletion: OutboxEntry = {
      clientMutationId: newId(),
      resourceType: created.resourceType,
      operation: 'DELETE',
      target: { clientResourceId: created.clientResourceId },
      clientResourceId: created.clientResourceId,
      // Unknown until the creation is answered; nothing is sent before that.
      baseVersion: null,
      ...(created.baseCurrency ? { baseCurrency: created.baseCurrency } : {}),
      payload: {},
      dependencies: created.dependencies,
      status: 'PENDING',
      createdAt: at,
      updatedAt: at,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      conflict: null,
      label: sameResource(created, creation) ? label : created.label,
      notOnServer: true,
      undoesCreation: true,
    }
    if (sameResource(created, creation)) own = deletion
    rest = [...rest, deletion]
  })

  return { rest, removed: gone.map((entry) => entry.clientMutationId), entry: own }
}

/**
 * An UPDATE of a record that does not exist because of the dropped creation:
 * the server has it, or its own creation is queued and not under that one.
 */
function updatesOtherRecord(
  outbox: OutboxEntry[],
  under: Set<string>,
  entry: OutboxEntry,
): boolean {
  return entry.operation === 'UPDATE'
    && (entry.target.serverId != null
      || outbox.some(
        (own) =>
          own.operation === 'CREATE'
          && sameResource(own, entry)
          && !under.has(own.clientMutationId),
      ))
}

/**
 * Queued changes of prices that are only tied to an option being dropped: the
 * record stays, so its change does too. With `withNew`, a new observation on the
 * option also stays: the person typed its price. Never one the server may hold.
 */
export function tiedPrices(
  outbox: readonly OutboxEntry[],
  creation: OutboxEntry,
  withNew: boolean,
): OutboxEntry[] {
  if (creation.resourceType !== 'PURCHASE_OPTION') return []
  const all = [...outbox]
  const under = collectDependents(all, creation.clientResourceId)
  return all.filter(
    (entry) =>
      under.has(entry.clientMutationId)
      && entry.resourceType === 'PRICE_SNAPSHOT'
      && ((withNew && entry.operation === 'CREATE') || updatesOtherRecord(all, under, entry))
      && !mayBeOnServer(entry),
  )
}

/** New observations on a queued option, among the entries under it. */
function newPrices(outbox: readonly OutboxEntry[], creation: OutboxEntry): OutboxEntry[] {
  if (creation.resourceType !== 'PURCHASE_OPTION') return []
  const under = collectDependents([...outbox], creation.clientResourceId)
  return outbox.filter(
    (entry) =>
      under.has(entry.clientMutationId)
      && entry.resourceType === 'PRICE_SNAPSHOT'
      && entry.operation === 'CREATE',
  )
}

/**
 * New prices on a queued option that were sent and not answered: the server may
 * hold them. One the person has since deleted is not among them.
 */
export function unansweredPrices(
  outbox: readonly OutboxEntry[],
  creation: OutboxEntry,
): OutboxEntry[] {
  return newPrices(outbox, creation).filter(
    (price) =>
      mayBeOnServer(price)
      && !outbox.some((entry) => entry.operation === 'DELETE' && sameResource(entry, price)),
  )
}

/**
 * "Already exists", naming no record: it may be this very one, sent under
 * another mutation id by an older version.
 */
export function mayAlreadyExist(entry: OutboxEntry): boolean {
  return entry.conflict?.conflictType === 'RESOURCE_ALREADY_EXISTS'
    && entry.conflict.serverSnapshot == null
}

/** Whether the server certainly did not apply this change. */
function certainlyNotApplied(entry: OutboxEntry): boolean {
  // The two conflicts leave open that it was applied under a key used before.
  return !mayBeOnServer(entry)
    && entry.conflict?.conflictType !== 'IDEMPOTENCY_KEY_REUSED'
    && !mayAlreadyExist(entry)
}

/**
 * The edits and deletions waiting on a creation the server cannot have: they
 * leave with it when it is discarded.
 */
export function changesOfUnmade(
  outbox: readonly OutboxEntry[],
  creation: OutboxEntry,
): OutboxEntry[] {
  if (creation.operation !== 'CREATE' || !certainlyNotApplied(creation)) return []
  return outbox.filter((entry) => entry.operation !== 'CREATE' && sameRecord(entry, creation))
}

/**
 * Turns the sent new prices of an option the server never had into unsent ones,
 * blocked ones included: it cannot hold a price that names such an option, so
 * asking again under a new key records nothing twice. What waited behind one,
 * sent or not, becomes part of it, and one the person had deleted goes with its
 * deletion.
 */
function releaseSentPrices(
  vault: VaultPayload,
  creation: OutboxEntry,
  now: string,
): VaultPayload {
  return newPrices(vault.outbox, creation)
    .filter(
      (price) =>
        mayBeOnServer(price)
        || price.status === 'BLOCKED'
        || (isCompactable(price)
          && vault.outbox.some((entry) => entry !== price && sameResource(entry, price))),
    )
    .reduce((current, price) => {
      const behind = current.outbox.filter(
        (entry) => entry !== price && sameResource(entry, price),
      )
      const cancelled = behind.some((entry) => entry.operation === 'DELETE')
      const edit = behind.filter((entry) => entry.operation === 'UPDATE').at(-1)
      const { baseCurrency: _later, ...latest } = edit ?? price
      void _later
      const unsent: OutboxEntry = {
        ...latest,
        operation: 'CREATE',
        target: { clientResourceId: price.clientResourceId },
        baseVersion: null,
        ...(price.baseCurrency ? { baseCurrency: price.baseCurrency } : {}),
        createdAt: price.createdAt,
        updatedAt: now,
        status: 'PENDING',
        attemptCount: 0,
        nextAttemptAt: null,
        notOnServer: true,
      }
      const base = cancelled ? archive(current, price, 'DISCARDED', undefined, now) : current
      return {
        ...base,
        outbox: base.outbox.flatMap((entry) => {
          if (behind.includes(entry)) return []
          return entry === price ? [unsent] : [entry]
        }),
      }
    }, vault)
}

/**
 * Unties those changes once the creation has left the queue without reaching the
 * server. Everything else queued under it stays as it is.
 */
export function untieFrom(vault: VaultPayload, creation: OutboxEntry): VaultPayload {
  const now = new Date().toISOString()
  const released = certainlyNotApplied(creation)
    ? releaseSentPrices(vault, creation, now)
    : vault
  const tied = tiedPrices(released.outbox, creation, true)
  return {
    ...released,
    outbox: released.outbox.map((entry) =>
      tied.includes(entry) ? untie(released, entry, creation.clientResourceId, now) : entry,
    ),
  }
}

/**
 * Unties the prices still naming an option that is lost to them: one the queue
 * has deleted (`deleted` are those just answered, the mappings remember the
 * others), or, for a price in `unmet` (just answered that a dependency is
 * missing), one the queue no longer holds and never mapped, which nothing here
 * will create. Only a change the server certainly did not apply: it can then be
 * revised and sent again.
 */
export function untieLostOptions(
  vault: VaultPayload,
  deleted: readonly string[],
  unmet: ReadonlySet<string>,
  now: string,
): VaultPayload {
  const options = vault.resourceMappings.filter(
    (mapping) => mapping.resourceType === 'PURCHASE_OPTION',
  )
  const gone = new Set([
    ...deleted,
    ...options
      .filter((mapping) => mapping.serverVersion === DELETED_VERSION)
      .map((mapping) => mapping.clientResourceId),
  ])
  const known = new Set([
    ...options.map((mapping) => mapping.clientResourceId),
    ...vault.outbox
      .filter((entry) => entry.resourceType === 'PURCHASE_OPTION')
      .map((entry) => entry.clientResourceId),
  ])
  return {
    ...vault,
    outbox: vault.outbox.map((entry) => {
      if (
        entry.resourceType !== 'PRICE_SNAPSHOT'
        || entry.operation === 'DELETE'
        || !certainlyNotApplied(entry)
      ) {
        return entry
      }
      const named = (entry.payload.purchaseOption as ResourceRef | undefined)?.clientResourceId
      const lost = entry.dependencies.find(
        (id) =>
          gone.has(id)
          || (id === named && !known.has(id) && unmet.has(entry.clientResourceId)),
      )
      return lost === undefined ? entry : untie(vault, entry, lost, now)
    }),
  }
}

/**
 * The option the server has a saved price on, read from the cached history of
 * the version being edited. Undefined when it has none, when that is not known,
 * or when the option is deleted or about to be.
 */
function savedOption(vault: VaultPayload, entry: OutboxEntry): number | undefined {
  const { serverId } = entry.target
  if (entry.operation !== 'UPDATE' || serverId == null) return undefined
  const row = vault.queries
    .filter(({ queryKey }) => queryKey[0] === 'wishlist' && queryKey[2] === 'price-history')
    .flatMap(({ data }) => {
      const rows = (data as { content?: unknown } | null | undefined)?.content
      return Array.isArray(rows)
        ? (rows as { id?: number; version?: number; purchaseOptionId?: number | null }[])
        : []
    })
    .find((candidate) => candidate.id === serverId && candidate.version === entry.baseVersion)
  const option = row?.purchaseOptionId
  if (option == null) return undefined
  const deleted =
    vault.outbox.some(
      (queued) =>
        queued.resourceType === 'PURCHASE_OPTION'
        && queued.operation === 'DELETE'
        && queued.target.serverId === option,
    )
    || vault.resourceMappings.some(
      (mapping) =>
        mapping.resourceType === 'PURCHASE_OPTION'
        && mapping.serverId === option
        && mapping.serverVersion === DELETED_VERSION,
    )
  return deleted ? undefined : option
}

/**
 * The same change without its link to a cancelled option, saying so on the
 * entry. An edit without a link clears it on the server, so a saved price keeps
 * the option it already had there.
 */
function untie(
  vault: VaultPayload,
  entry: OutboxEntry,
  optionId: string,
  now: string,
): OutboxEntry {
  const { purchaseOption: _cancelled, ...payload } = entry.payload
  void _cancelled
  // The API refuses to update a linked option when there is none.
  if (entry.operation === 'CREATE') delete payload.updateLinkedOption
  const saved = savedOption(vault, entry)
  return {
    ...entry,
    // A different request than the one it was: it gets its own key.
    clientMutationId: newId(),
    payload: saved === undefined ? payload : { ...payload, purchaseOption: { serverId: saved } },
    dependencies: entry.dependencies.filter((id) => id !== optionId),
    status: entry.status === 'BLOCKED' ? 'PENDING' : entry.status,
    updatedAt: now,
    notOnServer: true,
    lastError: {
      code: 'SYNC_LINK_REMOVED',
      detail:
        'A opção de compra ligada a esta observação foi cancelada. A alteração do preço '
        + (saved === undefined
          ? 'continua na fila, sem o vínculo com a opção: o registro ficará sem opção de compra.'
          : 'continua na fila, e o registro mantém a opção que já tinha.'),
    },
  }
}

/**
 * Whether two payload values ask for the same thing. Key order, a field absent
 * or null and a number written as text say nothing new, and neither does naming
 * by its client id a parent that an older queue named by its list number.
 */
function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true
  if (before == null || after == null) return before == null && after == null
  if (typeof before === 'object' && typeof after === 'object') {
    const left = before as Record<string, unknown>
    const right = after as Record<string, unknown>
    const named = right.clientResourceId
    if (typeof named === 'string' && left.serverId === localId(named)) return true
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .every((key) => sameValue(left[key], right[key]))
  }
  const numeric = typeof before === 'number' ? after : typeof after === 'number' ? before : null
  return typeof numeric === 'string' && numeric.trim() !== '' && Number(before) === Number(after)
}

/** Whether a revision asks for something else than the entry already did. */
function asksSomethingElse(entry: OutboxEntry, payload: Record<string, unknown>): boolean {
  // The edit form never offers the account: it only takes back a move to one of
  // another currency, which nobody typed.
  const compared = entry.resourceType === 'TRANSACTION'
    ? { ...payload, accountId: entry.payload.accountId }
    : payload
  return !sameValue(entry.payload, compared)
}

/**
 * The queue after "Editar e tentar de novo" on one of its entries.
 *
 * The revision is a different request: a new key, the version the server
 * reported and the currency its amounts were typed in.
 *
 * New values in an edit are also the last thing the person typed, so it goes
 * after the later changes of its record: from its old place it would be sent
 * first, and they would overwrite it. A creation stays ahead of its edits, and
 * a revision with nothing new keeps its place.
 */
export function reviseQueued(
  outbox: readonly OutboxEntry[],
  entry: OutboxEntry,
  payload: Record<string, unknown>,
  currency: CurrencyCode | null,
  now = new Date().toISOString(),
): OutboxEntry[] {
  const { baseCurrency: _stale, ...rest } = entry
  void _stale
  const revised: OutboxEntry = {
    ...rest,
    ...(currency ? { baseCurrency: currency } : {}),
    clientMutationId: newId(),
    payload,
    baseVersion: entry.conflict?.serverVersion ?? entry.baseVersion,
    status: 'PENDING',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    notOnServer: true,
    updatedAt: now,
  }
  const later = entry.operation === 'UPDATE' && asksSomethingElse(entry, payload)
    ? outbox.slice(outbox.indexOf(entry) + 1).filter((other) => sameRecord(other, entry))
    : []
  const last = later.at(-1)
  if (!last) return outbox.map((other) => (other === entry ? revised : other))
  // The replay also orders by creation time, so the entry is as new as its place.
  const createdAt = new Date(
    Math.max(Date.parse(now), ...later.map((other) => Date.parse(other.createdAt) + 1)),
  ).toISOString()
  return outbox.flatMap((other) => {
    if (other === entry) return []
    return other === last ? [other, { ...revised, createdAt }] : [other]
  })
}

/**
 * Drops a queued change at the person's request, recording it.
 *
 * A change the server may hold is never claimed to be dropped. A creation gets
 * its deletion queued behind it; an edit or deletion cannot be taken back, so it
 * stays. Either way the entry says so.
 */
export function discardEntry(
  vault: VaultPayload,
  entry: OutboxEntry,
  outcome: 'DISCARDED' | 'KEPT_SERVER',
): VaultPayload {
  if (!mayBeOnServer(entry)) {
    // With no record there, the server would refuse whatever waits to change it.
    const dropped = changesOfUnmade(vault.outbox, entry).reduce(
      (current, later) => archive(current, later, 'DISCARDED'),
      archive(vault, entry, outcome),
    )
    return pruneMappings(entry.operation === 'CREATE' ? untieFrom(dropped, entry) : dropped)
  }
  const creation = entry.operation === 'CREATE'
  const next = creation
    ? queueMutation(vault, {
        resourceType: entry.resourceType,
        operation: 'DELETE',
        clientResourceId: entry.clientResourceId,
        baseVersion: null,
        payload: {},
        label: entry.label,
      }, undefined, true).payload
    : vault
  const explanation = {
    code: 'SYNC_SENT_UNANSWERED',
    detail: creation
      ? 'Esta criação já foi enviada e pode estar no servidor. Ela continua na fila para ser '
        + 'conferida, e o registro será excluído em seguida.'
      : 'Esta alteração já foi enviada e pode estar no servidor, por isso não pode ser '
        + 'descartada. Ela continua na fila até o servidor responder.',
  }
  return {
    ...next,
    outbox: next.outbox.map((candidate) =>
      candidate.clientMutationId === entry.clientMutationId
        ? { ...candidate, lastError: explanation }
        : candidate,
    ),
  }
}

/**
 * Takes an entry the server never answered off this device, at the person's
 * request, with what waits behind it: later changes of the record and, for a
 * creation, the records under it. Nothing is queued to undo anything, because
 * whether there is something to undo is unknown.
 */
export function removeUnanswered(vault: VaultPayload, entry: OutboxEntry): VaultPayload {
  const under = entry.operation === 'CREATE'
    ? collectDependents(vault.outbox, entry.clientResourceId)
    : new Set<string>()
  const roots = vault.outbox.flatMap((candidate, index) =>
    candidate.clientMutationId === entry.clientMutationId || under.has(candidate.clientMutationId)
      ? [{ candidate, index }]
      : [],
  )
  // Never-sent prices only tied to the creation stay, untied. A sent new one
  // goes too: the server may hold it, under an option it may also hold.
  const tied = entry.operation === 'CREATE' ? tiedPrices(vault.outbox, entry, true) : []
  const gone = vault.outbox.filter((candidate, index) =>
    !tied.includes(candidate) && roots.some((root) =>
      root.candidate === candidate
      // A record that is only tied to the creation keeps its other changes.
      || (index >= root.index
        && (root.candidate.clientMutationId === entry.clientMutationId
          || !updatesOtherRecord(vault.outbox, under, root.candidate))
        && sameRecord(root.candidate, candidate))),
  )
  const next = gone.reduce(
    (current, member) =>
      archive(current, member, mayBeOnServer(member) ? 'REMOVED_UNCONFIRMED' : 'DISCARDED'),
    vault,
  )
  return pruneMappings(entry.operation === 'CREATE' ? untieFrom(next, entry) : next)
}

/**
 * Produces the single entry that replaces everything previously queued for this
 * resource.
 *
 * The base version is deliberately taken from the *earliest* superseded update,
 * not the latest one. It records the state the user actually started from; a
 * later local edit never observed a new server version, so pretending it did
 * would silently claim agreement with a server change nobody saw.
 */
function foldInto(
  superseded: OutboxEntry[],
  request: QueueRequest,
  now: string,
): OutboxEntry {
  const create = superseded.find((entry) => entry.operation === 'CREATE')
  const earliest = superseded.at(0)
  const operation: SyncOperation = create ? 'CREATE' : request.operation
  const baseVersion = create ? null : (earliest?.baseVersion ?? request.baseVersion)
  // Same reasoning as the base version: the oldest entry recorded the currency
  // the user actually started from. If it observed none, a later edit must not
  // claim one on its behalf.
  const baseCurrency = earliest ? earliest.baseCurrency : request.baseCurrency
  const target: ResourceRef = create
    ? { clientResourceId: request.clientResourceId }
    : request.serverId != null
      ? { serverId: request.serverId }
      : { clientResourceId: request.clientResourceId }

  return {
    // A folded entry is a different request than the ones it replaces, so it
    // gets a new idempotency key. Reusing a superseded key would look, to the
    // server, like the same mutation arriving with different content.
    clientMutationId: newId(),
    resourceType: request.resourceType,
    operation,
    target,
    clientResourceId: request.clientResourceId,
    baseVersion,
    ...(baseCurrency ? { baseCurrency } : {}),
    payload: request.payload,
    dependencies: request.dependencies ?? earliest?.dependencies ?? [],
    status: 'PENDING',
    createdAt: earliest?.createdAt ?? now,
    updatedAt: now,
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: request.label,
    notOnServer: true,
  }
}

/** Every queued entry that (transitively) depends on a client resource id. */
export function collectDependents(
  entries: OutboxEntry[],
  clientResourceId: string,
): Set<string> {
  const doomedResources = new Set([clientResourceId])
  const doomedMutations = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const entry of entries) {
      if (doomedMutations.has(entry.clientMutationId)) continue
      const dependsOnDoomed = entry.dependencies.some((id) => doomedResources.has(id))
      if (!dependsOnDoomed) continue
      doomedMutations.add(entry.clientMutationId)
      if (!doomedResources.has(entry.clientResourceId)) {
        doomedResources.add(entry.clientResourceId)
      }
      changed = true
    }
  }
  return doomedMutations
}

export interface ReplayOrder {
  /** Entries that may be sent, parents before children. */
  ready: OutboxEntry[]
  /** Entries waiting on a parent that is itself still queued. */
  blocked: OutboxEntry[]
  /** Entries in a dependency cycle: unsendable forever without intervention. */
  cyclic: OutboxEntry[]
}

/**
 * Records changed although their creation is no longer queued and gave no
 * mapping: "already exists" took its place, so the server is taken to have them.
 */
function takenToExist(entries: OutboxEntry[]): string[] {
  return entries
    .filter(
      (entry) =>
        entry.operation !== 'CREATE'
        // A change waiting behind a queued creation has no version yet.
        && entry.baseVersion != null
        && entry.target.serverId == null
        && !entries.some((other) => other.operation === 'CREATE' && sameResource(other, entry)),
    )
    .map((entry) => entry.clientResourceId)
}

/**
 * Whether a sent price is asked again although the option it names will not be
 * sent ahead of it: that option is in a conflict which leaves open that the
 * server has it, or has left the queue with no answer about it. Holding the
 * price back would leave it unanswered for ever.
 */
function asksTheServer(price: OutboxEntry, optionId: string, entries: OutboxEntry[]): boolean {
  if (price.resourceType !== 'PRICE_SNAPSHOT' || !mayBeOnServer(price)) return false
  const named = price.payload.purchaseOption as ResourceRef | undefined
  if (named?.clientResourceId !== optionId) return false
  const option = entries.filter(
    (entry) => entry.resourceType === 'PURCHASE_OPTION' && entry.clientResourceId === optionId,
  )
  return option.length === 0
    || option.some(
      (entry) =>
        entry.operation === 'CREATE'
        && entry.status === 'CONFLICT'
        && !certainlyNotApplied(entry),
    )
}

/**
 * Orders the queue so a parent is never sent after its child.
 *
 * A dependency is satisfied when the parent has a server id (it was applied and
 * mapped) or when the parent is itself in this batch ahead of the child — the
 * server processes a batch in order, committing each mutation separately, so a
 * child can resolve a parent applied moments earlier in the same request.
 *
 * A cycle cannot resolve by waiting, so it is separated out rather than retried:
 * a queue that keeps re-sending an unsatisfiable batch is a retry storm with
 * extra steps.
 */
export function orderForReplay(
  entries: OutboxEntry[],
  mappings: ResourceMapping[],
): ReplayOrder {
  const mapped = new Set(mappings.map((mapping) => mapping.clientResourceId))
  // A change behind one the server may hold waits for its answer, which decides
  // what it has to say. It is neither blocked nor in a cycle.
  const candidates = entries.filter(
    (entry, index) => isSendable(entry) && !waitsForAnswer(entries, index),
  )
  const queuedResources = new Set(candidates.map((entry) => entry.clientResourceId))
  // Deleting a parent takes its children along, so it goes after them.
  const unsettled = entries.filter((entry) => isSendable(entry) || entry.status === 'SYNCING')
  const beforeItsChildren = (entry: OutboxEntry, ahead: OutboxEntry[]) =>
    entry.operation === 'DELETE'
    && unsettled.some(
      (child) => child.dependencies.includes(entry.clientResourceId) && !ahead.includes(child),
    )

  const ready: OutboxEntry[] = []
  const satisfied = new Set([...mapped, ...takenToExist(entries)])
  let remaining = [...candidates].sort((left, right) =>
    left.createdAt === right.createdAt
      ? left.clientMutationId.localeCompare(right.clientMutationId)
      : left.createdAt.localeCompare(right.createdAt),
  )

  let progressed = true
  while (progressed && remaining.length > 0) {
    progressed = false
    const next: OutboxEntry[] = []
    for (const entry of remaining) {
      const ok = entry.dependencies.every(
        (id) => satisfied.has(id) || asksTheServer(entry, id, entries),
      )
        && !beforeItsChildren(entry, ready)
      if (ok) {
        ready.push(entry)
        satisfied.add(entry.clientResourceId)
        progressed = true
      } else {
        next.push(entry)
      }
    }
    remaining = next
  }

  // Whatever is left either waits on a parent that is not queued at all
  // (blocked) or on one that transitively waits on it (a cycle).
  const blocked: OutboxEntry[] = []
  const cyclic: OutboxEntry[] = []
  for (const entry of remaining) {
    if (beforeItsChildren(entry, ready)) continue
    const waitsOnQueued = entry.dependencies.some(
      (id) => !satisfied.has(id) && queuedResources.has(id),
    )
    if (waitsOnQueued) {
      cyclic.push(entry)
    } else {
      blocked.push(entry)
    }
  }
  return { ready, blocked, cyclic }
}

/**
 * Rewrites an entry's target using what replay has learned.
 *
 * A resource created offline is addressed by its client id until the server
 * assigns one; afterwards the server id is used directly, which keeps later
 * mutations independent of the mapping surviving.
 */
export function resolveTarget(entry: OutboxEntry, mappings: ResourceMapping[]): ResourceRef {
  if (entry.operation === 'CREATE') {
    return { clientResourceId: entry.clientResourceId }
  }
  if (entry.target.serverId != null) {
    return { serverId: entry.target.serverId }
  }
  const mapping = mappings.find((candidate) => sameResource(candidate, entry))
  return mapping ? { serverId: mapping.serverId } : { clientResourceId: entry.clientResourceId }
}

/** Records a finished entry in the bounded local log and drops it from the queue. */
export function archive(
  vault: VaultPayload,
  entry: OutboxEntry,
  outcome: SyncHistoryEntry['outcome'],
  detail?: string,
  now = new Date().toISOString(),
): VaultPayload {
  const record: SyncHistoryEntry = {
    clientMutationId: entry.clientMutationId,
    resourceType: entry.resourceType,
    operation: entry.operation,
    label: entry.label,
    outcome,
    at: now,
    ...(detail ? { detail } : {}),
  }
  return {
    ...vault,
    outbox: vault.outbox.filter(
      (candidate) => candidate.clientMutationId !== entry.clientMutationId,
    ),
    // Newest first, hard-capped: the log is a courtesy, not an audit trail, and
    // the server holds the authoritative one.
    syncHistory: [record, ...vault.syncHistory].slice(0, OUTBOX_LIMITS.maxHistory),
  }
}

/** Adds or refreshes a mapping learned from an applied (or already applied) result. */
export function rememberMapping(
  vault: VaultPayload,
  mapping: ResourceMapping,
): VaultPayload {
  const others = vault.resourceMappings.filter(
    (candidate) => !sameResource(candidate, mapping),
  )
  return { ...vault, resourceMappings: [...others, mapping] }
}

/**
 * Records in the mappings what the server applied to one record.
 *
 * Every identity the record is mapped under follows it: a screen may still name
 * it by the first one. Versions only grow, and a deletion is final.
 */
export function recordApplied(
  vault: VaultPayload,
  applied: Pick<OutboxEntry, 'resourceType' | 'clientResourceId' | 'operation'>,
  serverId: number,
  version: number | null,
  at: string,
): VaultPayload {
  const same = vault.resourceMappings.filter(
    (mapping) =>
      mapping.resourceType === applied.resourceType
      && (mapping.serverId === serverId || mapping.clientResourceId === applied.clientResourceId),
  )
  const versions = [version, ...same.map((mapping) => mapping.serverVersion)].filter(
    (value): value is number => value != null,
  )
  const deleted = applied.operation === 'DELETE' || versions.includes(DELETED_VERSION)
  const serverVersion = deleted
    ? DELETED_VERSION
    : versions.length > 0
      ? Math.max(...versions)
      : null
  const identities = new Set([
    ...same.map((mapping) => mapping.clientResourceId),
    applied.clientResourceId,
  ])
  return [...identities].reduce(
    (next, clientResourceId) =>
      rememberMapping(next, {
        resourceType: applied.resourceType,
        clientResourceId,
        serverId,
        serverVersion,
        mappedAt: at,
      }),
    vault,
  )
}

/**
 * Keeps every mapping the queue refers to, and the newest of the others up to a
 * limit: a screen that has not caught up may still name a record by its client
 * id after nothing queued does.
 */
export function pruneMappings(vault: VaultPayload): VaultPayload {
  const referenced = new Set<string>()
  for (const entry of vault.outbox) {
    referenced.add(entry.clientResourceId)
    entry.dependencies.forEach((id) => referenced.add(id))
  }
  const settled = new Set(
    vault.resourceMappings
      .filter((mapping) => !referenced.has(mapping.clientResourceId))
      .reverse()
      .sort((left, right) => right.mappedAt.localeCompare(left.mappedAt))
      .slice(0, OUTBOX_LIMITS.maxSettledMappings),
  )
  return {
    ...vault,
    resourceMappings: vault.resourceMappings.filter(
      (mapping) => referenced.has(mapping.clientResourceId) || settled.has(mapping),
    ),
  }
}

export function activeEntries(vault: VaultPayload): OutboxEntry[] {
  return vault.outbox.filter(isActive)
}

export function countByStatus(vault: VaultPayload) {
  const entries = activeEntries(vault)
  return {
    total: entries.length,
    pending: entries.filter((entry) => entry.status === 'PENDING').length,
    blocked: entries.filter((entry) => entry.status === 'BLOCKED').length,
    syncing: entries.filter((entry) => entry.status === 'SYNCING').length,
    conflicts: entries.filter((entry) => entry.status === 'CONFLICT').length,
    retryable: entries.filter((entry) => entry.status === 'FAILED_RETRYABLE').length,
    permanent: entries.filter((entry) => entry.status === 'FAILED_PERMANENT').length,
  }
}

/** True when logging out or deleting the vault would destroy unsynced work. */
export function hasUnsyncedWork(vault: VaultPayload): boolean {
  return activeEntries(vault).length > 0
}
