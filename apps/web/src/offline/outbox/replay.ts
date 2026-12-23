import { ApiError } from '../../lib/api'
import type { CurrencyCode } from '../../lib/money'
import type { VaultPayload } from '../vaultCrypto'
import {
  archive,
  collectDependents,
  mayAlreadyExist,
  mayBeOnServer,
  orderForReplay,
  pruneMappings,
  recordApplied,
  resolveTarget,
  sameRecord,
  sameResource,
  untieFrom,
  untieLostOptions,
} from './queue'
import {
  newId,
  type ConflictType,
  type OutboxConflict,
  type OutboxEntry,
  type ResolutionOption,
  type SyncOperation,
  type SyncResourceType,
} from './types'

/** How many mutations one request carries. The server caps this at 25. */
export const REPLAY_BATCH_SIZE = 20

/**
 * Retry policy for genuinely temporary failures.
 *
 * Only the network and the server's own 5xx qualify. A rejected payload or a
 * conflict would fail identically forever, so retrying it would be a loop that
 * burns battery and hides a decision the user has to make.
 */
export const RETRY_POLICY = {
  maxAttempts: 8,
  baseDelayMs: 2_000,
  maxDelayMs: 5 * 60_000,
  /** Spreads reconnect storms across tabs and devices. */
  jitterRatio: 0.2,
} as const

export interface WireEnvelope {
  clientMutationId: string
  resourceType: SyncResourceType
  operation: SyncOperation
  target: { serverId?: number; clientResourceId?: string }
  baseVersion?: number
  baseCurrency?: CurrencyCode
  payload: Record<string, unknown>
}

export interface WireResult {
  clientMutationId: string
  resourceType: SyncResourceType
  operation: SyncOperation
  status: 'APPLIED' | 'ALREADY_APPLIED' | 'CONFLICT' | 'REJECTED' | 'DEPENDENCY_MISSING'
  clientResourceId: string | null
  resourceId: number | null
  version: number | null
  result: Record<string, unknown> | null
  conflict: {
    conflictType: ConflictType
    localBaseVersion: number | null
    serverVersion: number | null
    serverSnapshot: Record<string, unknown> | null
    resolutionOptions: ResolutionOption[]
    detail: string
  } | null
  error: { code: string; detail: string; fieldErrors?: { field: string; message: string }[] } | null
}

/**
 * Sends one batch of the queue owned by `ownerUserId`. Rejecting means the
 * transport failed, not the mutations.
 */
export type SendBatch = (envelopes: WireEnvelope[], ownerUserId: number) => Promise<WireResult[]>

/** Whether the server refused the whole batch because another account is signed in. */
export function isQueueOwnerRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'SYNC_ACCOUNT_MISMATCH'
}

/**
 * Whether the server turned the batch away because nobody is signed in. It
 * answers that before applying any of it.
 */
export function isSessionEnd(error: unknown): boolean {
  return error instanceof ApiError && error.isUnauthenticated
}

export interface ReplayOutcome {
  payload: VaultPayload
  applied: number
  conflicts: number
  rejected: number
  /** Set when the transport itself failed and the batch must be retried. */
  transportError: string | null
  /** True when a batch was sent and there may be more waiting. */
  sent: boolean
  /** What the server now holds for each mutation it applied in this batch. */
  accepted: AcceptedMutation[]
  /** Mutation ids the server gave a result for; other verdicts were reached here. */
  answered: string[]
}

export interface AcceptedMutation {
  clientMutationId: string
  serverId: number | null
  version: number | null
}

export function backoffDelay(attemptCount: number, random = Math.random): number {
  const exponential = RETRY_POLICY.baseDelayMs * 2 ** Math.max(attemptCount - 1, 0)
  const capped = Math.min(exponential, RETRY_POLICY.maxDelayMs)
  const jitter = capped * RETRY_POLICY.jitterRatio * (random() * 2 - 1)
  return Math.max(RETRY_POLICY.baseDelayMs, Math.round(capped + jitter))
}

