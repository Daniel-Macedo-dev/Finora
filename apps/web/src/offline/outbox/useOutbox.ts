import { useQueryClient } from '@tanstack/react-query'
import { useOptionalVault } from '../VaultProvider'
import { localId } from './projection'
import { observedBaseCurrency, type QueueRequest } from './queue'
import { newId } from './types'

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
  const enabled = vault?.state === 'UNLOCKED_OFFLINE'

  return {
    /** True only while the app is offline with the vault unlocked. */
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
export const UNSUPPORTED_OFFLINE_MESSAGE =
  'Esta ação ainda exige conexão e não pode ser adicionada à fila offline.'
