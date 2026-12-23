import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, queryString } from '../../lib/api'
import { invalidateAfterRefusal, invalidateFinancialData } from '../../lib/financialData'
import { useGuardedMutation } from '../../lib/singleFlight'
import { useKeepPreviousData } from '../../offline/accountCache'
import type {
  BatchConversionResponse,
  BatchConvertRequest,
  Conversion,
  ConversionInventoryResponse,
  ConversionPreview,
  ConvertRequest,
  InventoryFilters,
  PreviewRequest,
} from './types'

const PAGE_SIZE = 20

export function useConversionInventory(filters: InventoryFilters) {
  const keepPreviousData = useKeepPreviousData()
  return useQuery({
    queryKey: ['legacy-conversions', 'inventory', filters],
    queryFn: () =>
      api.get<ConversionInventoryResponse>(
        `/legacy-conversions${queryString({
          month: filters.month,
          from: filters.from,
          to: filters.to,
          categoryId: filters.categoryId,
          minAmount: filters.minAmount,
          maxAmount: filters.maxAmount,
          state: filters.state,
          page: filters.page,
          size: PAGE_SIZE,
        })}`,
      ),
    // A filter change keeps the previous page on screen while the next one
    // loads, so the filter bar (and the text being typed in it) stays mounted.
    placeholderData: keepPreviousData,
  })
}

export function useConversion(conversionId: number | null) {
  return useQuery({
    queryKey: ['legacy-conversions', 'detail', conversionId],
    queryFn: () => api.get<Conversion>(`/legacy-conversions/${conversionId}`),
    enabled: conversionId !== null,
  })
}

/**
 * Deterministic preview, fetched on demand as the user adjusts card, date and
 * installments. A mutation (not a query): each call is an explicit
 * recalculation and never persists anything.
 */
export function useConversionPreview() {
  return useMutation({
    mutationFn: (request: PreviewRequest) =>
      api.post<ConversionPreview>('/legacy-conversions/preview', request),
  })
}

/*
 * A conversion (or its reversal) moves the expense between the source month and
 * invoice months, so it is a change to money like any other.
 */

export function useConvertLegacy() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: (request: ConvertRequest) =>
      api.post<Conversion>('/legacy-conversions', request),
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}

export function useReverseConversion() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: ({ id, reason }: { id: number; reason?: string }) =>
      api.post<Conversion>(`/legacy-conversions/${id}/reverse`, reason ? { reason } : {}),
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}

export function useBatchConvert() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: (request: BatchConvertRequest) =>
      api.post<BatchConversionResponse>('/legacy-conversions/batch', request),
    // A batch commits per item, so even a response with failures may have
    // persisted successes — refresh on settle, not only on full success.
    onSettled: (_data, error) => {
      if (error) void invalidateAfterRefusal(queryClient, 'legacy-conversions', 'credit-cards')
      else invalidateFinancialData(queryClient)
    },
  })
}
