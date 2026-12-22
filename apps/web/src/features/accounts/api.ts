import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../components/states'
import { api, ApiError } from '../../lib/api'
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
    // Other screens (transactions, imports, invoice payments...) invalidate only
    // ['accounts'], so inside the stale window this key would serve a balance
    // those writes already moved. Reopening the page always asks again.
    refetchOnMount: 'always',
  })
}

/**
 * Refreshes every view of an account balance.
 *
 * Returns the refetch so a mutation settles only once the list on screen is
 * already up to date: a screen that moves focus after a delete needs the row to
 * be gone first, not still on its way out.
 */
function invalidate(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['accounts'] }),
    queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    queryClient.invalidateQueries({ queryKey: ['insights'] }),
    queryClient.invalidateQueries({ queryKey: ['forecast'] }),
  ])
}

export function useCreateAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: AccountRequest) => api.post<Account>('/accounts', request),
    onSuccess: () => invalidate(queryClient),
  })
}

export function useUpdateAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ account, request }: { account: Account; request: AccountRequest }) =>
      api.put<Account>(`/accounts/${account.id}`, request),
    onSuccess: () => invalidate(queryClient),
  })
}

export function useDeleteAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (account: Account) => api.delete(`/accounts/${account.id}`),
    onSuccess: () => invalidate(queryClient),
  })
}
