import { useQuery } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { useKeepPreviousData } from '../../offline/accountCache'
import type { DashboardData, InsightsData } from './types'

/**
 * `keepPrevious` holds the last month answered while another one loads; the
 * caller tells them apart by `isPlaceholderData`.
 */
export function useDashboard(month: string, { keepPrevious = false } = {}) {
  const previous = useKeepPreviousData()
  return useQuery({
    queryKey: ['dashboard', month],
    queryFn: () => api.get<DashboardData>(`/dashboard?month=${month}`),
    placeholderData: keepPrevious ? previous : undefined,
  })
}

export function useInsights(month: string) {
  return useQuery({
    queryKey: ['insights', month],
    queryFn: () => api.get<InsightsData>(`/insights?month=${month}`),
  })
}