function toEnvelope(entry: OutboxEntry, vault: VaultPayload): WireEnvelope {
  const target = resolveTarget(entry, vault.resourceMappings)
  return {
    clientMutationId: entry.clientMutationId,
    resourceType: entry.resourceType,
    operation: entry.operation,
    target,
    ...(entry.baseVersion != null ? { baseVersion: entry.baseVersion } : {}),
    ...(entry.baseCurrency ? { baseCurrency: entry.baseCurrency } : {}),
    payload: entry.payload,
  }
}

function withEntry(
  vault: VaultPayload,
  clientMutationId: string,
  change: (entry: OutboxEntry) => OutboxEntry,
): VaultPayload {
  return {
    ...vault,
    outbox: vault.outbox.map((entry) =>
      entry.clientMutationId === clientMutationId ? change(entry) : entry,
    ),
  }
}

/** An entry about to be handed to the transport: the server may see it from now. */
function asSent(entry: OutboxEntry): OutboxEntry {
  const { notOnServer: _unsent, ...sent } = entry
  void _unsent
  return sent
}

/**
 * Marks the batch `replayOnce` would send next as possibly on the server. To be
 * stored before sending, so it survives the app closing and another tab keeps
 * it. Null when there is nothing to mark.
 */
export function claimBatch(vault: VaultPayload): VaultPayload | null {
  const unsent = new Set(
    vault.outbox.filter((entry) => entry.notOnServer).map((entry) => entry.clientMutationId),
  )
  // A mark can make a later change of the same record wait, so the marks are
  // redone until they match what is ready with them in place.
  let marks: string[] = []
  let outbox = vault.outbox
  const markSent = (ids: string[]) =>
    vault.outbox.map((entry) => (ids.includes(entry.clientMutationId) ? asSent(entry) : entry))
  // A damaged queue can go round the same sets for ever: then all of them are marked.
  const tried = new Set<string>()
  const everMarked = new Set<string>()
  for (;;) {
    const batch = orderForReplay(outbox, vault.resourceMappings)
      .ready.slice(0, REPLAY_BATCH_SIZE)
      .map((entry) => entry.clientMutationId)
      .filter((id) => unsent.has(id))
    if (batch.length === marks.length && batch.every((id) => marks.includes(id))) break
    const key = [...batch].sort().join()
    if (tried.has(key)) {
      marks = [...everMarked]
      outbox = markSent(marks)
      break
    }
    tried.add(key)
    batch.forEach((id) => everMarked.add(id))
    marks = batch
    outbox = markSent(marks)
  }
  return marks.length === 0 ? null : { ...vault, outbox }
}

/**
 * Takes back the marks of one claim, for a batch that did not leave or was
 * refused whole. `before` is what the claim was made on: an entry already marked
 * there may have been sent earlier and stays marked. What was queued behind a
 * released entry since then is folded into it, as if it had never been claimed.
 * Null when there is nothing to take back.
 */
export function releaseClaim(
  vault: VaultPayload,
  before: VaultPayload,
  now = new Date().toISOString(),
): VaultPayload | null {
  const known = new Set(before.outbox.map((entry) => entry.clientMutationId))
  let next = vault
  for (const { clientMutationId, notOnServer } of before.outbox) {
    if (!notOnServer) continue
    const entry = next.outbox.find((candidate) => candidate.clientMutationId === clientMutationId)
    if (!entry || entry.notOnServer) continue
    const released: OutboxEntry = { ...entry, notOnServer: true }
    next = withEntry(next, clientMutationId, () => released)
    const queuedSince = waitingBehind(next, released).some(
      (behind) => !known.has(behind.clientMutationId),
    )
    if (queuedSince) next = supersede(next, released, now)
  }
  // A creation cancelled during its send has now left the queue, so what names
  // it is untied. After the loop: a price must itself be released by then.
  for (const creation of before.outbox) {
    if (creation.operation !== 'CREATE' || !creation.notOnServer) continue
    if (!next.outbox.some((entry) => sameResource(entry, creation))) {
      next = untieFrom(next, creation)
    }
  }
  return next === vault ? null : pruneMappings(next)
}

