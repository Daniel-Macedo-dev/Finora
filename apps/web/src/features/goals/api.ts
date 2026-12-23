import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { isCurrencyCode } from '../../lib/money'
import { useGuardedMutation } from '../../lib/singleFlight'
import {
  assertServerIds,
  useOfflineOutbox,
  useSentId,
  type QueuedMutation,
} from '../../offline/outbox/useOutbox'
import { useOptionalVault } from '../../offline/VaultProvider'
import type { Goal, GoalRequest } from './types'

export function useGoals(enabled = true) {
  return useQuery({
    queryKey: ['goals'],
    queryFn: () => api.get<Goal[]>('/goals'),
    enabled,
  })
}

function invalidate(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ['goals'] })
  queryClient.invalidateQueries({ queryKey: ['dashboard'] })
  queryClient.invalidateQueries({ queryKey: ['insights'] })
  // A goal stops the base currency from changing.
  queryClient.invalidateQueries({ queryKey: ['settings'] })
}

function toPayload(request: GoalRequest): Record<string, unknown> {
  return {
    name: request.name,
    ...(request.currency ? { currency: request.currency } : {}),
    targetAmount: request.targetAmount,
    ...(request.currentAmount != null ? { currentAmount: request.currentAmount } : {}),
    ...(request.targetDate ? { targetDate: request.targetDate } : {}),
    ...(request.archived != null ? { archived: request.archived } : {}),
  }
}

export function useCreateGoal() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useGuardedMutation({
    mutationFn: async (request: GoalRequest): Promise<Goal | QueuedMutation> => {
      if (outbox.enabled) {
        return outbox.enqueue({
          resourceType: 'GOAL',
          operation: 'CREATE',
          clientResourceId: outbox.newResourceId(),
          baseVersion: null,
          payload: toPayload(request),
          label: request.name,
        })
      }
      return api.post<Goal>('/goals', request)
    },
    onSuccess: () => invalidate(queryClient),
  })
}

export function useUpdateGoal() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const entries = useOptionalVault()?.entries
  const sentId = useSentId()
  return useGuardedMutation({
    mutationFn: async ({
      id,
      request,
      version,
    }: {
      id: number
      request: GoalRequest
      version?: number
    }): Promise<Goal | QueuedMutation> => {
      if (outbox.enabled) {
        const local = outbox.localResourceId(id)
        // An edit of a goal still waiting in the queue replaces its CREATE's
        // payload, and the edit form names no currency: the chosen one is
        // carried over. A server goal's UPDATE never names one.
        const queuedCurrency = local
          ? entries?.find(
              (entry) =>
                entry.resourceType === 'GOAL' &&
                entry.operation === 'CREATE' &&
                entry.clientResourceId === local,
            )?.payload.currency
          : undefined
        return outbox.enqueue({
          resourceType: 'GOAL',
          operation: 'UPDATE',
          clientResourceId: local ?? String(id),
          ...(local ? {} : { serverId: id }),
          baseVersion: local ? null : (version ?? 0),
          payload: {
            ...toPayload(request),
            ...(isCurrencyCode(queuedCurrency) ? { currency: queuedCurrency } : {}),
          },
          label: request.name,
        })
      }
      const goal = sentId('GOAL', id)
      assertServerIds(goal)
      return api.put<Goal>(`/goals/${goal}`, request)
    },
    onSuccess: () => invalidate(queryClient),
  })
}

/**
 * Contributions stay online-only.
 *
 * A contribution is a delta applied to whatever balance the goal holds when it
 * runs. Replayed hours later it would add to a number the user never saw, so
 * queueing one would quietly change its meaning. Setting the balance through an
 * ordinary edit is a different, explicit statement, and that is what the offline
 * form offers instead.
 */
export function useContributeToGoal() {
  const queryClient = useQueryClient()
  const sentId = useSentId()
  return useGuardedMutation({
    mutationFn: async ({ id, amount }: { id: number; amount: number }) => {
      const goal = sentId('GOAL', id)
      assertServerIds(goal)
      return api.post<Goal>(`/goals/${goal}/contributions`, { amount })
    },
    onSuccess: () => invalidate(queryClient),
  })
}

export function useDeleteGoal() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const sentId = useSentId()
  return useMutation({
    mutationFn: async (goal: Goal): Promise<void | QueuedMutation> => {
      if (outbox.enabled) {
        // A row still waiting in the queue is addressed by the identity it was
        // created with, never by its placeholder id.
        const local = outbox.localResourceId(goal.id)
        return outbox.enqueue({
          resourceType: 'GOAL',
          operation: 'DELETE',
          clientResourceId: local ?? String(goal.id),
          ...(local ? {} : { serverId: goal.id }),
          baseVersion: local ? null : (goal.version ?? 0),
          payload: {},
          label: goal.name,
        })
      }
      const id = sentId('GOAL', goal.id)
      assertServerIds(id)
      return api.delete(`/goals/${id}`)
    },
    onSuccess: () => invalidate(queryClient),
  })
}
