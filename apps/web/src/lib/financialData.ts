import type { QueryClient } from '@tanstack/react-query'

/** Server data affected by a transaction write: lists plus every aggregate view. */
export function invalidateFinancialData(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ['transactions'] })
  queryClient.invalidateQueries({ queryKey: ['dashboard'] })
  queryClient.invalidateQueries({ queryKey: ['insights'] })
  queryClient.invalidateQueries({ queryKey: ['budgets'] })
  queryClient.invalidateQueries({ queryKey: ['accounts'] })
  queryClient.invalidateQueries({ queryKey: ['accounts-overview'] })
  queryClient.invalidateQueries({ queryKey: ['forecast'] })
  queryClient.invalidateQueries({ queryKey: ['reports'] })
}
