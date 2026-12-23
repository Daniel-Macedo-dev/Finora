import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { api, queryString, type PageResponse } from '../../lib/api'
import { useKeepPreviousData } from '../../offline/accountCache'
import type {
  ExchangeRate,
  ExchangeRateCreateRequest,
  ExchangeRateUpdateRequest,
  ImportPreview,
  ImportFormat,
  ImportResult,
  OnDuplicate,
  RateFilters,
} from './types'

export const PAGE_SIZE = 20

/**
 * The ledger feeds every converted total (dashboard, accounts and their
 * overview, budgets, insights, the annual report and the purchase analysis of a
 * wish), so a change to it refreshes those too. A rate moves no money, so
 * nothing else is read again. Returned so a mutation's own callbacks run after
 * the list on screen is already fresh.
 */
function invalidateLedger(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['exchange-rates'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    queryClient.invalidateQueries({ queryKey: ['accounts'] }),
    queryClient.invalidateQueries({ queryKey: ['accounts-overview'] }),
    queryClient.invalidateQueries({ queryKey: ['budgets'] }),
    queryClient.invalidateQueries({ queryKey: ['insights'] }),
    queryClient.invalidateQueries({ queryKey: ['reports'] }),
    queryClient.invalidateQueries({ queryKey: ['wishlist'] }),
  ])
}

export function useExchangeRates(filters: RateFilters) {
  const keepPreviousData = useKeepPreviousData()
  return useQuery({
    queryKey: ['exchange-rates', 'list', filters],
    queryFn: () =>
      api.get<PageResponse<ExchangeRate>>(
        `/exchange-rates${queryString({
          from: filters.from,
          to: filters.to,
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          page: filters.page,
          size: PAGE_SIZE,
        })}`,
      ),
    // A new filter or page keeps the rows on screen until the next ones arrive.
    placeholderData: keepPreviousData,
  })
}

/** The server's largest page. */
const LATEST_SIZE = 100

/**
 * The newest rates of every pair, apart from the list: no filter and no page
 * applies to it. Same key prefix, so a change to the ledger refreshes it too.
 */
export function useLatestExchangeRates() {
  return useQuery({
    queryKey: ['exchange-rates', 'latest'],
    queryFn: () =>
      api.get<PageResponse<ExchangeRate>>(
        `/exchange-rates${queryString({ size: LATEST_SIZE })}`,
      ),
  })
}

export function useCreateExchangeRate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: ExchangeRateCreateRequest) =>
      api.post<ExchangeRate>('/exchange-rates', request),
    onSuccess: () => invalidateLedger(queryClient),
  })
}

/** Only the rate changes; the pair and the date are the identity. */
export function useUpdateExchangeRate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, request }: { id: number; request: ExchangeRateUpdateRequest }) =>
      api.put<ExchangeRate>(`/exchange-rates/${id}`, request),
    onSuccess: () => invalidateLedger(queryClient),
  })
}

export function useDeleteExchangeRate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (rate: ExchangeRate) => api.delete(`/exchange-rates/${rate.id}`),
    onSuccess: () => invalidateLedger(queryClient),
    // A 404 means it is already gone: the list must stop showing it.
    onError: () => queryClient.invalidateQueries({ queryKey: ['exchange-rates'] }),
  })
}

/** Reads the file in the chosen format and reports what an import would do. Writes nothing. */
export function usePreviewImport() {
  return useMutation({
    mutationFn: ({ file, format }: { file: File; format: ImportFormat }) => {
      const form = new FormData()
      form.append('file', file)
      return api.postMultipart<ImportPreview>(
        `/exchange-rates/import/preview${queryString({ format })}`,
        form,
      )
    },
  })
}

/** Reads the same file again, in the same format, and writes it in one transaction. */
export function useImportRates() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      file,
      format,
      onDuplicate,
    }: {
      file: File
      format: ImportFormat
      onDuplicate: OnDuplicate
    }) => {
      const form = new FormData()
      form.append('file', file)
      return api.postMultipart<ImportResult>(
        `/exchange-rates/import${queryString({ format, onDuplicate })}`,
        form,
      )
    },
    onSuccess: () => invalidateLedger(queryClient),
  })
}
