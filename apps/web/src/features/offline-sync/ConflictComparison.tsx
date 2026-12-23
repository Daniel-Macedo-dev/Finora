import { useId, useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { formatDate } from '../../lib/format'
import { isCurrencyCode, formatMoney, type CurrencyCode } from '../../lib/money'
import { SETTINGS_KEY } from '../../offline/queryPersistence'
import { useOptionalVault } from '../../offline/VaultProvider'
import { observedBaseCurrency, sameResource } from '../../offline/outbox/queue'
import { isLocalId } from '../../offline/outbox/useOutbox'
import { useGoals } from '../goals/api'
import { useAccounts, useCategories } from '../shared/api'
import { useWishlist } from '../wishlist/api'
import { PAYMENT_METHOD_LABELS, type Account, type PaymentMethod } from '../shared/types'
import type { OutboxEntry, ResourceMapping, SyncResourceType } from '../../offline/outbox/types'
import { queuedCurrency } from './queuedCurrency'

/**
 * Shows a conflict as two readable columns rather than raw data.
 *
 * A JSON diff would be technically complete and practically useless: the person
 * deciding needs to see "US$ 80,00" beside "US$ 25,00", not two objects. Each
 * resource declares which of its fields matter and how to render them, so the
 * comparison speaks the domain's language.
 *
 * Both columns are formatted in one currency, resolved once per entry, so an
 * unchanged amount renders identically on both sides and is not flagged.
 */

/**
 * Legacy pre-multi-currency rule, for READING only: every amount queued before
 * currency existed was in reais, so a ROOT entry whose currency cannot be found
 * anywhere, and that nothing says to wait for, is drawn as BRL: a transaction
 * or budget edit queued without a stamp, say. It never applies to a child item
 * (purchase option, price snapshot): those are denominated by their parent, and
 * while the parent is unknown their amounts are plain numbers, not reais.
 * Nothing that saves stamps it: the edit dialog passes the resolved currency
 * (or none).
 */
const LEGACY_CURRENCY: CurrencyCode = 'BRL'

/** `null` means the denomination is not known yet: amounts are drawn as plain numbers. */
type Formatter = (value: unknown, currency: CurrencyCode | null) => string

const plainNumber = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 20 })

const money: Formatter = (value, currency) => {
  if (value == null || value === '') return '—'
  const amount = Number(value)
  if (currency !== null) return formatMoney(amount, currency)
  return Number.isFinite(amount) ? plainNumber.format(amount) : String(value)
}
/** Fields that are not money do not depend on the currency. */
type PlainFormatter = (value: unknown) => string

const date: PlainFormatter = (value) => (typeof value === 'string' ? formatDate(value) : '—')
const text: PlainFormatter = (value) =>
  value == null || value === '' ? '—' : String(value)
const integer: PlainFormatter = (value) => (value == null ? '—' : String(value))
const bool: PlainFormatter = (value) => (value ? 'Sim' : 'Não')

interface FieldSpec {
  label: string
  /** Where to read the value from the local payload. */
  local: string
  /** Where to read it from the server snapshot, when it differs. */
  server?: string
  format: Formatter
}

const PAYMENT: Formatter = (value) =>
  value ? (PAYMENT_METHOD_LABELS[value as PaymentMethod] ?? String(value)) : '—'

const TYPE_LABELS: Record<string, string> = { INCOME: 'Receita', EXPENSE: 'Despesa' }
const KIND_LABELS: Record<string, string> = { CASH: 'À vista', INSTALLMENT: 'Parcelado' }

