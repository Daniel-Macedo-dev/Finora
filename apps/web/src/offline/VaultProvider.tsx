import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { hashKey, onlineManager, QueryCache, QueryClient, useQueryClient } from '@tanstack/react-query'
import { AUTH_ME_KEY, readSessionAccount } from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { BaseCurrencyChangedError } from '../features/offline-sync/BaseCurrencyChangedError'
import { OfflineMutationError } from '../lib/api'
import { isDesktopApp } from '../lib/desktop'
import { invalidateFinancialData } from '../lib/financialData'
import { isCurrencyCode, type CurrencyCode } from '../lib/money'
import { dropAccountData, dropCopyData } from './accountCache'
import {
  createVault,
  emptyPayload,
  needsMigration,
  reopenVault,
  resealVault,
  unlockVault,
  type VaultPayload,
  type VaultSession,
} from './vaultCrypto'
import { deleteVault, encryptedSize, loadVault, saveVault } from './vaultStorage'
import {
  fetchOfflineDataset,
  hydrateAllowedQueries,
  isAllowedOfflineKey,
  readCurrentSettings,
  refreshSettingsInBackground,
  serializeAllowedQueries,
} from './queryPersistence'
import { isOfflineUnlocked, sessionStamp, setOfflineUnlocked } from './session'
import {
  countByStatus,
  discardEntry,
  hasUnsyncedWork,
  mayBeOnServer,
  observedBaseCurrency,
  pruneMappings,
  queueMutation,
  removeUnanswered,
  screenEntries,
  type QueueRequest,
} from './outbox/queue'
import {
  claimBatch,
  isQueueOwnerRefusal,
  isSessionEnd,
  mergeReplay,
  releaseClaim,
  replayOnce,
  retriesExhausted,
  type ReplayOutcome,
  type SendBatch,
} from './outbox/replay'
import { broadcast, withReplayLock, withWriteLock } from './outbox/coordination'
import {
  newId,
  type OutboxEntry,
  type ResolutionOption,
  type ResourceMapping,
  type SyncResourceType,
} from './outbox/types'
import { sendMutations } from './outbox/transport'
import { destructiveRiskOf, type DestructiveRisk } from './destructiveRisk'
import { isOtherAccount, OTHER_ACCOUNT_MESSAGE } from './vaultOwner'

export type VaultState =
  | 'LOADING'
  | 'ABSENT'
  | 'LOCKED'
  | 'UNLOCKING'
  | 'UNLOCKED_ONLINE'
  | 'UNLOCKED_OFFLINE'
  | 'CORRUPTED'

export interface VaultCounts {
  total: number
  pending: number
  blocked: number
  syncing: number
  conflicts: number
  retryable: number
  permanent: number
}

export interface ReviseOptions {
  /**
   * The currency the revised amounts were shown and validated in, or null when
   * nothing names one (no base known): then no currency is stamped at all.
   */
  expectedCurrency: CurrencyCode | null
}

/**
 * The replay under way: whether the copy it started from is still open, and
 * whether the session closed it, in which case what it had already sent is still
 * stored. The key stays with the run itself.
 */
interface ReplayMark {
  sameCopy: () => boolean
  closedBySession: boolean
}

