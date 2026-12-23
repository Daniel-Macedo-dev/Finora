import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../components/states'
import { api, ApiError } from '../../lib/api'
import { refetchFinancialData } from '../../lib/financialData'
import { useGuardedMutation } from '../../lib/singleFlight'
import type { Account, AccountRequest, AccountsOverview } from './types'

/**
 * What the server said, as one readable sentence.
 *
 * A validation refusal carries the reason per field in `errors`; the top-level
 * detail of those is generic, so the field messages are what the person needs.
 */
export function serverMessage(error: unknown): string {
  if (error instanceof ApiError && error.fieldErrors.length > 0) {
    return error.fieldErrors.map((entry) => entry.message).join(' ')
  }
  return errorMessage(error)
}

/**
 * Its own root on purpose. Everything under `['accounts']` is copied into the
 * encrypted offline vault and migrated as a list of rows; this response is an
 * object, and this screen is not part of the offline dataset.
 */
const OVERVIEW_KEY = ['accounts-overview'] as const

export function useAccountsOverview() {
  return useQuery({
    queryKey: OVERVIEW_KEY,
    queryFn: () => api.get<AccountsOverview>('/accounts/overview'),
    // A balance also moves without a write from this window (automatic bills),
    // so reopening the page always asks again, even inside the stale window.
    refetchOnMount: 'always',
  })
}

/*
 * An account write returns the refetch, so the mutation settles only once the
 * list on screen is already up to date: a screen that moves focus after a delete
 * needs the row to be gone first, not still on its way out.
 */

export function useCreateAccount() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: (request: AccountRequest) => api.post<Account>('/accounts', request),
    onSuccess: () => refetchFinancialData(queryClient),
  })
}

export function useUpdateAccount() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: ({ account, request }: { account: Account; request: AccountRequest }) =>
      api.put<Account>(`/accounts/${account.id}`, request),
    onSuccess: () => refetchFinancialData(queryClient),
  })
}

export function useDeleteAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (account: Account) => api.delete(`/accounts/${account.id}`),
    onSuccess: () => refetchFinancialData(queryClient),
  })
}