const FIELDS: Record<SyncResourceType, FieldSpec[]> = {
  TRANSACTION: [
    { label: 'Tipo', local: 'type', format: (value) => TYPE_LABELS[String(value)] ?? text(value) },
    { label: 'Valor', local: 'amount', format: money },
    { label: 'Descrição', local: 'description', format: text },
    { label: 'Data', local: 'date', format: date },
    { label: 'Categoria', local: 'categoryId', server: 'category.name', format: text },
    { label: 'Conta', local: 'accountId', server: 'account.name', format: text },
    { label: 'Forma de pagamento', local: 'paymentMethod', format: PAYMENT },
    { label: 'Observações', local: 'notes', format: text },
  ],
  BUDGET: [
    { label: 'Mês', local: 'month', format: text },
    { label: 'Categoria', local: 'categoryId', server: 'category.name', format: text },
    { label: 'Limite', local: 'limitAmount', format: money },
  ],
  GOAL: [
    { label: 'Nome', local: 'name', format: text },
    { label: 'Valor alvo', local: 'targetAmount', format: money },
    { label: 'Valor atual', local: 'currentAmount', format: money },
    { label: 'Data alvo', local: 'targetDate', format: date },
    { label: 'Arquivada', local: 'archived', format: bool },
  ],
  WISHLIST_ITEM: [
    { label: 'Nome', local: 'name', format: text },
    { label: 'Observações', local: 'notes', format: text },
    { label: 'Categoria', local: 'categoryId', server: 'category.name', format: text },
    { label: 'Preço de referência', local: 'referencePrice', format: money },
    { label: 'Preço alvo', local: 'targetPrice', format: money },
    { label: 'Prioridade', local: 'priority', format: text },
    { label: 'Data desejada', local: 'desiredDate', format: date },
    { label: 'Situação', local: 'status', format: text },
  ],
  PURCHASE_OPTION: [
    { label: 'Loja', local: 'merchant', format: text },
    { label: 'Forma de pagamento', local: 'kind', format: (value) => KIND_LABELS[String(value)] ?? text(value) },
    { label: 'Preço', local: 'basePrice', format: money },
    { label: 'Frete', local: 'shipping', format: money },
    { label: 'Taxas', local: 'fees', format: money },
    { label: 'Parcelas', local: 'installmentCount', format: integer },
    { label: 'Valor da parcela', local: 'installmentAmount', format: money },
    { label: 'Cartão', local: 'creditCardId', server: 'creditCardName', format: text },
    { label: 'Observações', local: 'notes', format: text },
  ],
  PRICE_SNAPSHOT: [
    { label: 'Loja', local: 'merchant', format: text },
    { label: 'Forma de pagamento', local: 'paymentKind', format: (value) => KIND_LABELS[String(value)] ?? text(value) },
    { label: 'Preço', local: 'basePrice', format: money },
    { label: 'Frete', local: 'shipping', format: money },
    { label: 'Taxas', local: 'fees', format: money },
    { label: 'Parcelas', local: 'installmentCount', format: integer },
    { label: 'Valor da parcela', local: 'installmentAmount', format: money },
    { label: 'Data da observação', local: 'observedOn', format: date },
    { label: 'Endereço', local: 'offerUrl', format: text },
    { label: 'Observações', local: 'notes', format: text },
  ],
}

/** Payload keys holding a server id that has a human name elsewhere. */
const REFERENCE_FIELDS = new Set(['categoryId', 'accountId'])

function read(source: Record<string, unknown> | null, path: string): unknown {
  if (!source) return undefined
  return path.split('.').reduce<unknown>((value, key) => {
    if (value && typeof value === 'object') {
      return (value as Record<string, unknown>)[key]
    }
    return undefined
  }, source)
}