/** Purchase options and price snapshots are denominated by their parent item. */
const CHILD_RESOURCES: ReadonlySet<SyncResourceType> = new Set(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'])

/**
 * Whether the amounts of this entry mean "the account's base currency", so a
 * revision must be checked against a fresh read of the base. One row per
 * handler, mirroring the server's `baseSensitive`:
 * - BUDGET: CREATE and UPDATE, always; the limit is in the base currency and
 *   the payload carries none (BudgetMutationHandler.java:62-66).
 * - GOAL: CREATE naming no currency (GoalMutationHandler.java:63-69).
 * - TRANSACTION: CREATE naming no currency and no account, which carries its
 *   own (TransactionMutationHandler.java:81-92).
 * - WISHLIST_ITEM: CREATE naming no currency (WishlistItemMutationHandler.java:67-73).
 * - Children, DELETE and anything else: never (MutationHandler.java:48).
 */
export function followsBase(entry: OutboxEntry, revised: Record<string, unknown>): boolean {
  if (CHILD_RESOURCES.has(entry.resourceType)) return false
  if (entry.resourceType === 'BUDGET') {
    return entry.operation === 'CREATE' || entry.operation === 'UPDATE'
  }
  if (entry.operation !== 'CREATE') return false
  const sources = [entry.payload, revised, entry.conflict?.serverSnapshot]
  if (sources.some((source) => isCurrencyCode(source?.currency))) return false
  if (entry.resourceType === 'TRANSACTION') {
    return !sources.some((source) => source?.accountId != null)
  }
  return entry.resourceType === 'GOAL' || entry.resourceType === 'WISHLIST_ITEM'
}

interface VaultContextValue {
  state: VaultState
  owner: VaultPayload['owner'] | null
  updatedAt: string | null
  size: number | null
  error: string | null
  /** Active queue entries; empty whenever the vault is locked. */
  entries: OutboxEntry[]
  /**
   * Client resource id → server id, for resources the server has now accepted.
   *
   * Screens addressing an offline-created resource by its local id need this to
   * follow it once replay assigns the real one, instead of leaving the user on
   * a page whose id stopped meaning anything.
   */
  mappings: ResourceMapping[]
  counts: VaultCounts
  lastSyncAt: string | null
  autoSync: boolean
  replaying: boolean
  /**
   * Whether the queue is known to hold unsynchronized work.
   *
   * Knowledge, not safety: it is false while the vault is locked because the
   * queue is unreadable then, not because it is empty. Anything about to delete
   * the local copy must ask `destructiveRisk` instead.
   */
  hasPendingWork: boolean
  /** What is actually known about unsynchronized work, for destructive paths. */
  destructiveRisk: DestructiveRisk
  enable(user: AuthUser, password: string): Promise<void>
  unlock(password: string, online: boolean): Promise<void>
  /** Resolves to true when stored views an older copy held are no longer in it. */
  refresh(user: AuthUser, password: string): Promise<boolean>
  lock(): void
  remove(): Promise<void>
  reconcileOnline(user: AuthUser | null): boolean
  /** Re-reads the stored vault after another tab changed it. No-op when locked. */
  resync(): Promise<void>
  /** Queues one supported mutation. Returns null when it cancelled out. */
  queue(request: QueueRequest): Promise<OutboxEntry | null>
  replay(): Promise<ReplayOutcome | null>
  retry(clientMutationId: string): Promise<void>
  /**
   * With `removeUnconfirmed`, takes an entry whose retries ran out off this
   * device; does nothing if, as stored, they have not.
   */
  discard(clientMutationId: string, options?: { removeUnconfirmed?: boolean }): Promise<void>
  resolve(clientMutationId: string, action: ResolutionOption): Promise<void>
  /**
   * Saves the user's revision of a refused change and queues it again.
   *
   * Stamps exactly `options.expectedCurrency`. For a root create that follows
   * the base it first reads the base once and throws `BaseCurrencyChangedError`
   * (saving nothing) when that is not the currency the form was drawn in.
   */
  reviseAndRetry(
    clientMutationId: string,
    payload: Record<string, unknown>,
    options: ReviseOptions,
  ): Promise<void>
  setAutoSync(value: boolean): Promise<void>
}

const VaultContext = createContext<VaultContextValue | null>(null)
const genericError =
  'Não foi possível desbloquear os dados. Verifique a senha ou exclua a cópia local.'
const lockedMessage = 'A cópia offline está bloqueada.'
const missingMessage = 'A cópia offline não existe mais.'
const sessionEndedMessage = 'A sessão terminou. Entre novamente para preparar a cópia offline.'
const unconfirmedMessage =
  'Não foi possível confirmar a conta conectada, então nada foi salvo. Tente novamente.'

const EMPTY_COUNTS: VaultCounts = {
  total: 0,
  pending: 0,
  blocked: 0,
  syncing: 0,
  conflicts: 0,
  retryable: 0,
  permanent: 0,
}

function currentMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

/**
 * For a copy about to be locked in this tab: its stored answers when the screens
 * may stay, which takes a copy used online, under its owner's session as last
 * read, holding only that account's answers. Undefined at any doubt. Asked
 * before the copy is forgotten.
 */
function answersUnderKeptScreens(
  client: QueryClient,
  copy: VaultPayload | null,
): VaultPayload['queries'] | undefined {
  if (!copy?.ownViews || isOfflineUnlocked() || !onlineManager.isOnline()) return undefined
  const read = client.getQueryState<AuthUser | null>(AUTH_ME_KEY)
  return read?.status === 'success' && read.data?.id === copy.owner.id ? copy.queries : undefined
}

/** Everything but the session answer: nothing is asked again under no session. */
function dropEndedSessionData(client: QueryClient): void {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== AUTH_ME_KEY[0] })
  client.getMutationCache().clear()
}

/**
 * Screens were kept on the last answer about the session, and another tab may
 * have changed the cookie since. So the server is asked. A failed read changes
 * nothing.
 */
function confirmKeptSession(client: QueryClient, ownerId: number): void {
  const sameSession = sessionStamp()
  void readSessionAccount().then((account) => {
    if (account === undefined || account?.id === ownerId) return
    // What this tab learned meanwhile is newer, unless it is the same news.
    const sameNews = account === null && client.getQueryData(AUTH_ME_KEY) === null
    if (!sameSession() && !sameNews) return
    client.setQueryData(AUTH_ME_KEY, account)
    if (account === null) dropEndedSessionData(client)
  })
}