/**
 * Selects and sends one bounded batch, then folds the results back in.
 *
 * Nothing here decides *when* to run — that is the engine's job. This function
 * is deliberately a pure-ish step so the interesting behaviour (what a lost
 * response does, what a conflict does, what a dependency does) can be tested
 * without a browser, a timer or a network.
 */
export async function replayOnce(
  vault: VaultPayload,
  send: SendBatch,
  now = () => new Date().toISOString(),
): Promise<ReplayOutcome> {
  let next = vault
  const order = orderForReplay(next.outbox, next.resourceMappings)

  // A cycle cannot be waited out; it needs the user to discard something.
  for (const entry of order.cyclic) {
    next = withEntry(next, entry.clientMutationId, (current) => ({
      ...current,
      status: 'FAILED_PERMANENT',
      updatedAt: now(),
      lastError: {
        code: 'SYNC_DEPENDENCY_CYCLE',
        detail:
          'Estas alterações dependem umas das outras e não podem ser enviadas. '
          + 'Descarte uma delas para continuar.',
      },
    }))
  }
  for (const entry of order.blocked) {
    next = withEntry(next, entry.clientMutationId, (current) => ({
      ...current,
      status: 'BLOCKED',
      updatedAt: now(),
    }))
  }

  const batch = order.ready.slice(0, REPLAY_BATCH_SIZE)
  if (batch.length === 0) {
    return {
      payload: next,
      applied: 0,
      conflicts: 0,
      rejected: 0,
      transportError: null,
      sent: false,
      accepted: [],
      answered: [],
    }
  }

  const envelopes = batch.map((entry) => toEnvelope(entry, next))
  for (const entry of batch) {
    next = withEntry(next, entry.clientMutationId, (current) => ({
      ...asSent(current),
      status: 'SYNCING',
      updatedAt: now(),
    }))
  }

  let results: WireResult[]
  try {
    results = await send(envelopes, vault.owner.id)
  } catch (error) {
    // Refused for whose it is, or for having no session: nothing was tried, so no
    // attempt is recorded.
    if (isQueueOwnerRefusal(error) || isSessionEnd(error)) throw error
    // The batch may or may not have been applied — that is precisely the
    // ambiguity receipts exist for. Marking these failed would be a guess;
    // marking them retryable lets the same mutation ids ask the server.
    const detail = error instanceof Error ? error.message : 'O Finora não respondeu durante a sincronização.'
    for (const entry of batch) {
      next = withEntry(next, entry.clientMutationId, (current) =>
        scheduleRetry(current, detail, now()),
      )
    }
    return {
      payload: next,
      applied: 0,
      conflicts: 0,
      rejected: 0,
      transportError: detail,
      sent: true,
      accepted: [],
      answered: [],
    }
  }

  let applied = 0
  let conflicts = 0
  let rejected = 0
  const accepted: AcceptedMutation[] = []
  const byId = new Map(results.map((result) => [result.clientMutationId, result]))

  for (const entry of batch) {
    const result = byId.get(entry.clientMutationId)
    if (!result) {
      // The server answers every input; a gap is a protocol violation, not a
      // reason to assume success.
      next = withEntry(next, entry.clientMutationId, (current) =>
        scheduleRetry(current, 'O Finora não respondeu a esta operação.', now()),
      )
      continue
    }

    // A deletion of what the server no longer has: what was asked for is done.
    const alreadyGone =
      entry.operation === 'DELETE' && result.conflict?.conflictType === 'REMOTE_DELETED'
    if (result.status === 'APPLIED' || result.status === 'ALREADY_APPLIED' || alreadyGone) {
      applied += 1
      const serverId =
        result.resourceId
        ?? (alreadyGone ? (resolveTarget(entry, next.resourceMappings).serverId ?? null) : null)
      accepted.push({
        clientMutationId: entry.clientMutationId,
        serverId,
        version: result.version,
      })
      if (serverId != null) {
        next = recordApplied(next, entry, serverId, result.version, now())
      }
      const current = next.outbox.find(
        (candidate) => candidate.clientMutationId === entry.clientMutationId,
      )
      if (current) next = archive(next, current, 'APPLIED')
      continue
    }

    if (result.status === 'CONFLICT') {
      conflicts += 1
      next = withEntry(next, entry.clientMutationId, (current) => ({
        ...current,
        status: 'CONFLICT',
        updatedAt: now(),
        conflict: toConflict(result),
        lastError: null,
      }))
      continue
    }

    if (result.status === 'DEPENDENCY_MISSING') {
      next = withEntry(next, entry.clientMutationId, (current) => ({
        ...current,
        status: 'BLOCKED',
        updatedAt: now(),
        lastError: result.error
          ? { code: result.error.code, detail: result.error.detail }
          : null,
      }))
      continue
    }

    rejected += 1
    next = withEntry(next, entry.clientMutationId, (current) => ({
      ...current,
      status: 'FAILED_PERMANENT',
      updatedAt: now(),
      attemptCount: current.attemptCount + 1,
      nextAttemptAt: null,
      lastError: result.error
        ? {
            code: result.error.code,
            detail: result.error.detail,
            ...(result.error.fieldErrors ? { fieldErrors: result.error.fieldErrors } : {}),
          }
        : { code: 'SYNC_REJECTED', detail: 'O Finora recusou esta alteração.' },
    }))
  }

  next = {
    ...next,
    syncPreferences: { ...next.syncPreferences, lastSyncAt: now() },
  }
  return {
    payload: next,
    applied,
    conflicts,
    rejected,
    transportError: null,
    sent: true,
    accepted,
    answered: [...byId.keys()],
  }
}

