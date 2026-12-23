import type { QueryClient } from '@tanstack/react-query'

/**
 * Every query root whose answer the server computes from transactions. A write
 * can start from the frame over any page, so each one that may be on screen has
 * to be asked for again. `settings` is here for `baseCurrencyChangeable`.
 */
const DERIVED_FROM_TRANSACTIONS = [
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
]

export function invalidateFinancialData(queryClient: QueryClient) {
  for (const root of DERIVED_FROM_TRANSACTIONS) {
    queryClient.invalidateQueries({ queryKey: [root] })
  }
}
