import { useRef } from 'react'
import {
  hashKey,
  useMutation,
  type MutateOptions,
  type UseMutationOptions,
  type UseMutationResult,
} from '@tanstack/react-query'

/**
 * Holds a key from the moment it is taken until it is released. A ref, not
 * state: two presses in the same instant both arrive before the next render, so
 * neither `isPending` nor a disabled button stops the second one.
 */
export function useSingleFlight() {
  const held = useRef(new Map<string, unknown>())
  return {
    /** False while `key` is held. `holder` is what `release` will name. */
    take(key = '', holder?: unknown) {
      if (held.current.has(key)) return false
      held.current.set(key, holder)
      return true
    },
    release(holder?: unknown) {
      for (const [key, by] of held.current) {
        if (by === holder) {
          held.current.delete(key)
          return
        }
      }
    },
  }
}

/**
 * `useMutation` for a write that must not happen twice. While a request is
 * unanswered, the same variables sent to the same `target` are dropped: nothing
 * is sent, the first request keeps its state and callbacks, the dropped call
 * runs none of its own and its promise never settles. Other variables, or
 * another target, are another write and go through.
 *
 * @param target what the hook is bound to (an invoice, a card), when the
 *   variables alone do not say which record is written
 */
export function useGuardedMutation<TData, TError = Error, TVariables = void, TContext = unknown>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
  target?: unknown,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const flight = useSingleFlight()
  const mutation = useMutation<TData, TError, TVariables, TContext>({
    ...options,
    onSettled: (...args) => {
      // Before the caller's own callbacks, so a retry made there is sent.
      flight.release(args[2])
      return options.onSettled?.(...args)
    },
  })

  function mutateAsync(
    variables: TVariables,
    callbacks?: MutateOptions<TData, TError, TVariables, TContext>,
  ): Promise<TData> {
    if (!flight.take(hashKey([target, variables]), variables)) {
      // Settling would run the caller's success, error or finally logic early.
      return new Promise<TData>(() => {})
    }
    return mutation.mutateAsync(variables, callbacks)
  }

  function mutate(
    variables: TVariables,
    callbacks?: MutateOptions<TData, TError, TVariables, TContext>,
  ) {
    // As `useMutation` does: the failure is in the state and the callbacks.
    mutateAsync(variables, callbacks).catch(() => undefined)
  }

  return { ...mutation, mutate, mutateAsync } as UseMutationResult<TData, TError, TVariables, TContext>
}