/** The changes of the same record still waiting behind a sent entry. */
function waitingBehind(vault: VaultPayload, sent: OutboxEntry): OutboxEntry[] {
  return vault.outbox.filter(
    (entry) =>
      entry.clientMutationId !== sent.clientMutationId
      // A change with no base version cannot have been applied by anyone.
      && (entry.notOnServer || entry.baseVersion == null)
      && (entry.status === 'PENDING'
        || entry.status === 'BLOCKED'
        || entry.status === 'FAILED_RETRYABLE')
      && sameRecord(entry, sent),
  )
}

/**
 * The server answered and did not apply what was sent, so what waited behind it
 * takes its place, as if the two had been folded before sending.
 */
function supersede(
  vault: VaultPayload,
  refused: OutboxEntry,
  now: string,
): VaultPayload {
  const behind = waitingBehind(vault, refused)
  if (behind.length === 0) return vault
  // A creation that may be on the server after all: the later change still applies.
  const mayExist = refused.operation === 'CREATE' && mayAlreadyExist(refused)
  const creation = refused.operation === 'CREATE' && !mayExist
  const cancels = creation && behind.some((entry) => entry.operation === 'DELETE')
  const next = archive(vault, refused, 'DISCARDED', undefined, now)
  return {
    ...next,
    // Only a cancelled creation is something the person asked to drop.
    syncHistory: cancels ? next.syncHistory : vault.syncHistory,
    outbox: next.outbox.flatMap((entry): OutboxEntry[] => {
      if (!behind.includes(entry)) return [entry]
      if (cancels) return []
      if (creation) {
        return [{
          ...entry,
          operation: 'CREATE',
          target: { clientResourceId: entry.clientResourceId },
          baseVersion: null,
          // As when folding: the currency the person started from stands, so a
          // base changed since is still refused and left for them to decide.
          baseCurrency: refused.baseCurrency,
          // Its own dependencies stand: they are what its payload names now,
          // and it may name an option the refused one did not.
          createdAt: refused.createdAt,
        }]
      }
      return [{
        ...entry,
        baseVersion: mayExist ? 0 : refused.baseVersion,
        baseCurrency: refused.baseCurrency,
      }]
    }),
  }
}

/** Addresses what waited behind an applied change to what the server now holds. */
function rebase(entry: OutboxEntry, serverId: number, version: number | null): OutboxEntry {
  return {
    ...entry,
    operation: entry.operation === 'CREATE' ? 'UPDATE' : entry.operation,
    target: { serverId },
    baseVersion: version ?? entry.baseVersion ?? 0,
  }
}

