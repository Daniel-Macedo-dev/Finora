import type { Query, QueryClient } from '@tanstack/react-query'

/**
 * Every query root whose answer can change when money does: a transaction, a
 * card purchase, payment or adjustment, a balance. A write can start from the
 * frame over any page, so each one that may be on screen has to be asked for
 * again. `settings` is here for `baseCurrencyChangeable`.
 */
const DERIVED_FROM_MONEY = [
  'transactions',
  'dashboard',
  'insights',
  'budgets',
  'accounts',
  'accounts-overview',
  'forecast',
  'reports',
  'wishlist',
  'settings',
  'legacy-conversions',
  'statement-imports',
  'credit-cards',
  'commitments',
]

/**
 * What a write that was refused, or got no answer, still reads again: part of it
 * may have been saved. Each caller names what else it touches.
 */
const REREAD_AFTER_REFUSAL = [
  'transactions',
  'accounts',
  'budgets',
  'dashboard',
  'insights',
  'forecast',
]

/**
 * The link candidates under `commitments` are keyed by forecast and never shown
 * stale (`staleTime: 0`, `refetchOnMount: 'always'`): reading them again after a
 * change to money would only ask under the old key.
 */
function notLinkCandidates(query: Query) {
  return query.queryKey[0] !== 'commitments' || query.queryKey[2] !== 'link-candidates'
}

function invalidateRoots(
  queryClient: QueryClient,
  roots: string[],
  predicate?: (query: Query) => boolean,
) {
  return Promise.all(
    roots.map((root) => queryClient.invalidateQueries({ queryKey: [root], predicate })),
  )
}

/**
 * Settles once what is on screen has been read again.
 *
 * `except` is for the caller that has to treat that root its own way, such as a
 * list whose deleted record still has a mounted page under the same root.
 */
export function refetchFinancialData(queryClient: QueryClient, except?: string) {
  return invalidateRoots(
    queryClient,
    DERIVED_FROM_MONEY.filter((root) => root !== except),
    notLinkCandidates,
  )
}

/** The same, for a caller that does not wait. */
export function invalidateFinancialData(queryClient: QueryClient, except?: string): void {
  void refetchFinancialData(queryClient, except)
}

export function invalidateAfterRefusal(queryClient: QueryClient, ...also: string[]) {
  return invalidateRoots(queryClient, [...REREAD_AFTER_REFUSAL, ...also])
}
