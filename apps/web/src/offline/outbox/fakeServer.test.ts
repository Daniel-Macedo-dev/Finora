import { describe, expect, it } from 'vitest'
import { fakeServer } from './fakeServer'
import type { WireEnvelope } from './replay'

/** The order in which the fake refuses is the API's: a test relies on the answer. */

const update = (change: Partial<WireEnvelope> = {}): WireEnvelope => ({
  clientMutationId: 'mutation-1',
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'UPDATE',
  target: { serverId: 9 },
  baseVersion: 1,
  payload: { item: { serverId: 3 }, purchaseOption: { clientResourceId: 'gone' }, basePrice: 2 },
  ...change,
})

async function answer(envelope: WireEnvelope) {
  const server = fakeServer()
  server.records.push(
    { id: 9, type: 'PRICE_SNAPSHOT', own: '9', option: null, basePrice: 1, version: 1 },
  )
  const [result] = await server.send([envelope])
  return result.conflict?.conflictType ?? result.error?.code ?? result.status
}

describe('the fake sync endpoint', () => {
  it.each<[string, Partial<WireEnvelope>, string]>([
    ['a stale version before a missing option', { baseVersion: 0 }, 'VERSION_MISMATCH'],
    ['a missing record before a missing option', { target: { serverId: 8 } }, 'REMOTE_DELETED'],
    ['a negative version before anything else', { baseVersion: -1 }, 'SYNC_BASE_VERSION_INVALID'],
    ['the option once the version is current', {}, 'DEPENDENCY_MISSING'],
    [
      'a missing option named by server id as a refusal',
      { payload: { purchaseOption: { serverId: 77 }, basePrice: 2 } },
      'SYNC_DEPENDENCY_NOT_FOUND',
    ],
    [
      'nothing about the item of an edit',
      { payload: { item: { clientResourceId: 'gone' }, basePrice: 2 } },
      'APPLIED',
    ],
  ])('answers %s', async (_what, change, expected) => {
    expect(await answer(update(change))).toBe(expected)
  })
})
