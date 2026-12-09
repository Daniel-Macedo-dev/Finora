import { useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { formatDate } from '../../lib/format'
import { isCurrencyCode, formatMoney, type CurrencyCode } from '../../lib/money'
import { SETTINGS_KEY } from '../../offline/queryPersistence'
import { useOptionalVault } from '../../offline/VaultProvider'
import { observedBaseCurrency } from '../../offline/outbox/queue'
import { useAccounts, useCategories } from '../shared/api'
import { useWishlist } from '../wishlist/api'
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '../shared/types'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'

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
 * Legacy pre-multi-currency rule: every amount queued before currency existed
 * was in reais, so a conflict whose resource currency cannot be found anywhere
 * (old payload, a parent that only lives in the queue, a DELETE whose empty
 * payload names no parent and no cached item owns the option) is read as BRL.
 * A price snapshot DELETE with an empty payload also lands here: only the
 * price-history page cache would hold its parent. This is the only BRL
 * fallback here.
 */
const LEGACY_CURRENCY: CurrencyCode = 'BRL'

type Formatter = (value: unknown, currency: CurrencyCode) => string

const money: Formatter = (value, currency) =>
  value == null || value === '' ? '—' : formatMoney(Number(value), currency)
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

/**
 * Purchase options and price snapshots carry no currency in the API: they are
 * denominated in their wishlist item's. The item comes from a cached detail
 * when there is one, otherwise from the subscribed wishlist list (`wishlist`),
 * which is what keeps this working when nothing else holds the cache open. The
 * web types do not declare `currency` on the item, but the API returns it, so
 * it is read as unknown and validated.
 */
function parentCurrency(
  client: QueryClient,
  entry: OutboxEntry,
  wishlist: unknown,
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
  const serverId = item.serverId
  if (typeof serverId !== 'number') return null

  const detail = client.getQueryData<unknown>(['wishlist', serverId])
  const fromDetail = isRecord(detail) ? validCurrency(detail) : null
  if (fromDetail) return fromDetail
  if (Array.isArray(wishlist)) {
    const match = wishlist.find((candidate) => isRecord(candidate) && candidate.id === serverId)
    if (isRecord(match)) return validCurrency(match)
  }
  return null
}

const CHILD_RESOURCES: ReadonlySet<SyncResourceType> = new Set(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'])

/**
 * Server snapshot, then the queued payload, then the owner of the amounts: the
 * parent item for a child, the observed base currency for a root resource.
 *
 * A real BASE_CURRENCY_CHANGED refusal carries no snapshot, and writes never
 * put a currency in a root payload, so without the base this would fall to
 * reais for an account that has just moved to yen. The base is the same one
 * `reviseAndRetry` stamps on the revised entry.
 */
function resolveCurrency(
  client: QueryClient,
  entry: OutboxEntry,
  snapshot: Record<string, unknown> | null,
  wishlist: unknown,
  base: CurrencyCode | undefined,
): CurrencyCode {
  const owner = CHILD_RESOURCES.has(entry.resourceType)
    ? parentCurrency(client, entry, wishlist)
    : (base ?? null)
  return validCurrency(snapshot) ?? validCurrency(entry.payload) ?? owner ?? LEGACY_CURRENCY
}

/**
 * The currency an entry's amounts are denominated in.
 *
 * Subscribed, not just read: a one-off cache read never re-renders when the
 * wishlist or the settings arrive, and the entry is garbage-collected while
 * nobody observes it. Shared with the edit dialog so both speak the same
 * currency.
 */
export function useEntryCurrency(entry: OutboxEntry): CurrencyCode {
  return useEntryCurrencyState(entry).currency
}

export interface EntryCurrencyState {
  currency: CurrencyCode
  /**
   * True when nothing on the entry names its currency and it is a root
   * resource, so the amounts are in whatever the base is right now. Only then
   * does the base the form shows need to match the one a save will stamp.
   */
  followsBase: boolean
  /** The base is being re-read from the server right now. */
  checkingBase: boolean
}

/** `useEntryCurrency` plus what the edit form needs to keep the base honest. */
export function useEntryCurrencyState(entry: OutboxEntry): EntryCurrencyState {
  const queryClient = useQueryClient()
  const vault = useOptionalVault()
  const wishlist = useWishlist()
  const snapshot = entry.conflict?.serverSnapshot ?? null
  const followsBase =
    !CHILD_RESOURCES.has(entry.resourceType) &&
    validCurrency(snapshot) === null &&
    validCurrency(entry.payload) === null
  // Same cache entry as the settings screen; only the denomination is read.
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
    // A base this entry depends on is never trusted from a 30 s old cache: the
    // form must show what a save will stamp. Offline there is no server to ask.
    ...(followsBase ? { staleTime: 0 } : {}),
    enabled: vault?.state !== 'UNLOCKED_OFFLINE',
  })
  return {
    currency: resolveCurrency(
      queryClient,
      entry,
      snapshot,
      wishlist.data,
      observedBaseCurrency(settings.data),
    ),
    followsBase,
    // 'paused' (browser offline) is not a pending answer: nothing is coming.
    checkingBase: followsBase && settings.fetchStatus === 'fetching',
  }
}

export default function ConflictComparison({ entry }: { entry: OutboxEntry }) {
  const currency = useEntryCurrency(entry)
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
        >
        <table className="data sync-comparison-table">
          <caption className="visually-hidden">
            Comparação entre o valor salvo no servidor e a alteração feita offline
          </caption>
          <thead>
            <tr>
              <th scope="col">Campo</th>
              <th scope="col">Valor salvo no servidor</th>
              <th scope="col">Alteração feita offline</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={row.changed ? 'sync-row-changed' : undefined}>
                <th scope="row">{row.label}</th>
                <td>
                  {row.serverValue}
                  {/* Difference is announced in text, never by colour alone. */}
                  {row.changed && <span className="visually-hidden"> (diferente)</span>}
                </td>
                <td>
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
