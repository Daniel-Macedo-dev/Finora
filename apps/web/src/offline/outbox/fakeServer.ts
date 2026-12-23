/** A test double of the sync endpoint. Only tests import it. */

import type { SendBatch, WireResult } from './replay'
import type { ConflictType } from './types'

type Envelope = Parameters<SendBatch>[0][number]
type Ref = { serverId?: number; clientResourceId?: string } | undefined

interface Stored {
  id: number
  type: string
  own: string
  option: number | null
  basePrice: unknown
  /** Absent on a record a test put there: zero, as a new row. */
  version?: number
}

/**
 * The server as replay sees it: a mutation id it has applied answers the same
 * again, a client id names one record only, a reference to what it does not have
 * is a missing dependency, and deleting an option leaves its prices without one.
 */
export function fakeServer() {
  const receipts = new Map<string, { content: string; result: WireResult }>()
  const records: Stored[] = []
  let nextId = 100
  const server = {
    refusesOptions: false,
    /** Refuses a new price of 70, for a reason of the price's own. */
    refusesPrices: null as 'REJECTED' | ConflictType | null,
    /** Answers a new option with this conflict, naming no record. */
    optionConflict: null as ConflictType | null,
    /** Refuses for good whatever this says, unless it was applied before. */
    refuses: (() => false) as (envelope: Envelope) => boolean,
    records,
    of: (type: string) => records.filter((record) => record.type === type),
    send: (async (envelopes) => envelopes.map(apply)) as SendBatch,
  }

  const find = (type: string, ref: Ref) =>
    records.find((record) =>
      record.type === type && (record.id === ref?.serverId || record.own === ref?.clientResourceId))

  function apply(envelope: Envelope): WireResult {
    const { clientMutationId, resourceType, operation, target, payload } = envelope
    const answered = (status: WireResult['status'], resourceId: number | null = null) => ({
      clientMutationId,
      resourceType,
      operation,
      status,
      clientResourceId: target.clientResourceId ?? null,
      resourceId,
      version: status === 'APPLIED' && resourceType !== 'PRICE_SNAPSHOT' ? 0 : null,
      result: null,
      conflict: null,
      error: null,
    })
    const conflicted = (conflictType: ConflictType) => ({
      ...answered('CONFLICT'),
      conflict: {
        conflictType,
        localBaseVersion: null,
        serverVersion: null,
        serverSnapshot: null,
        resolutionOptions: ['DISCARD_LOCAL' as const],
        detail: 'Conflito.',
      },
    })
    const rejected = (code: string) => ({
      ...answered('REJECTED'),
      error: { code, detail: code },
    })
    const { baseVersion } = envelope
    // The envelope rules of the API's OfflineSyncService, checked before the receipt.
    if (operation === 'CREATE') {
      if (baseVersion != null) return rejected('SYNC_CREATE_WITH_BASE_VERSION')
    } else if (baseVersion == null) {
      return rejected('SYNC_BASE_VERSION_REQUIRED')
    } else if (baseVersion < 0) {
      return rejected('SYNC_BASE_VERSION_INVALID')
    }
    const content = JSON.stringify([resourceType, operation, payload, baseVersion ?? null])
    const receipt = receipts.get(clientMutationId)
    if (receipt) {
      return receipt.content === content
        ? { ...receipt.result, status: 'ALREADY_APPLIED' as const }
        : conflicted('IDEMPOTENCY_KEY_REUSED')
    }
    if (server.refuses(envelope)) return answered('REJECTED')
    if (resourceType === 'PURCHASE_OPTION' && operation === 'CREATE') {
      if (server.refusesOptions) return answered('REJECTED')
      if (server.optionConflict) return conflicted(server.optionConflict)
    }
    if (resourceType === 'PRICE_SNAPSHOT' && operation === 'CREATE' && payload.basePrice === 70) {
      if (server.refusesPrices === 'REJECTED') return answered('REJECTED')
      if (server.refusesPrices) return conflicted(server.refusesPrices)
    }
    // As the API's handlers: the record and its version first, then what it
    // names. Only a creation is attached to an item.
    let record = operation === 'CREATE' ? undefined : find(resourceType, target)
    if (operation !== 'CREATE') {
      if (!record) return conflicted('REMOTE_DELETED')
      if (baseVersion !== (record.version ?? 0)) {
        const stale = conflicted('VERSION_MISMATCH')
        return { ...stale, conflict: { ...stale.conflict, serverVersion: record.version ?? 0 } }
      }
    }
    // A parent named by client id may still arrive; one named by server id is gone.
    const missing = (ref: Ref) =>
      ref?.clientResourceId
        ? answered('DEPENDENCY_MISSING')
        : rejected('SYNC_DEPENDENCY_NOT_FOUND')
    const item = payload.item as Ref
    const option = payload.purchaseOption as Ref
    if (operation === 'CREATE' && item?.clientResourceId && !find('WISHLIST_ITEM', item)) {
      return missing(item)
    }
    if (option && !find('PURCHASE_OPTION', option)) return missing(option)
    const linked = option ? find('PURCHASE_OPTION', option)!.id : null

    if (operation === 'CREATE') {
      const own = target.clientResourceId!
      if (records.some((other) => other.type === resourceType && other.own === own)) {
        return conflicted('RESOURCE_ALREADY_EXISTS')
      }
      nextId += 1
      record = { id: nextId, type: resourceType, own, option: linked, basePrice: payload.basePrice }
      records.push(record)
    } else if (operation === 'UPDATE') {
      Object.assign(record!, {
        option: linked,
        basePrice: payload.basePrice,
        version: (record!.version ?? 0) + 1,
      })
    } else {
      records.splice(records.indexOf(record!), 1)
      for (const other of records) if (other.option === record!.id) other.option = null
    }
    const result = {
      ...answered('APPLIED', record!.id),
      ...(operation === 'UPDATE' ? { version: record!.version! } : {}),
      ...(operation === 'DELETE' ? { version: null } : {}),
    }
    receipts.set(clientMutationId, { content, result })
    return result
  }
  return server
}

export type FakeServer = ReturnType<typeof fakeServer>