/**
 * Folds the results of one batch into the queue as it is now.
 *
 * A send takes long enough for the person, or another tab, to change the queue.
 * So the payload the batch was taken from (`sent`) is never written back: only
 * what this round changed is carried over to `current`, by mutation id. An entry
 * changed during the send only takes an answer from the server: a failed send
 * and the verdicts reached here were about what it was before.
 *
 * What waits behind an answered entry follows from the answer. An entry that
 * left the queue meanwhile stays gone, but if the server applied it that is a
 * fact to record, and what replaced it has to follow from it.
 */
export function mergeReplay(
  current: VaultPayload,
  sent: VaultPayload,
  outcome: ReplayOutcome,
  now = new Date().toISOString(),
): VaultPayload {
  const results = new Map(outcome.payload.outbox.map((entry) => [entry.clientMutationId, entry]))
  const accepted = new Map(outcome.accepted.map((item) => [item.clientMutationId, item]))
  const known = new Set(sent.outbox.map((entry) => entry.clientMutationId))
  const answered = new Set(outcome.answered)
  const deletions: OutboxEntry[] = []
  let next = current

  for (const before of sent.outbox) {
    const id = before.clientMutationId
    const present = next.outbox.find((entry) => entry.clientMutationId === id)
    const applied = accepted.get(id)

    if (!applied) {
      const after = results.get(id)
      if (!present || !after || after === before) continue
      // By content: `current` is read from storage again, in other objects.
      const changedMeanwhile = JSON.stringify(present) !== JSON.stringify(before)
      if (changedMeanwhile && !answered.has(id)) continue
      next = withEntry(next, id, () => after)
      // An answer that applied nothing: conflict, refusal or missing parent.
      if (answered.has(id)) next = supersede(next, after, now)
      continue
    }

    const { serverId, version } = applied
    if (serverId != null) next = recordApplied(next, before, serverId, version, now)
    // Any earlier record says the change was dropped here; the server has it.
    const recorded = next.syncHistory.some((record) => record.clientMutationId === id)
    next = archive(
      { ...next, syncHistory: next.syncHistory.filter((record) => record.clientMutationId !== id) },
      present ?? before,
      'APPLIED',
      undefined,
      now,
    )

    if (present) {
      const applied = { ...before, target: serverId != null ? { serverId } : before.target }
      const behind = waitingBehind(next, applied)
      next = {
        ...next,
        outbox: next.outbox.flatMap((entry) => {
          if (!behind.includes(entry)) return [entry]
          // What was asked a second time is already done.
          if (before.operation === 'DELETE' && entry.operation === 'DELETE') return []
          return serverId != null ? [rebase(entry, serverId, version)] : [entry]
        }),
      }
      continue
    }
    // Gone with no record: the entry was folded into a newer one, or cancelled.
    if (recorded) continue
    const isFold = (entry: OutboxEntry) =>
      sameResource(entry, before) && !known.has(entry.clientMutationId)

    if (before.operation === 'DELETE') {
      next = {
        ...next,
        outbox: next.outbox.filter((entry) => !(isFold(entry) && entry.operation === 'DELETE')),
      }
    } else if (serverId != null) {
      if (next.outbox.some(isFold)) {
        next = {
          ...next,
          outbox: next.outbox.map((entry) =>
            isFold(entry) ? rebase(entry, serverId, version) : entry,
          ),
        }
      } else if (before.operation === 'CREATE') {
        // Created on the server although the person has since deleted it.
        deletions.push({
          ...before,
          clientMutationId: newId(),
          operation: 'DELETE',
          target: { serverId },
          baseVersion: version ?? 0,
          payload: {},
          dependencies: [],
          status: 'PENDING',
          updatedAt: now,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          conflict: null,
          notOnServer: true,
          undoesCreation: true,
        })
      }
    }
  }

  // A creation cancelled during its send and then refused has just left the
  // queue: a price sent with it or before it, and so still tied, is untied.
  for (const before of sent.outbox) {
    const id = before.clientMutationId
    if (before.operation !== 'CREATE' || !answered.has(id) || accepted.has(id)) continue
    if (!next.outbox.some((entry) => sameResource(entry, before))) {
      // With the answer on it: what was sent says nothing of what was refused.
      next = untieFrom(next, results.get(id) ?? before)
    }
  }

  // A price answered without being applied, in this batch or an earlier one,
  // stops naming an option whose deletion has now been applied, or one that
  // nothing is left to create.
  const unmet = new Set(
    sent.outbox
      .filter(
        (before) =>
          answered.has(before.clientMutationId)
          && results.get(before.clientMutationId)?.status === 'BLOCKED',
      )
      .map((before) => before.clientResourceId),
  )
  const deletedOptions = sent.outbox
    .filter(
      (before) =>
        before.resourceType === 'PURCHASE_OPTION'
        && before.operation === 'DELETE'
        // Also one answered "no longer there", which leaves no mapping.
        && accepted.has(before.clientMutationId),
    )
    .map((before) => before.clientResourceId)
  next = untieLostOptions(next, deletedOptions, unmet, now)

  // Children are deleted before their parents. A parent has every dependent of
  // its child, and the child too, so the fewer dependents go first. They are
  // counted over what was sent: a link need not be among the deletions.
  const dependents = (entry: OutboxEntry) =>
    collectDependents(sent.outbox, entry.clientResourceId).size
  const queuedAt = Date.parse(now)
  const ordered = deletions
    .sort((left, right) => dependents(left) - dependents(right))
    .map((entry, index) => ({ ...entry, createdAt: new Date(queuedAt + index).toISOString() }))

  const { lastSyncAt } = outcome.payload.syncPreferences
  return {
    ...next,
    outbox: [...next.outbox, ...ordered],
    syncPreferences:
      lastSyncAt === sent.syncPreferences.lastSyncAt
        ? next.syncPreferences
        : { ...next.syncPreferences, lastSyncAt },
  }
}

