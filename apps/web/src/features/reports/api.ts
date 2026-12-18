import { useQuery } from '@tanstack/react-query'
import { api, queryString } from '../../lib/api'
import type { AnnualReport } from './types'

/** The path of the CSV that mirrors the report of `year`, row for row. */
export function annualCsvPath(year: number): string {
  return `/reports/annual.csv${queryString({ year })}`
}

/**
 * The annual report of one year. It is always read live: it depends on the
 * quotation ledger, which changes on other screens, so a cached answer is never
 * trusted when the person comes back.
 */
export function useAnnualReport(year: number) {
  return useQuery({
    queryKey: ['reports', 'annual', year],
    queryFn: () => api.get<AnnualReport>(`/reports/annual${queryString({ year })}`),
    staleTime: 0,
  })
}