function validCurrency(source: Record<string, unknown> | null | undefined): CurrencyCode | null {
  const value = source?.currency
  return isCurrencyCode(value) ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * A DELETE of a purchase option queues an empty payload, so there is no item
 * reference to follow. The only remaining link is the option's own id, which a
 * cached wishlist item detail lists under `options`. Matching is by that id:
 * taking "the first item" would put one item's currency on another's amounts.
 */
function currencyOfItemOwningOption(client: QueryClient, optionId: number): CurrencyCode | null {
  for (const [, data] of client.getQueriesData<unknown>({ queryKey: ['wishlist'] })) {
    if (!isRecord(data) || !Array.isArray(data.options)) continue
    const owns = data.options.some((option) => isRecord(option) && option.id === optionId)
    if (owns) return validCurrency(data)
  }
  return null
}

/** A cached item, found by its server id: the detail first, then the list. */
function cachedItemCurrency(
  client: QueryClient,
  serverId: number,
  wishlist: unknown,
): CurrencyCode | null {
  const detail = client.getQueryData<unknown>(['wishlist', serverId])
  const fromDetail = isRecord(detail) ? validCurrency(detail) : null
  if (fromDetail) return fromDetail
  if (Array.isArray(wishlist)) {
    const match = wishlist.find((candidate) => isRecord(candidate) && candidate.id === serverId)
    if (isRecord(match)) return validCurrency(match)
  }
  return null
}

/**
 * An item that only exists in the queue is denominated in what its CREATE says
 * now (see `queuedCurrency`). That is the latest revision, because revising an
 * entry replaces it in place, so a parent revised from reais to yen reads as
 * yen.
 */
function queuedItemCurrency(
  entries: readonly OutboxEntry[],
  clientResourceId: string,
): CurrencyCode | null {
  const parent = entries.find(
    (candidate) =>
      candidate.resourceType === 'WISHLIST_ITEM' &&
      candidate.operation === 'CREATE' &&
      candidate.clientResourceId === clientResourceId,
  )
  return parent ? queuedCurrency(parent) : null
}

interface QueueView {
  entries: readonly OutboxEntry[]
  mappings: readonly ResourceMapping[]
}

/**
 * Purchase options and price snapshots carry no currency in the API: they are
 * denominated in their wishlist item's. The item is addressed by its server id
 * or, when it was created offline, by its client resource id; that one is
 * followed through the queued CREATE (the item is still waiting) or through the
 * mapping replay recorded (the item now exists on the server). The server item
 * comes from a cached detail when there is one, otherwise from the subscribed
 * wishlist list (`wishlist`), which is what keeps this working when nothing
 * else holds the cache open. The web types do not declare `currency` on the
 * item, but the API returns it, so it is read as unknown and validated.
 *
 * Null means the parent cannot be found yet. Callers that save must wait; no
 * guess is made here.
 */
function parentCurrency(
  client: QueryClient,
  entry: OutboxEntry,
  wishlist: unknown,
  queue: QueueView,
): CurrencyCode | null {
  const item = entry.payload.item
  if (!isRecord(item)) {
    // No reference to follow. Only an option can be traced back by its own id;
    // a price snapshot would need the price-history page cache, so it stays on
    // the legacy rule.
    const optionId = entry.target.serverId
    return entry.resourceType === 'PURCHASE_OPTION' && typeof optionId === 'number'
      ? currencyOfItemOwningOption(client, optionId)
      : null
  }
  if (typeof item.serverId === 'number') {
    const found = cachedItemCurrency(client, item.serverId, wishlist)
    if (found) return found
  }
  const clientResourceId = item.clientResourceId
  if (typeof clientResourceId !== 'string') return null

  const queued = queuedItemCurrency(queue.entries, clientResourceId)
  if (queued) return queued
  const mapping = queue.mappings.find(
    (candidate) =>
      candidate.resourceType === 'WISHLIST_ITEM' && candidate.clientResourceId === clientResourceId,
  )
  return mapping ? cachedItemCurrency(client, mapping.serverId, wishlist) : null
}

/** Same set as the vault's: these are denominated by their parent item, never the base. */
const CHILD_RESOURCES: ReadonlySet<SyncResourceType> = new Set(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'])

/** A transaction on an account is denominated in that account's currency. */
function accountOf(entry: OutboxEntry): number | null {
  const id = entry.resourceType === 'TRANSACTION' ? entry.payload.accountId : null
  return typeof id === 'number' ? id : null
}

/**
 * An edit of a server record is in the currency that record has, which the
 * server never changes; the base says nothing about it. A create has no record
 * yet, a budget is always in the base, and a base-currency refusal asks for the
 * amounts in the new base.
 */
function keepsRecordCurrency(entry: OutboxEntry): boolean {
  return (
    !CHILD_RESOURCES.has(entry.resourceType) &&
    entry.resourceType !== 'BUDGET' &&
    entry.operation !== 'CREATE' &&
    entry.conflict?.conflictType !== 'BASE_CURRENCY_CHANGED'
  )
}

/** The server id of the record a change is about, once one was assigned. */
function recordServerId(entry: OutboxEntry, mappings: readonly ResourceMapping[]): number | null {
  const id =
    entry.target.serverId ?? mappings.find((mapping) => sameResource(mapping, entry))?.serverId
  return id != null && !isLocalId(id) ? id : null
}

/** The currency of the row with this id, in a cached or fetched list. */
function currencyInList(list: unknown, id: number): CurrencyCode | null {
  if (!Array.isArray(list)) return null
  const row = list.find((candidate) => isRecord(candidate) && candidate.id === id)
  return isRecord(row) ? validCurrency(row) : null
}

/** A transaction read on its own, or one of the pages already cached. */
function savedTransaction(
  client: QueryClient,
  id: number,
  fetched: unknown,
): Record<string, unknown> | null {
  if (isRecord(fetched) && fetched.id === id) return fetched
  for (const [, data] of client.getQueriesData<unknown>({ queryKey: ['transactions'] })) {
    if (!isRecord(data) || !Array.isArray(data.content)) continue
    const row = data.content.find((candidate) => isRecord(candidate) && candidate.id === id)
    if (isRecord(row)) return row
  }
  return null
}

/** An edit of a transaction that already has a currency of its own. */
function editsTransaction(entry: OutboxEntry): boolean {
  return entry.resourceType === 'TRANSACTION' && keepsRecordCurrency(entry)
}

function refusedForAccount(entry: OutboxEntry): boolean {
  return editsTransaction(entry) && entry.lastError?.code === 'ACCOUNT_CURRENCY_MISMATCH'
}

/**
 * An edit of a transaction the server already has. Only its record says what
 * currency it is in: the account on the edit may be one it is being moved to.
 */
function editsSavedTransaction(entry: OutboxEntry, mappings: readonly ResourceMapping[]): boolean {
  return editsTransaction(entry) && recordServerId(entry, mappings) !== null
}

/**
 * The account the record had before this edit (null: none), from the server
 * snapshot, the saved record or its queued creation. Undefined when unknown.
 */
function savedAccountId(
  client: QueryClient,
  entry: OutboxEntry,
  snapshot: Record<string, unknown> | null,
  fetched: unknown,
  queue: QueueView,
): number | null | undefined {
  const id = recordServerId(entry, queue.mappings)
  if (id === null) {
    const created = queue.entries.find(
      (candidate) => candidate.operation === 'CREATE' && sameResource(candidate, entry),
    )
    return created ? accountOf(created) : undefined
  }
  const saved = snapshot && 'account' in snapshot ? snapshot : savedTransaction(client, id, fetched)
  if (!saved) return undefined
  return isRecord(saved.account) && typeof saved.account.id === 'number' ? saved.account.id : null
}

interface Records {
  wishlist: unknown
  goals: unknown
  transaction: unknown
}

function recordCurrency(
  client: QueryClient,
  entry: OutboxEntry,
  records: Records,
  queue: QueueView,
  accounts: readonly Account[],
): CurrencyCode | null {
  const id = recordServerId(entry, queue.mappings)
  if (id === null) {
    // Its creation is still queued: what that one says.
    const created = queue.entries.find(
      (candidate) => candidate.operation === 'CREATE' && sameResource(candidate, entry),
    )
    if (!created) return null
    const named = validCurrency(created.payload)
    if (named) return named
    const accountId = accountOf(created)
    if (accountId === null) return queuedCurrency(created)
    return accounts.find((account) => account.id === accountId)?.currency ?? null
  }
  if (entry.resourceType === 'WISHLIST_ITEM') {
    return cachedItemCurrency(client, id, records.wishlist)
  }
  if (entry.resourceType === 'GOAL') return currencyInList(records.goals, id)
  const saved = savedTransaction(client, id, records.transaction)
  return saved ? validCurrency(saved) : null
}

/**
 * Server snapshot, then the queued payload, then the owner of the amounts: the
 * parent item for a child, the record itself for an edit of a server record
 * (a transaction moved to another account included), the account of any other
 * transaction that names one, the observed base currency for the rest. Null
 * when the owner is not known: the base never stands in for an account or a
 * record that is not loaded, nor an account for a saved record.
 *
 * A real BASE_CURRENCY_CHANGED refusal carries no snapshot, and writes never
 * put a currency in a root payload, so without the base this would fall to
 * reais for an account that has just moved to yen.
 */
function resolveCurrency(
  client: QueryClient,
  entry: OutboxEntry,
  snapshot: Record<string, unknown> | null,
  records: Records,
  base: CurrencyCode | undefined,
  queue: QueueView,
  accounts: readonly Account[],
): CurrencyCode | null {
  const accountId = accountOf(entry)
  const accountCurrency = accounts.find((account) => account.id === accountId)?.currency
  const owner = CHILD_RESOURCES.has(entry.resourceType)
    ? parentCurrency(client, entry, records.wishlist, queue)
    : editsTransaction(entry) && accountId !== null
      ? // The record's currency, never the one of an account it was moved to.
        // The account stands in only for a record still waiting in the queue.
        (recordCurrency(client, entry, records, queue, accounts) ??
        (refusedForAccount(entry) || editsSavedTransaction(entry, queue.mappings)
          ? null
          : (accountCurrency ?? null)))
    : accountId !== null
      ? (accountCurrency ?? null)
      : keepsRecordCurrency(entry)
        ? recordCurrency(client, entry, records, queue, accounts)
        : (base ?? null)
  return validCurrency(snapshot) ?? validCurrency(entry.payload) ?? owner
}

/**
 * The currency an entry's amounts are shown in.
 *
 * Subscribed, not just read: a one-off cache read never re-renders when the
 * wishlist or the settings arrive, and the entry is garbage-collected while
 * nobody observes it. This is for reading only (the comparison): it falls back
 * to reais for a legacy ROOT entry, which a save must never do. Null while a
 * child's parent (or a new root's base) is not known: draw plain numbers.
 */
export function useEntryCurrency(entry: OutboxEntry): CurrencyCode | null {
  return useEntryCurrencyState(entry).currency
}

export interface EntryCurrencyState {
  /**
   * What to draw amounts in: `resolved`, or reais for a legacy root entry
   * nothing names. Null when the denomination is awaited (`awaitingParent` or
   * `awaitingBase`): there is no currency to show, and none may be invented.
   */
  currency: CurrencyCode | null
  /**
   * The currency something actually names (snapshot, payload, parent item or
   * base), or null. This is the one denomination a save passes on: the legacy
   * reais of `currency` are never stamped.
   */
  resolved: CurrencyCode | null
  /**
   * A child item whose parent's currency is not known yet (still loading, or
   * not in any cache). Its amounts have no denomination to be typed in.
   */
  awaitingParent: boolean
  /**
   * A root CREATE, or a stamped budget write, that follows the base while no
   * base is known (settings not cached and not reachable).
   */
  awaitingBase: boolean
  /**
   * An edit of a server record whose currency is not known. Only a transaction
   * queued without any stamp keeps the legacy reais reading instead.
   */
  awaitingRecord: boolean
  /** `awaitingRecord` because reading the saved transaction failed. */
  unreadableRecord: boolean
  /**
   * A transaction on an account whose currency is not known: the accounts are
   * still loading, or none of them is it.
   */
  awaitingAccount: boolean
  /** Set when the edit moves a transaction to an account it cannot go to. */
  droppedAccount: { savedAccountId: number | null; chosenCurrency: CurrencyCode | null } | null
  /**
   * True when nothing on the entry names its currency, it is a root resource
   * without an account and it keeps no record's currency, so the amounts are in
   * whatever the base is right now. Only then is the base on screen the one
   * that matters.
   */
  followsBase: boolean
  /** The base is being re-read from the server right now. */
  checkingBase: boolean
}

/** `useEntryCurrency` plus what the edit form needs to keep the denomination honest. */
export function useEntryCurrencyState(entry: OutboxEntry): EntryCurrencyState {
  const queryClient = useQueryClient()
  const vault = useOptionalVault()
  const wishlist = useWishlist()
  const snapshot = entry.conflict?.serverSnapshot ?? null
  const accounts = useAccounts()
  const keepsRecord = keepsRecordCurrency(entry)
  const followsBase =
    !CHILD_RESOURCES.has(entry.resourceType) &&
    !keepsRecord &&
    accountOf(entry) === null &&
    validCurrency(snapshot) === null &&
    validCurrency(entry.payload) === null
  // The records an edit can take its currency from, read only when it has to.
  const goals = useGoals(entry.resourceType === 'GOAL')
  const transactionId =
    entry.resourceType === 'TRANSACTION' &&
    keepsRecord &&
    (accountOf(entry) !== null ||
      (validCurrency(snapshot) === null && validCurrency(entry.payload) === null))
      ? recordServerId(entry, vault?.mappings ?? [])
      : null
  const transaction = useQuery({
    // Under 'transactions', so it is refreshed with them; a number in place of
    // the filters keeps it out of the offline copy.
    queryKey: ['transactions', transactionId],
    queryFn: () => api.get<unknown>(`/transactions/${transactionId}`),
    enabled: transactionId !== null && vault?.state !== 'UNLOCKED_OFFLINE',
  })
  // Same cache entry as the settings screen; only the denomination is read.
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
    // A base this entry depends on is never trusted from a 30 s old cache: the
    // form must show what a save will stamp. Offline there is no server to ask.
    ...(followsBase ? { staleTime: 0 } : {}),
    enabled: vault?.state !== 'UNLOCKED_OFFLINE',
  })
  const resolved = resolveCurrency(
    queryClient,
    entry,
    snapshot,
    { wishlist: wishlist.data, goals: goals.data, transaction: transaction.data },
    observedBaseCurrency(settings.data),
    { entries: vault?.entries ?? [], mappings: vault?.mappings ?? [] },
    accounts.data ?? [],
  )
  const awaitingParent = resolved === null && CHILD_RESOURCES.has(entry.resourceType)
  const awaitingBase =
    resolved === null &&
    followsBase &&
    (entry.operation === 'CREATE' || (entry.resourceType === 'BUDGET' && !!entry.baseCurrency))
  const chosenId = accountOf(entry)
  const refused = refusedForAccount(entry)
  const recordOnly = refused || editsSavedTransaction(entry, vault?.mappings ?? [])
  const awaitingAccount = resolved === null && chosenId !== null && !recordOnly
  const awaitingRecord =
    resolved === null &&
    keepsRecord &&
    (refused ||
      (chosenId !== null && recordOnly) ||
      (chosenId === null && !(entry.resourceType === 'TRANSACTION' && !entry.baseCurrency)))
  const awaiting = awaitingParent || awaitingBase || awaitingAccount || awaitingRecord
  // A move to an account of another currency can only be refused: the way out
  // is to send the edit with the account the record already had.
  let droppedAccount: EntryCurrencyState['droppedAccount'] = null
  if (editsTransaction(entry) && chosenId !== null && resolved !== null) {
    const chosen = accounts.data?.find((account) => account.id === chosenId)?.currency
    const saved = savedAccountId(queryClient, entry, snapshot, transaction.data, {
      entries: vault?.entries ?? [],
      mappings: vault?.mappings ?? [],
    })
    if (saved !== undefined && saved !== chosenId && (refused || (chosen && chosen !== resolved))) {
      droppedAccount = {
        savedAccountId: saved,
        chosenCurrency: chosen !== resolved ? (chosen ?? null) : null,
      }
    }
  }
  return {
    droppedAccount,
    currency: resolved ?? (awaiting ? null : LEGACY_CURRENCY),
    resolved,
    awaitingParent,
    awaitingBase,
    awaitingRecord,
    unreadableRecord: awaitingRecord && transaction.isError,
    awaitingAccount,
    followsBase,
    // 'paused' (browser offline) is not a pending answer: nothing is coming.
    checkingBase: followsBase && settings.fetchStatus === 'fetching',
  }
}