function toConflict(result: WireResult): OutboxConflict | null {
  if (!result.conflict) return null
  return {
    conflictType: result.conflict.conflictType,
    localBaseVersion: result.conflict.localBaseVersion,
    serverVersion: result.conflict.serverVersion,
    serverSnapshot: result.conflict.serverSnapshot,
    resolutionOptions: result.conflict.resolutionOptions,
    detail: result.conflict.detail,
  }
}

/**
 * Schedules the next automatic attempt, or stops asking.
 *
 * After the cap the entry stays retryable but stops scheduling itself: the user
 * can still press "sync now", but the app will not keep hammering a server or a
 * connection that has failed eight times.
 */
function scheduleRetry(entry: OutboxEntry, detail: string, at: string): OutboxEntry {
  const attemptCount = entry.attemptCount + 1
  const exhausted = attemptCount >= RETRY_POLICY.maxAttempts
  return {
    ...entry,
    status: 'FAILED_RETRYABLE',
    updatedAt: at,
    attemptCount,
    nextAttemptAt: exhausted
      ? null
      : new Date(Date.now() + backoffDelay(attemptCount)).toISOString(),
    lastError: { code: exhausted ? 'SYNC_RETRIES_EXHAUSTED' : 'SYNC_TRANSPORT_FAILED', detail },
  }
}

/**
 * True when the app has stopped asking about an entry that was never answered.
 * Only then may the person take it off the device.
 */
export function retriesExhausted(entry: OutboxEntry): boolean {
  return entry.status === 'FAILED_RETRYABLE'
    && entry.attemptCount >= RETRY_POLICY.maxAttempts
    && mayBeOnServer(entry)
}

/** True when an entry is due for another automatic attempt. */
export function isDue(entry: OutboxEntry, at = Date.now()): boolean {
  if (entry.waiting) return false
  if (entry.status === 'PENDING') return true
  if (entry.status !== 'FAILED_RETRYABLE') return false
  return entry.nextAttemptAt != null && Date.parse(entry.nextAttemptAt) <= at
}
