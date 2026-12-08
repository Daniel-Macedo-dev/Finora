import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import type { Category, TransactionType } from '../shared/types'

/** Body of `POST /categories` and `PUT /categories/{id}`. */
export interface CategoryRequest {
  name: string
  type: TransactionType
  active?: boolean
}

/**
 * Every select in the app reads `['categories', type]`. Invalidating the bare
 * prefix refreshes all of them, whichever type filter they asked for. It is
 * not awaited: the mutation is done once the server accepted it, and the lists
 * re-read in the background.
 */
function useRefreshCategories() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['categories'] })
  }
}

export function useCreateCategory() {
  const refresh = useRefreshCategories()
  return useMutation({
    mutationFn: (request: CategoryRequest) => api.post<Category>('/categories', request),
    onSuccess: refresh,
  })
}

export function useRenameCategory() {
  const refresh = useRefreshCategories()
  return useMutation({
    // The type and the active flag travel with the name: the server refuses a
    // type change and would otherwise take a missing flag as "leave it".
    mutationFn: ({ id, ...request }: CategoryRequest & { id: number }) =>
      api.put<Category>(`/categories/${id}`, request),
    onSuccess: refresh,
  })
}

export function useDeleteCategory() {
  const refresh = useRefreshCategories()
  return useMutation({
    mutationFn: (id: number) => api.delete(`/categories/${id}`),
    onSuccess: refresh,
  })
}
