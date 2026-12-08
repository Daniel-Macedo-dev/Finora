import type { QueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { OfflineQuery } from './vaultCrypto'

const ALLOWED_ROOTS = new Set([
  'dashboard', 'accounts', 'transactions', 'credit-cards', 'budgets',
  'commitments', 'forecast', 'goals', 'wishlist', 'notifications',
  'settings', 'notification-preferences',
  // Offline forms for transactions, budgets and wishlist items all need the
  // owner's own categories; without them those forms cannot be rendered at all.
  'categories',
])

/**
 * How many wishlist items keep a full detail copy offline.
 *
 * Persisting every item's detail and history would grow without bound with the
 * wishlist itself. Only recently viewed items are kept — those are the ones a
 * user is plausibly about to record an option or an observation against.
 */
export const MAX_PREPARED_WISHLIST_DETAILS = 10

/** First page of observations per prepared item; never the whole series. */
export const MAX_PREPARED_HISTORY_PER_ITEM = 50

export function isAllowedOfflineKey(key: readonly unknown[]): boolean {
  if (typeof key[0] !== 'string' || !ALLOWED_ROOTS.has(key[0])) return false
  if (key[0] === 'transactions') {
    const filters = key[1] as { page?: number } | undefined
    return !!filters && filters.page === 0
  }
  if (key[0] === 'forecast') return key[1] === 90 && key[2] === null
  if (key[0] === 'notifications') return key[1] === 'ACTIVE' && key[2] === 0 && key[3] === 20
  if (key[0] === 'credit-cards') return key.length === 1
  if (key[0] === 'wishlist') {
    // The list itself, one item's detail, or that item's first history page.
    if (key.length === 1) return true
    if (typeof key[1] !== 'number') return false
    if (key.length === 2) return true
    return key[2] === 'price-history' && key[3] === 0
  }
  if (key[0] === 'commitments') return key.length === 1 || (key[1] === 'upcoming' && key[2] === 3)
  return true
}

export function serializeAllowedQueries(queryClient: QueryClient): OfflineQuery[] {
  const details: OfflineQuery[] = []
  const rest: OfflineQuery[] = []
  for (const query of queryClient.getQueryCache().getAll()) {
    if (
      !isAllowedOfflineKey(query.queryKey) ||
      query.state.status !== 'success' ||
      query.state.data === undefined
    ) {
      continue
    }
    const persisted = {
      queryKey: query.queryKey,
      data: query.state.data,
      dataUpdatedAt: query.state.dataUpdatedAt,
    }
    const itemScoped = query.queryKey[0] === 'wishlist' && query.queryKey.length > 1
    if (itemScoped) {
      details.push(persisted)
    } else {
      rest.push(persisted)
    }
  }
  // Recency decides which item details survive the bound: most recently
  // updated first, then truncated.
  details.sort((left, right) => right.dataUpdatedAt - left.dataUpdatedAt)
  const kept = new Set<number>()
  const boundedDetails: OfflineQuery[] = []
  for (const detail of details) {
    const itemId = detail.queryKey[1] as number
    if (!kept.has(itemId)) {
      if (kept.size >= MAX_PREPARED_WISHLIST_DETAILS) continue
      kept.add(itemId)
    }
    boundedDetails.push(detail)
  }
  return [...rest, ...boundedDetails]
}

export const SETTINGS_KEY = ['settings'] as const

/**
 * Keeps the cached settings for as long as the cache lives. The outbox stamps
 * the base currency it reads from there, and with no observer on a page
 * (budgets, goals, wishlist) the entry would be collected after the default
 * 5 min gcTime while the vault stays unlocked for 15.
 */
export function keepSettingsCached(queryClient: QueryClient): void {
  queryClient.setQueryDefaults(SETTINGS_KEY, { gcTime: Infinity })
}

/** The one fetcher for settings, shared by the dataset, edit-and-retry and refreshes. */
const fetchSettings = () => api.get('/settings')

/**
 * Always attempts the request. With the default networkMode 'online', a dead
 * link (the browser offline while the vault is still UNLOCKED_ONLINE) makes
 * query-core pause the fetch forever instead of failing, so the cache fallback
 * and the never-throwing refresh would both hang.
 */
const settingsFetch = {
  queryKey: SETTINGS_KEY,
  queryFn: fetchSettings,
  staleTime: 0,
  networkMode: 'always',
} as const

/**
 * The settings to read the base currency from.
 *
 * Online it asks the server (never trusting a cached copy, which can be stale
 * with no observer to refetch it); offline it keeps the cached value. A failed
 * fetch falls back to the cache, and no cache yields undefined: the caller then
 * stamps no base at all.
 */
export async function readCurrentSettings(
  queryClient: QueryClient,
  online: boolean,
): Promise<unknown> {
  if (online) {
    try {
      return await queryClient.fetchQuery(settingsFetch)
    } catch {
      // Fall through to whatever is cached.
    }
  }
  return queryClient.getQueryData(SETTINGS_KEY)
}

/**
 * Drops an unobserved settings entry and refetches it in the background.
 *
 * `invalidateQueries` only refetches observed queries, and with gcTime Infinity
 * an unobserved entry would otherwise stay pinned at its stale value. Never
 * throws: a failed refresh leaves the cache empty rather than stale.
 */
export function refreshSettingsInBackground(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: SETTINGS_KEY, exact: true, type: 'inactive' })
  void queryClient.fetchQuery(settingsFetch).catch(() => {})
}

