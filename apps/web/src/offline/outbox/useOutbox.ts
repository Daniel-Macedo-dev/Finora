import { useQueryClient } from '@tanstack/react-query'
import { isDesktopApp } from '../../lib/desktop'
import { useOptionalVault } from '../VaultProvider'
import { localId } from './projection'
import { observedBaseCurrency, type QueueRequest } from './queue'
import { newId, type OutboxEntry, type ResourceMapping, type SyncResourceType } from './types'

/** What a domain hook gets back instead of a server response while offline. */
export interface QueuedMutation {
  queued: true
  clientResourceId: string
  clientMutationId: string | null
}

export function isQueued(value: unknown): value is QueuedMutation {
  return !!value && typeof value === 'object' && (value as QueuedMutation).queued === true
}

/** A change that would have to name a row only the queue knows. */
export class LocalRecordError extends Error {
  constructor() {
    super(
      'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.',
    )
    this.name = 'LocalRecordError'
  }
}

/** Rows that exist only in the queue are listed under a negative id. */
export function isLocalId(id: number | null | undefined): boolean {
  return id != null && id < 0
}

/**
 * A local id never goes to the API, in a URL or in a body: the server has not
 * named that row. Every hook calls this with the ids it is about to send.
 * Nothing is queued in its place, since a queue filled while online would wait
 * for a send nobody asked for.
 */
export function assertServerIds(...ids: (number | null | undefined)[]): void {
  if (ids.some(isLocalId)) throw new LocalRecordError()
}

/**
 * The server id a negative local id turned into, once replay assigned one.
 *
 * Without this, someone sitting on a locally created item's page when it
 * synchronizes would be left addressing an id that stopped meaning anything.
 */
export function mappedServerId(
  mappings: readonly ResourceMapping[],
  id: number,
  resourceType: SyncResourceType = 'WISHLIST_ITEM',
): number | null {
  if (id >= 0) return null
  const mapping = mappings.find(
    (candidate) =>
      candidate.resourceType === resourceType
      && localId(candidate.clientResourceId) === id,
  )
  return mapping?.serverId ?? null
}

/**
 * The id to send for a row a form or a confirmation still knows by its local
 * number: the server's, when the queue was sent while it was open. An unknown
 * one stays local, and is refused.
 */
export function useSentId() {
  const mappings = useOptionalVault()?.mappings
  return (resourceType: SyncResourceType, id: number) =>
    mappedServerId(mappings ?? [], id, resourceType) ?? id
}

/** How a queued payload names a parent: exactly one of the two. */
export interface ParentRef {
  serverId?: number
  clientResourceId?: string
}

/** A record created offline, whether its creation is still queued or already sent. */
type KnownResource = Pick<OutboxEntry, 'resourceType' | 'clientResourceId'>

export function knownResources(
  vault: { entries?: readonly OutboxEntry[]; mappings?: readonly ResourceMapping[] } | null,
): KnownResource[] {
  return [
    ...(vault?.entries ?? []).filter((entry) => entry.operation === 'CREATE'),
    ...(vault?.mappings ?? []),
  ]
}

/** The client id behind a local list number, if such a record is known. */
export function findClientId(
  id: number,
  resourceType: SyncResourceType,
  known: readonly KnownResource[],
): string | undefined {
  return known.find(
    (candidate) =>
      candidate.resourceType === resourceType && localId(candidate.clientResourceId) === id,
  )?.clientResourceId
}

/**
 * Names a parent for the queue: a server id as it is, a local number by the
 * client id it stands for. A local number nothing answers to is refused: the
 * change must not be queued without the parent, or with a number for it.
 */
export function parentRef(
  id: number,
  resourceType: SyncResourceType,
  known: readonly KnownResource[],
): ParentRef {
  if (!isLocalId(id)) return { serverId: id }
  const clientResourceId = findClientId(id, resourceType, known)
  if (!clientResourceId) throw new LocalRecordError()
  return { clientResourceId }
}

/**
 * The same rule for a query: under a local id it fails instead of fetching, and
 * is not retried, so the screen does not sit loading on an answer known already.
 */
export function serverRead<T>(ids: number[], read: () => Promise<T>) {
  return {
    queryFn: async () => {
      assertServerIds(...ids)
      return read()
    },
    ...(ids.some(isLocalId) ? { retry: false } : {}),
  }
}

/**
 * The seam between a domain mutation hook and the encrypted queue.
 *
 * Deliberately opt-in per hook rather than built into the API client. If the
 * client queued every unsafe request automatically, enabling offline mode would
 * silently enable it for statement imports, invoice payments and recurring
 * reversals too — workflows whose correctness depends on server state at the
 * moment they run. The allowlist has to be a decision someone made per hook,
 * and the client's blanket refusal stays as the backstop for everything else.
 */
export function useOfflineOutbox() {
  const vault = useOptionalVault()
  const queryClient = useQueryClient()
  // The Windows app never queues: every save goes to the API and fails if it
  // does not answer.
  const enabled = !isDesktopApp() && vault?.state === 'UNLOCKED_OFFLINE'

  return {
    /** True only on the web, while offline with the vault unlocked. */
    enabled,
    /** Fresh identity for a resource being created offline. */
    newResourceId: newId,
    /**
     * The client resource id behind a row that exists only in the queue.
     *
     * Rows created offline are keyed by a synthetic negative id, because the
     * server has not named them yet. Addressing one by that id would queue a
     * mutation against a resource nobody has ever heard of, and — worse — would
     * hide it from compaction, so creating and then deleting the same row
     * offline would send both instead of cancelling out. Ordinary rows have a
     * real server id and get null.
     */
    localResourceId(id: number): string | null {
      if (id >= 0) return null
      const created = (vault?.entries ?? []).find(
        (entry) => entry.operation === 'CREATE' && localId(entry.clientResourceId) === id,
      )
      return created?.clientResourceId ?? null
    },
    async enqueue(request: QueueRequest): Promise<QueuedMutation> {
      if (!vault) throw new Error('A cópia offline não está disponível.')
      // Stamp what this device last saw as the base currency, so the server can
      // refuse a replay after the base changed. Nothing cached means nothing
      // stamped; there is deliberately no BRL fallback here.
      const baseCurrency = observedBaseCurrency(queryClient.getQueryData(['settings']))
      const entry = await vault.queue({
        ...request,
        ...(baseCurrency && !request.baseCurrency ? { baseCurrency } : {}),
      })
      return {
        queued: true,
        clientResourceId: request.clientResourceId,
        clientMutationId: entry?.clientMutationId ?? null,
      }
    },
  }
}

/** The message every unsupported control shows while offline. */
export const UNSUPPORTED_OFFLINE_MESSAGE = isDesktopApp()
  ? 'O Finora não respondeu: nada foi salvo.'
  : 'Esta ação só funciona quando o Finora está respondendo e não pode ser adicionada à fila offline.'

/** Why a record that is still waiting to be sent cannot be acted on. */
export const AWAITING_SYNC_MESSAGE = 'Este registro está esperando envio na central de sincronização.'