export function VaultProvider({
  children,
  send = sendMutations,
}: {
  children: ReactNode
  /** Injectable transport; the default posts to the real sync endpoint. */
  send?: SendBatch
}) {
  const queryClient = useQueryClient()
  const [state, setState] = useState<VaultState>('LOADING')
  const [payload, setPayload] = useState<VaultPayload | null>(null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [size, setSize] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [replaying, setReplaying] = useState(false)

  // The derived key lives here and only here: a ref, never state, never
  // storage, cleared by lock, logout and the inactivity timer.
  const session = useRef<VaultSession | null>(null)
  const payloadRef = useRef<VaultPayload | null>(null)
  // Counts the locks, so a wait that began with no key still notices one.
  const locks = useRef(0)
  // Set only while a replay runs, so no key is kept once it ends: see `ReplayMark`.
  const running = useRef<ReplayMark | null>(null)
  // What a write that finds the copy closed is told.
  const closedBecause = useRef(lockedMessage)

  /**
   * Marks the copy as it is now. The returned check says, after a wait, whether
   * it is still that one: not locked and not reopened since.
   */
  const holdCopy = useCallback(() => {
    const opened = session.current
    const locked = locks.current
    return () => session.current === opened && locks.current === locked
  }, [])

  const setDecrypted = useCallback((next: VaultPayload | null) => {
    payloadRef.current = next
    setPayload(next)
  }, [])

  useEffect(() => {
    // The answer may come after this provider is gone, when nothing may be set.
    let ended = false
    void loadVault()
      .then((vault) => {
        if (ended) return
        setState(vault ? 'LOCKED' : 'ABSENT')
        setUpdatedAt(vault?.updatedAt ?? null)
        setSize(vault ? encryptedSize(vault) : null)
      })
      .catch(() => {
        if (ended) return
        setState('ABSENT')
        setError('O armazenamento offline não está disponível neste computador.')
      })
    return () => {
      ended = true
    }
  }, [])

  const close = useCallback(
    (owner: VaultPayload['owner'] | undefined, refused = false) => {
      // A refusal may come from the server while the cache still names the owner.
      const underScreens = answersUnderKeptScreens(
        queryClient,
        session.current && !refused ? payloadRef.current : null,
      )
      setOfflineUnlocked(false)
      locks.current += 1
      session.current = null
      if (running.current) running.current.closedBySession = false
      closedBecause.current = lockedMessage
      setDecrypted(null)
      // An answer saying the session ended or is another account's is not part
      // of the copy: dropping it would only have it asked for again.
      const account = queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY)
      if (account === null) {
        dropEndedSessionData(queryClient)
      } else if (owner && isOtherAccount(account, owner)) {
        dropAccountData(queryClient)
      } else if (underScreens) {
        // Emptying the cache would take the session answer, and with it every
        // screen and what was typed in it.
        dropCopyData(queryClient, underScreens)
        if (account) confirmKeptSession(queryClient, account.id)
      } else {
        queryClient.clear()
      }
      setState((current) => (current === 'ABSENT' ? 'ABSENT' : 'LOCKED'))
      broadcast({ type: 'VAULT_LOCKED' })
    },
    [queryClient, setDecrypted],
  )

  const lock = useCallback(() => close(payloadRef.current?.owner), [close])

  /** Locks because another account is signed in, and says so. */
  const refuse = useCallback(
    (owner: VaultPayload['owner']) => {
      close(owner, true)
      closedBecause.current = OTHER_ACCOUNT_MESSAGE
      setError(OTHER_ACCOUNT_MESSAGE)
    },
    [close],
  )

  // An open copy is closed the moment the session ends or becomes another
  // account, not at its next write. Only an answer counts: a failed read of the
  // session changes nothing.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'success') return
        if (event.query.queryKey[0] !== AUTH_ME_KEY[0]) return
        const opened = session.current
        const owner = payloadRef.current?.owner
        if (!opened || !owner) return
        const account = event.query.state.data as AuthUser | null
        // Asked before closing, which ends every copy's sameness.
        const itsReplay = running.current?.sameCopy() ? running.current : null
        if (account === null) {
          close(owner)
          setError(null)
        } else if (isOtherAccount(account, owner)) {
          refuse(owner)
        } else {
          return
        }
        if (itsReplay) itsReplay.closedBySession = true
      }),
    [close, queryClient, refuse],
  )

  /**
   * Reads the cached session only; never asks the server. With a connection the
   * last account it named counts. Without one, a failed read since then means
   * the account is not known any more.
   */
  const signedInAsOther = useCallback(
    (owner: VaultPayload['owner'], online = true) =>
      isOtherAccount(queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY), owner)
      && (online || queryClient.getQueryState(AUTH_ME_KEY)?.status === 'success'),
    [queryClient],
  )

  /**
   * Applies a change to the stored vault, then re-seals and stores it.
   *
   * Every writer of an open copy goes through here, one at a time, and `change`
   * receives the record as it is stored now: a payload read before a wait, or
   * held by another tab, may be older than what was saved since. Returning null
   * writes nothing and shows that stored record. Resolves to what the change
   * started from or produced.
   *
   * The old ciphertext is only replaced once the new one exists, so a failure
   * anywhere in encrypt-or-write leaves the previous record readable. Losing a
   * queued mutation to a half-finished write would mean losing the only copy.
   * A record that is gone, or that this key cannot open, is left alone.
   *
   * `run` is a replay storing what it sent: it writes with the copy it started
   * from, even after the session closed that copy.
   */
  const save = useCallback(
    async (
      change: (current: VaultPayload) => VaultPayload | null,
      run?: { key: VaultSession; mark: ReplayMark },
    ): Promise<VaultPayload> => {
      const active = run?.key ?? session.current
      if (!active) throw new Error(closedBecause.current)
      const sameCopy = run?.mark.sameCopy ?? holdCopy()
      const writable = () => sameCopy() || run?.mark.closedBySession === true
      return withWriteLock(async () => {
        if (!writable()) throw new Error(closedBecause.current)
        const stored = await loadVault()
        if (!stored) throw new Error(missingMessage)
        const current = await reopenVault(stored, active)
        const next = change(current)
        if (!next) {
          if (sameCopy()) setDecrypted(current)
          return current
        }
        const encrypted = await resealVault(next, active)
        // Locked meanwhile: the record may since have been rewritten or deleted.
        if (!writable()) throw new Error(closedBecause.current)
        await saveVault(encrypted)
        // Stored, but a copy closed during the write stays off the screen.
        if (!sameCopy()) return next
        setDecrypted(next)
        setUpdatedAt(encrypted.updatedAt)
        setSize(encryptedSize(encrypted))
        return next
      })
    },
    [holdCopy, setDecrypted],
  )

  /**
   * Re-reads the stored vault with the key this tab already holds.
   *
   * Called when another tab reports that the queue moved. Silently does nothing
   * when this tab is locked or the record cannot be opened: a failure here is a
   * stale view, not a reason to drop the user out of an unlocked session.
   */
  const resync = useCallback(async () => {
    const active = session.current
    if (!active) return
    const sameCopy = holdCopy()
    try {
      // In turn with the writes, so an older read never lands on a newer save.
      await withWriteLock(async () => {
        const stored = await loadVault()
        if (!stored) return
        const reread = await reopenVault(stored, active)
        if (!sameCopy()) return
        if (signedInAsOther(reread.owner, state === 'UNLOCKED_ONLINE')) {
          refuse(reread.owner)
          return
        }
        setDecrypted(reread)
        setUpdatedAt(stored.updatedAt)
        setSize(encryptedSize(stored))
      })
    } catch {
      // Keep showing what we have.
    }
  }, [holdCopy, refuse, setDecrypted, signedInAsOther, state])

  const write = useCallback(
    async (
      user: AuthUser,
      password: string,
      sameCopy: () => boolean,
      sameSession: () => boolean,
      /**
       * Throws when what is stored by now must not be replaced. Returns the
       * stored record when its queue has to go into the new one.
       */
      ensureReplaceable: () => Promise<{ payload: VaultPayload; session: VaultSession } | void>,
      /** The record being replaced, read and found to be this account's. */
      previous?: { createdAt: string; queries: VaultPayload['queries']; ownViews?: true },
    ) => {
      // The dataset is fetched with whatever session the browser holds by then,
      // so the account is compared again after the waits.
      const ensureStillMine = () => {
        if (signedInAsOther(user)) {
          refuse(user)
          throw new Error(OTHER_ACCOUNT_MESSAGE)
        }
        if (!sameCopy()) throw new Error(lockedMessage)
        // With no key open yet, the session ending leaves the copy as it was.
        if (!sameSession()) throw new Error(sessionEndedMessage)
      }
      // Only what is read from here on is stored: the app's cache may hold what
      // another account's cookie was answered. It is read into a cache of its
      // own, which reacts to errors as the app's does, so a 401 ends the session.
      // An error that arrives once another account has signed in here says
      // nothing about that one's session.
      const reactions = queryClient.getQueryCache().config
      const reading = new QueryClient({
        queryCache: new QueryCache({
          ...reactions,
          onError: (error, query) => {
            if (!signedInAsOther(user)) reactions.onError?.(error, query)
          },
        }),
        defaultOptions: queryClient.getDefaultOptions(),
      })
      // Views screens had cached that the dataset does not list, such as the
      // items last opened, are asked again by whoever read them.
      const views = serializeAllowedQueries(queryClient).map(({ queryKey }) => ({
        queryKey,
        queryFn: queryClient.getQueryCache().find({ queryKey, exact: true })?.options.queryFn,
      }))
      let queries: ReturnType<typeof serializeAllowedQueries>
      try {
        await fetchOfflineDataset(reading, currentMonth())
        await Promise.allSettled(
          views.map(async ({ queryKey, queryFn }) => {
            if (typeof queryFn !== 'function') return
            await reading.ensureQueryData({ queryKey, queryFn, retry: false })
          }),
        )
        // What was not read now stays as the record being replaced has it, never
        // as the app's cache does. Not from an older copy, which may hold what
        // another account was answered.
        for (const { queryKey, data, dataUpdatedAt } of previous?.ownViews ? previous.queries : []) {
          if (reading.getQueryData(queryKey) === undefined) {
            reading.setQueryData(queryKey, data, { updatedAt: dataUpdatedAt })
          }
        }
        queries = serializeAllowedQueries(reading)
      } catch (error) {
        // The session may have changed meanwhile: say that.
        ensureStillMine()
        throw error
      } finally {
        reading.clear()
      }
      ensureStillMine()
      // Another tab may have changed the cookie without this tab's cache knowing,
      // and then what was just fetched is another account's.
      const account = await readSessionAccount()
      if (account !== undefined && account?.id !== user.id) {
        queryClient.setQueryData(AUTH_ME_KEY, account)
      }
      ensureStillMine()
      if (account === null) throw new Error(sessionEndedMessage)
      // What was read is stored as the owner's and no server check follows, as
      // one does for a batch. Not an account change: nothing is locked.
      if (account === undefined) throw new Error(unconfirmedMessage)
      const preparedAt = new Date().toISOString()
      let next: VaultPayload = {
        ...emptyPayload(
          { id: user.id, displayName: user.displayName, username: user.username },
          preparedAt,
          queries,
        ),
        ownViews: true,
      }
      let { encrypted, session: created } = await createVault(next, password, previous?.createdAt)
      // Round-trips the record before trusting it: a vault that cannot be read
      // back is worse than no vault at all.
      const verified = await unlockVault(encrypted, password)
      if (verified.payload.owner.id !== user.id) throw new Error(genericError)
      ensureStillMine()
      await withWriteLock(async () => {
        const kept = await ensureReplaceable()
        if (kept) {
          // The queue as stored now, under the key it was stored with.
          const { outbox, resourceMappings, syncHistory, syncPreferences } = kept.payload
          next = { ...next, outbox, resourceMappings, syncHistory, syncPreferences }
          created = kept.session
          encrypted = await resealVault(next, created)
        }
        ensureStillMine()
        await saveVault(encrypted)
      })
      const stored = new Set(queries.map(({ queryKey }) => hashKey(queryKey)))
      const removed = previous && !previous.ownViews
        ? previous.queries.filter(({ queryKey }) => !stored.has(hashKey(queryKey)))
        : []
      setUpdatedAt(preparedAt)
      setSize(encryptedSize(encrypted))
      // The record is stored; it only opens if nothing changed during the write.
      if (signedInAsOther(user)) {
        setState('LOCKED')
        refuse(user)
        throw new Error(OTHER_ACCOUNT_MESSAGE)
      }
      if (!sameCopy() || !sameSession()) {
        if (!session.current) setState('LOCKED')
        return removed.length > 0
      }
      session.current = created
      if (running.current) running.current.closedBySession = false
      closedBecause.current = lockedMessage
      // The screens show what the copy holds, unless they have read it since.
      hydrateAllowedQueries(
        queryClient,
        queries.filter(
          ({ queryKey, dataUpdatedAt }) =>
            (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) <= dataUpdatedAt,
        ),
      )
      // Nor do they go on showing what left the copy, unless read since.
      for (const { queryKey, dataUpdatedAt } of removed) {
        if ((queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) <= dataUpdatedAt) {
          void queryClient.resetQueries({ queryKey, exact: true })
        }
      }
      setDecrypted(next)
      setState('UNLOCKED_ONLINE')
      setError(null)
      return removed.length > 0
    },
    [queryClient, refuse, setDecrypted, signedInAsOther],
  )

  const enable = useCallback(
    async (user: AuthUser, password: string) => {
      const sameCopy = holdCopy()
      const sameSession = sessionStamp()
      const ensureNone = async () => {
        if (await loadVault()) {
          throw new Error('Já existe uma cópia offline neste perfil. Exclua-a antes de criar outra.')
        }
      }
      await ensureNone()
      await write(user, password, sameCopy, sameSession, ensureNone)
    },
    [holdCopy, write],
  )

  const unlock = useCallback(
    async (password: string, online: boolean) => {
      setState('UNLOCKING')
      setError(null)
      const sameSession = sessionStamp()
      let refused = false
      let sessionChanged = false
      try {
        const encrypted = await loadVault()
        if (!encrypted) {
          setState('ABSENT')
          return
        }
        const { payload: decrypted, session: opened } = await unlockVault(encrypted, password)
        // Checked before anything keeps the key or reaches the cache. The
        // cache belongs to the signed-in account, so it is left as it is.
        refused = signedInAsOther(decrypted.owner, online)
        sessionChanged = !sameSession()
        if (!refused && !sessionChanged) {
          session.current = opened
          if (running.current) running.current.closedBySession = false
          closedBecause.current = lockedMessage
          hydrateAllowedQueries(queryClient, decrypted.queries, { includeSettings: !online })
          setDecrypted(decrypted)
          setUpdatedAt(decrypted.preparedAt)
          setSize(encryptedSize(encrypted))
          setOfflineUnlocked(!online)
          setState(online ? 'UNLOCKED_ONLINE' : 'UNLOCKED_OFFLINE')
          if (needsMigration(encrypted)) {
            // Persist the upgraded shape now that it decrypted cleanly. If this
            // write fails the old record survives untouched and the migration
            // is simply retried on the next unlock.
            try {
              await save((current) => current)
            } catch {
              setError(
                'Não foi possível atualizar o formato da cópia offline. Ela continua utilizável.',
              )
            }
          }
        }
      } catch {
        session.current = null
        setDecrypted(null)
        setState('CORRUPTED')
        setError(genericError)
        throw new Error(genericError)
      }
      if (refused) {
        setState('LOCKED')
        setError(OTHER_ACCOUNT_MESSAGE)
        // Rejects like a wrong password, so the forms drop what was typed.
        throw new Error(OTHER_ACCOUNT_MESSAGE)
      }
      if (sessionChanged) {
        setState('LOCKED')
        throw new Error(sessionEndedMessage)
      }
    },
    [queryClient, save, setDecrypted, signedInAsOther],
  )

  const refresh = useCallback(
    async (user: AuthUser, password: string) => {
      const sameCopy = holdCopy()
      const sameSession = sessionStamp()
      // Asked again before replacing: a change may be queued during the download.
      const ensureNothingToLose = async () => {
        const existing = await loadVault()
        if (!existing) throw new Error(missingMessage)
        const { payload: decrypted, session: opened } = await unlockVault(existing, password)
        if (decrypted.owner.id !== user.id) {
          throw new Error('Esta cópia offline pertence a outra conta e não será mesclada.')
        }
        // An older copy is rebuilt even with unsent changes, which go with it:
        // it may hold another account's answers.
        if (decrypted.ownViews && hasUnsyncedWork(decrypted)) {
          throw new Error(
            'Há alterações offline pendentes. Sincronize-as antes de recriar a cópia local.',
          )
        }
        return {
          createdAt: existing.createdAt,
          queries: decrypted.queries,
          ownViews: decrypted.ownViews,
          kept: decrypted.ownViews ? undefined : { payload: decrypted, session: opened },
        }
      }
      const previous = await ensureNothingToLose()
      return write(
        user,
        password,
        sameCopy,
        sameSession,
        async () => (await ensureNothingToLose()).kept,
        previous,
      )
    },
    [holdCopy, write],
  )

  /**
   * Deletes the encrypted record.
   *
   * Rejects when IndexedDB refuses, and deliberately does not swallow that: the
   * caller has just told the user their local copy is being destroyed, and the
   * one thing worse than failing to delete it is reporting a deletion that did
   * not happen. The key is dropped first either way — a failed removal must not
   * leave decrypted data readable — so the record survives locked, which is
   * exactly what the state then says.
   */
  const remove = useCallback(async () => {
    lock()
    // After any write under way, in this tab or another, so none restores it.
    await withWriteLock(deleteVault)
    setUpdatedAt(null)
    setSize(null)
    setState('ABSENT')
  }, [lock])

  const reconcileOnline = useCallback(
    (user: AuthUser | null) => {
      if (state !== 'UNLOCKED_OFFLINE') return true
      const current = payloadRef.current
      if (!user || !current || isOtherAccount(user, current.owner)) {
        lock()
        setError(user ? OTHER_ACCOUNT_MESSAGE : null)
        return false
      }
      setOfflineUnlocked(false)
      setState('UNLOCKED_ONLINE')
      queryClient.invalidateQueries({ predicate: (query) => isAllowedOfflineKey(query.queryKey) })
      // The offline snapshot's settings stay pinned (gcTime Infinity) and an
      // unobserved entry is not refetched by the invalidation above.
      refreshSettingsInBackground(queryClient)
      return true
    },
    [lock, queryClient, state],
  )

  /**
   * What a person types or decides is only taken from the copy owner: stored
   * here, what another account did would later be sent as the owner's. Every
   * such write asks again inside the write lock, since the account may change
   * while it waits for its turn.
   */
  const refuseOtherAccount = useCallback(
    (owner: VaultPayload['owner']) => {
      if (!signedInAsOther(owner, state === 'UNLOCKED_ONLINE')) return
      refuse(owner)
      throw new Error(OTHER_ACCOUNT_MESSAGE)
    },
    [refuse, signedInAsOther, state],
  )

  const queue = useCallback(
    async (request: QueueRequest) => {
      // Nothing new enters the queue in the Windows app.
      if (isDesktopApp()) throw new OfflineMutationError()
      const current = payloadRef.current
      if (!current) throw new Error(closedBecause.current)
      refuseOtherAccount(current.owner)
      let queued: OutboxEntry | null = null
      await save((stored) => {
        refuseOtherAccount(stored.owner)
        const result = queueMutation(stored, request)
        queued = result.entry
        return result.payload
      })
      broadcast({ type: 'QUEUE_CHANGED' })
      return queued
    },
    [refuseOtherAccount, save],
  )

  const replay = useCallback(async (): Promise<ReplayOutcome | null> => {
    const current = payloadRef.current
    const key = session.current
    if (!current || !key || state !== 'UNLOCKED_ONLINE') return null
    // The run belongs to the copy as it is open now, before any waiting.
    const sameCopy = holdCopy()
    const mark: ReplayMark = { sameCopy, closedBySession: false }
    const run = { key, mark }
    // Open as it was, or closed by the session: its results may still be stored.
    const recordable = () => sameCopy() || mark.closedBySession
    // Asked after every wait: a lock forgets the session, and the session can
    // change hands while the copy stays open.
    const stillMine = () => sameCopy() && !signedInAsOther(current.owner)
    setReplaying(true)
    try {
      return await withReplayLock(async () => {
        if (!stillMine()) return null
        // Only the run that holds the turn is marked; cleared as it ends.
        running.current = mark
        broadcast({ type: 'REPLAY_STARTED' })
        // A queue longer than one batch is drained in place rather than left
        // for the next trigger: making the user press "sync" once per twenty
        // operations would be absurd. The loop is bounded twice over — it stops
        // the moment a round applies nothing, and never exceeds MAX_ROUNDS — so
        // a queue that cannot progress can never spin.
        const MAX_ROUNDS = 10
        // Only a conflict the server reports in this replay says the cached
        // base is stale; an old unresolved one in the outbox says nothing new.
        let baseCurrencyChanged = false
        const observingSend: SendBatch = async (envelopes, ownerUserId) => {
          const results = await send(envelopes, ownerUserId)
          if (results.some((result) => result.conflict?.conflictType === 'BASE_CURRENCY_CHANGED')) {
            baseCurrencyChanged = true
          }
          return results
        }
        // Asked of the server, since a sign-in on another tab leaves this cache as
        // it was, and before each claim, so a batch kept back is never marked.
        const sessionAllows = async () => {
          const account = await readSessionAccount()
          if (!stillMine()) return false
          if (account !== undefined && account?.id !== current.owner.id) {
            // Telling the cache closes the copy.
            queryClient.setQueryData(AUTH_ME_KEY, account)
            return false
          }
          return true
        }
        // What is stored now, which may be ahead of what this tab last showed,
        // with the next batch marked as sent before it leaves. `release` takes
        // those marks back when the batch certainly did not get through.
        const claim = async () => {
          if (!stillMine()) return null
          let before: VaultPayload | undefined
          // Saved without `run`: a copy the session closed by now sends nothing.
          const payload = await save((stored) => {
            before = stored
            return claimBatch(stored)
          })
          // A copy that can no longer be written keeps the marks: the app then
          // asks the server about those entries, which is safe.
          const release = () =>
            save((stored) => releaseClaim(stored, before!), run).then(
              () => {},
              () => {},
            )
          if (stillMine()) return { payload, release }
          await release()
          return null
        }
        type Claim = NonNullable<Awaited<ReturnType<typeof claim>>>
        // The server's refusal closes the copy, as news of the session does.
        const closeRefused = (error: unknown) => {
          if (!sameCopy()) return
          if (isSessionEnd(error)) {
            // Telling the cache closes the copy.
            queryClient.setQueryData(AUTH_ME_KEY, null)
          } else {
            refuse(current.owner)
            mark.closedBySession = true
          }
        }
        const sendClaimed = async ({ payload, release }: Claim) => {
          try {
            return await replayOnce(payload, observingSend)
          } catch (error) {
            // Refused whole, nothing applied. The copy closes before any wait;
            // the marks are then taken back while the replay lock is held, so no
            // other run has sent these entries meanwhile.
            if (isQueueOwnerRefusal(error) || isSessionEnd(error)) {
              closeRefused(error)
              await release()
            }
            throw error
          }
        }
        if (!(await sessionAllows())) return null
        const first = await claim()
        if (!first) return null
        let queued = first.payload
        // Saved after every batch, and only its results: the queue may have
        // changed during the send, and the next batch starts from what it is.
        const record = async (sent: VaultPayload, result: ReplayOutcome) => {
          // A copy locked or reopened since the run began is not written over. What
          // was sent stays queued, marked as sent, so no later change in any tab
          // removes it, and the server recognises the same mutation ids.
          if (!recordable()) return
          // Stored even if the session changed meanwhile, so it is not sent again.
          queued = await save((stored) => pruneMappings(mergeReplay(stored, sent, result)), run)
        }
        let outcome = await sendClaimed(first)
        await record(first.payload, outcome)
        let applied = outcome.applied
        let conflicts = outcome.conflicts
        let rejected = outcome.rejected
        for (let round = 1; round < MAX_ROUNDS; round += 1) {
          if (outcome.transportError || outcome.applied === 0 || !stillMine()) break
          if (!(await sessionAllows())) break
          const batch = await claim()
          if (!batch) break
          const next = await sendClaimed(batch)
          if (!next.sent) break
          outcome = next
          applied += next.applied
          conflicts += next.conflicts
          rejected += next.rejected
          await record(batch.payload, next)
        }
        const totals = { ...outcome, payload: queued, applied, conflicts, rejected }
        if (!recordable()) return totals
        broadcast({ type: 'REPLAY_FINISHED', applied, conflicts })
        if (!stillMine()) return totals
        // A refused base currency proves the cached one is stale.
        if (baseCurrencyChanged) refreshSettingsInBackground(queryClient)
        if (applied > 0) {
          queryClient.invalidateQueries({
            predicate: (query) => isAllowedOfflineKey(query.queryKey),
          })
          invalidateFinancialData(queryClient)
        }
        return totals
      })
    } catch (error) {
      // The server found another account's cookie on the batch: nothing in the
      // queue was touched, and the copy is closed by now.
      if (isQueueOwnerRefusal(error)) {
        if (!session.current) setError(OTHER_ACCOUNT_MESSAGE)
        return null
      }
      if (isSessionEnd(error)) return null
      // A closed copy just ends its run; there is nothing left to report on.
      if (!sameCopy()) return null
      throw error
    } finally {
      if (running.current === mark) running.current = null
      // Whatever failed, the copy does not stay open under another account. A
      // copy reopened since is not this run's to close.
      if (signedInAsOther(current.owner)) {
        if (sameCopy()) refuse(current.owner)
        if (!session.current) setError(OTHER_ACCOUNT_MESSAGE)
      }
      setReplaying(false)
    }
  }, [holdCopy, queryClient, refuse, save, send, signedInAsOther, state])

  /**
   * Resolves to false, writing nothing, when the entry is no longer queued or
   * `change` returns null: `change` sees the entry as it is stored by then.
   */
  const mutateEntry = useCallback(
    async (clientMutationId: string, change: (entry: OutboxEntry) => OutboxEntry | null) => {
      let found = false
      await save((current) => {
        refuseOtherAccount(current.owner)
        const entry = current.outbox.find(
          (candidate) => candidate.clientMutationId === clientMutationId,
        )
        const replacement = entry ? change(entry) : null
        if (!replacement) return null
        found = true
        return {
          ...current,
          outbox: current.outbox.map((candidate) =>
            candidate.clientMutationId === clientMutationId ? replacement : candidate,
          ),
        }
      })
      if (found) broadcast({ type: 'QUEUE_CHANGED' })
      return found
    },
    [refuseOtherAccount, save],
  )

  const retry = useCallback(
    async (clientMutationId: string) => {
      await mutateEntry(clientMutationId, (entry) =>
        // A verdict recorded since the person clicked stays.
        entry.status === 'FAILED_RETRYABLE' || entry.status === 'BLOCKED'
          ? {
              ...entry,
              // A blocked entry was not applied, so it may still be changed.
              ...(entry.status === 'BLOCKED' ? { notOnServer: true as const } : {}),
              status: 'PENDING',
              // The mutation id is intentionally kept: the server must be able
              // to recognise this as the same request it may already have applied.
              nextAttemptAt: null,
              lastError: null,
              updatedAt: new Date().toISOString(),
            }
          : null,
      )
    },
    [mutateEntry],
  )

  /**
   * Drops an entry, recording why; the screens then show the server's view. One
   * the server may hold is not dropped while the app is still asking about it:
   * see `discardEntry`.
   */
  const dropEntry = useCallback(
    async (
      clientMutationId: string,
      outcome: 'DISCARDED' | 'KEPT_SERVER',
      removeUnconfirmed = false,
    ) => {
      let changed = false
      await save((current) => {
        refuseOtherAccount(current.owner)
        const entry = current.outbox.find(
          (candidate) => candidate.clientMutationId === clientMutationId,
        )
        // What the person agreed to holds only while the stored entry still
        // is what the dialog described.
        if (!entry || (removeUnconfirmed && !retriesExhausted(entry))) return null
        changed = true
        return removeUnconfirmed
          ? removeUnanswered(current, entry)
          : discardEntry(current, entry, outcome)
      })
      if (!changed) return
      queryClient.invalidateQueries({ predicate: (query) => isAllowedOfflineKey(query.queryKey) })
      broadcast({ type: 'QUEUE_CHANGED' })
    },
    [queryClient, refuseOtherAccount, save],
  )

  const discard = useCallback(
    (clientMutationId: string, options?: { removeUnconfirmed?: boolean }) =>
      dropEntry(clientMutationId, 'DISCARDED', options?.removeUnconfirmed),
    [dropEntry],
  )

  /**
   * Applies the user's decision about a conflict.
   *
   * "Apply local" and "edit and retry" both mint a new mutation id and adopt
   * the version the server just reported. Reusing the conflicting id would look
   * to the server like the same request arriving with different content — which
   * it correctly refuses — and reusing the stale base version would simply
   * conflict again.
   */
  const resolve = useCallback(
    async (clientMutationId: string, action: ResolutionOption) => {
      if (action === 'KEEP_SERVER' || action === 'DISCARD_LOCAL') {
        await dropEntry(clientMutationId, action === 'KEEP_SERVER' ? 'KEPT_SERVER' : 'DISCARDED')
        return
      }

      if (action === 'APPLY_LOCAL') {
        await mutateEntry(clientMutationId, (candidate) =>
          mayBeOnServer(candidate)
            ? null
            : {
                ...candidate,
                clientMutationId: newId(),
                baseVersion: candidate.conflict?.serverVersion ?? candidate.baseVersion,
                status: 'PENDING',
                attemptCount: 0,
                nextAttemptAt: null,
                lastError: null,
                conflict: null,
                notOnServer: true,
                updatedAt: new Date().toISOString(),
              },
        )
      }
      // EDIT_AND_RETRY is completed by reviseAndRetry once the form is saved.
    },
    [dropEntry, mutateEntry],
  )

  const reviseAndRetry = useCallback(
    async (
      clientMutationId: string,
      revised: Record<string, unknown>,
      { expectedCurrency }: ReviseOptions,
    ) => {
      // A revision is typed input too.
      if (isDesktopApp()) throw new OfflineMutationError()
      // One denomination, chosen once by the caller: the currency the amounts
      // were shown and validated in. It is stamped as is. This never picks the
      // stamp from a settings read, and never falls back to reais: null means
      // nothing was known, so nothing is stamped.
      //
      // The one exception is an entry that follows the base (see `followsBase`:
      // a root create with no currency of its own, or a budget write). Its
      // amounts mean "whatever the base is", so
      // the base is read once more, here, and a form drawn in another currency
      // is refused rather than stamped. Read before mutateEntry because its
      // change callback is synchronous.
      const target = payloadRef.current?.outbox.find(
        (candidate) => candidate.clientMutationId === clientMutationId,
      )
      if (target && followsBase(target, revised)) {
        const fresh = observedBaseCurrency(
          await readCurrentSettings(queryClient, state === 'UNLOCKED_ONLINE'),
        )
        if (fresh && fresh !== expectedCurrency) throw new BaseCurrencyChangedError(fresh)
      }
      // After the read above, so an account that arrived during it counts too.
      const open = payloadRef.current
      if (open) refuseOtherAccount(open.owner)
      let alreadySent = false
      const saved = await mutateEntry(clientMutationId, (entry) => {
        alreadySent = mayBeOnServer(entry)
        if (alreadySent) return null
        const { baseCurrency: _stale, ...rest } = entry
        void _stale
        return {
          ...rest,
          ...(expectedCurrency ? { baseCurrency: expectedCurrency } : {}),
          clientMutationId: newId(),
          payload: revised,
          baseVersion: entry.conflict?.serverVersion ?? entry.baseVersion,
          status: 'PENDING',
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          conflict: null,
          notOnServer: true,
          updatedAt: new Date().toISOString(),
        }
      })
      if (alreadySent) {
        throw new Error(
          'Esta alteração já foi enviada e pode estar no Finora. Sincronize antes de editá-la.',
        )
      }
      // Returning normally would tell the form that what was typed is queued.
      if (!saved) throw new Error('Esta alteração não está mais na fila e não foi salva.')
    },
    [mutateEntry, queryClient, refuseOtherAccount, state],
  )

  const setAutoSync = useCallback(
    async (value: boolean) => {
      if (!payloadRef.current) return
      await save((current) => {
        refuseOtherAccount(current.owner)
        return { ...current, syncPreferences: { ...current.syncPreferences, autoSync: value } }
      })
    },
    [refuseOtherAccount, save],
  )

  // The lock timers follow whether a copy is open, not its contents: a save is
  // not activity, and must not restart a countdown already running.
  const open = payload !== null

  useEffect(() => {
    if (!open) return
    const inactivityMs = 15 * 60_000
    const backgroundMs = 5 * 60_000
    let inactivity = window.setTimeout(lock, inactivityMs)
    let background: number | undefined
    const reset = () => {
      window.clearTimeout(inactivity)
      inactivity = window.setTimeout(lock, inactivityMs)
    }
    const visibilityChanged = () => {
      if (document.hidden) {
        background ??= window.setTimeout(lock, backgroundMs)
      } else {
        window.clearTimeout(background)
        background = undefined
      }
    }
    window.addEventListener('pointerdown', reset)
    window.addEventListener('keydown', reset)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      window.clearTimeout(inactivity)
      window.clearTimeout(background)
      window.removeEventListener('pointerdown', reset)
      window.removeEventListener('keydown', reset)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [lock, open])

  const counts = useMemo(() => (payload ? countByStatus(payload) : EMPTY_COUNTS), [payload])
  const entries = useMemo(
    () =>
      payload ? screenEntries(payload.outbox.filter((entry) => entry.status !== 'APPLIED')) : [],
    [payload],
  )

  const value = useMemo(
    () => ({
      state,
      owner: payload?.owner ?? null,
      updatedAt,
      size,
      error,
      entries,
      mappings: payload?.resourceMappings ?? [],
      counts,
      lastSyncAt: payload?.syncPreferences.lastSyncAt ?? null,
      autoSync: payload?.syncPreferences.autoSync ?? true,
      replaying,
      hasPendingWork: counts.total > 0,
      destructiveRisk: destructiveRiskOf(state, counts.total),
      enable,
      unlock,
      refresh,
      lock,
      remove,
      reconcileOnline,
      resync,
      queue,
      replay,
      retry,
      discard,
      resolve,
      reviseAndRetry,
      setAutoSync,
    }),
    [
      counts,
      discard,
      enable,
      entries,
      error,
      lock,
      payload,
      queue,
      reconcileOnline,
      refresh,
      remove,
      replay,
      replaying,
      resolve,
      resync,
      retry,
      reviseAndRetry,
      setAutoSync,
      size,
      state,
      unlock,
      updatedAt,
    ],
  )
  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>
}

export function useVault(): VaultContextValue {
  const value = useContext(VaultContext)
  if (!value) throw new Error('useVault must be used within VaultProvider')
  return value
}

export function useOptionalVault(): VaultContextValue | null {
  return useContext(VaultContext)
}