export interface HydrateOptions {
  /**
   * Hydrate the settings from the snapshot. False when unlocking online: the
   * cache may already hold a fresher server value, and with gcTime Infinity a
   * stale snapshot would then never go away.
   */
  includeSettings?: boolean
}

export function hydrateAllowedQueries(
  queryClient: QueryClient,
  queries: OfflineQuery[],
  { includeSettings = true }: HydrateOptions = {},
): void {
  // Registered before the data is set so a new entry is built with it.
  keepSettingsCached(queryClient)
  const isSettings = (key: readonly unknown[]) => key[0] === SETTINGS_KEY[0]
  if (includeSettings && queries.some((query) => isSettings(query.queryKey))) {
    // An existing unobserved entry was built with the previous gcTime and has
    // its collection timer armed; defaults do not touch either. Rebuilding it
    // clears the timer. An observed entry is left alone.
    queryClient.removeQueries({ queryKey: SETTINGS_KEY, exact: true, type: 'inactive' })
  }
  for (const query of queries) {
    if (!isAllowedOfflineKey(query.queryKey)) continue
    if (!includeSettings && isSettings(query.queryKey)) continue
    queryClient.setQueryData(query.queryKey, query.data, { updatedAt: query.dataUpdatedAt })
  }
}

export async function fetchOfflineDataset(queryClient: QueryClient, month: string): Promise<void> {
  const requests: Array<[readonly unknown[], string]> = [
    [['dashboard', month], `/dashboard?month=${month}`],
    [['accounts'], '/accounts'],
    // All three keys, because `useCategories(type)` caches per type and the
    // forms that queue offline ask for a type: the transaction form for the
    // type being entered, the budget and wishlist forms for EXPENSE. Caching
    // only the untyped list left every one of those selects empty offline, and
    // a category is required, so nothing could be queued at all.
    [['categories', 'all'], '/categories'],
    [['categories', 'EXPENSE'], '/categories?type=EXPENSE'],
    [['categories', 'INCOME'], '/categories?type=INCOME'],
    [['transactions', { month, page: 0 }], `/transactions?month=${month}&page=0&size=20`],
    [['credit-cards'], '/credit-cards'],
    [['budgets', month], `/budgets?month=${month}`],
    [['commitments'], '/commitments'],
    [['commitments', 'upcoming', 3], '/commitments/upcoming?months=3'],
    [['forecast', 90, null], '/forecast?days=90'],
    [['goals'], '/goals'],
    [['wishlist'], '/wishlist'],
    [['notifications', 'ACTIVE', 0, 20], '/notifications?filter=ACTIVE&page=0&size=20'],
    [['notification-preferences'], '/notification-preferences'],
  ]
  await Promise.all([
    ...requests.map(([queryKey, path]) =>
      queryClient.fetchQuery({ queryKey, queryFn: () => api.get(path) }),
    ),
    queryClient.fetchQuery({ queryKey: SETTINGS_KEY, queryFn: fetchSettings }),
  ])
}