export default function ConflictComparison({ entry }: { entry: OutboxEntry }) {
  const { currency, awaitingParent, awaitingBase, awaitingAccount, awaitingRecord } =
    useEntryCurrencyState(entry)
  const noteId = useId()
  // Without a denomination the amounts are bare numbers; say so beside them.
  const awaitingNote = awaitingParent
    ? 'Valores sem moeda: aguardando a moeda do item.'
    : awaitingBase
      ? 'Valores sem moeda: aguardando a moeda base.'
      : awaitingAccount
        ? 'Valores sem moeda: aguardando a moeda da conta.'
        : awaitingRecord
          ? 'Valores sem moeda: aguardando a moeda do registro.'
          : null
  // The queued payload stores references as ids, because that is what the
  // server resolves. Showing "5" next to "Alimentação" would both read as
  // nonsense and mark every referenced field as changed, so the ids are
  // resolved back to names here, from the same lists the forms used.
  const categories = useCategories()
  const accounts = useAccounts()
  const names = useMemo(() => {
    const resolved = new Map<string, string>()
    for (const category of categories.data ?? []) resolved.set(`categoryId:${category.id}`, category.name)
    for (const account of accounts.data ?? []) resolved.set(`accountId:${account.id}`, account.name)
    return resolved
  }, [accounts.data, categories.data])

  const conflict = entry.conflict
  if (!conflict) return null
  const snapshot = conflict.serverSnapshot
  const fields = FIELDS[entry.resourceType]

  const rows = fields.map((field) => {
    const raw = read(entry.payload, field.local)
    const resolved = REFERENCE_FIELDS.has(field.local) && raw != null
      ? names.get(`${field.local}:${String(raw)}`)
      : undefined
    const localValue = resolved ?? field.format(raw, currency)
    const serverValue = snapshot
      ? field.format(read(snapshot, field.server ?? field.local), currency)
      : '—'
    return { label: field.label, localValue, serverValue, changed: localValue !== serverValue }
  })

  return (
    <div className="sync-comparison">
      <p className="sync-conflict-detail">{conflict.detail}</p>
      {snapshot && awaitingNote && (
        <p id={noteId} className="sync-note" role="status">
          {awaitingNote}
        </p>
      )}
      {snapshot ? (
        // The scroll container is a wrapper, never the table itself: giving a
        // <table> `display: block` strips its row and column semantics in
        // several screen readers, which is precisely the information this
        // comparison exists to convey.
        <div
          className="sync-comparison-scroll"
          tabIndex={0}
          role="group"
          aria-label="Comparação de valores"
          aria-describedby={awaitingNote ? noteId : undefined}
        >
        {/* Below 640px the stylesheet turns each row into a block (display: grid),
            which several screen readers answer by dropping the table semantics.
            The roles are written out so the table, rows and cells survive that.
            `data-label` is the caption each value shows when the header row is
            hidden; it repeats the column headers below, verbatim. */}
        <table className="data sync-comparison-table" role="table">
          <caption className="visually-hidden">
            Comparação entre o valor salvo no servidor e a alteração feita offline
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">Campo</th>
              <th scope="col" role="columnheader">Valor salvo no servidor</th>
              <th scope="col" role="columnheader">Alteração feita offline</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map((row) => (
              <tr
                key={row.label}
                role="row"
                className={row.changed ? 'sync-row-changed' : undefined}
              >
                <th scope="row" role="rowheader">{row.label}</th>
                <td role="cell" data-label="Valor salvo no servidor">
                  {row.serverValue}
                  {/* Difference is announced in text, never by colour alone. */}
                  {row.changed && <span className="visually-hidden"> (diferente)</span>}
                </td>
                <td role="cell" data-label="Alteração feita offline">
                  <strong>{row.localValue}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : (
        <p className="sync-note">
          O servidor não enviou uma versão para comparar. Sua alteração offline está listada abaixo.
        </p>
      )}
      <details className="sync-technical">
        <summary>Detalhes técnicos</summary>
        <p>
          Versão local: {conflict.localBaseVersion ?? '—'} · Versão no servidor:{' '}
          {conflict.serverVersion ?? '—'}
        </p>
      </details>
    </div>
  )
}
