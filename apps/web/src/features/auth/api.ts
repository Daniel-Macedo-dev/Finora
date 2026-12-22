import { useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutateOptions,
  type UseMutationOptions,
} from '@tanstack/react-query'
import { api, ApiError } from '../../lib/api'
import type {
  AuthUser,
  LoginRequest,
  RecoverRequest,
  RecoveryCodeRequest,
  RecoveryCodeResponse,
  RegisterRequest,
  RegisterResponse,
} from './types'
import { setOfflineUnlocked } from '../../offline/session'

export const AUTH_ME_KEY = ['auth', 'me'] as const

/**
 * An account that has a recovery code never goes back to having none: there is
 * only creating and replacing it. So for the same account, an answer saying
 * otherwise is older than what is already known.
 */
function keepKnownCode(known: AuthUser | null | undefined, answer: AuthUser): AuthUser {
  return known?.hasRecoveryCode && known.id === answer?.id
    ? { ...answer, hasRecoveryCode: true }
    : answer
}

/**
 * Server-owned authentication state. `data === null` means "definitely not
 * authenticated"; a network failure stays an error so the UI can distinguish
 * "logged out" from "API unreachable".
 */
export function useCurrentUser() {
  const queryClient = useQueryClient()
  return useQuery<AuthUser | null>({
    queryKey: AUTH_ME_KEY,
    queryFn: async () => {
      try {
        const answer = await api.get<AuthUser>('/auth/me')
        return keepKnownCode(queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY), answer)
      } catch (error) {
        if (error instanceof ApiError && error.isUnauthenticated) {
          return null
        }
        throw error
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  })
}

/**
 * Asks the server whose session the browser holds now, which another tab may
 * have changed: the account, null when nobody is signed in, or undefined when it
 * cannot say. A failed read is not a change, and nothing is written to the cache.
 */
export async function readSessionAccount(): Promise<AuthUser | null | undefined> {
  try {
    const answer = await api.get<AuthUser>('/auth/me')
    return typeof answer?.id === 'number' ? answer : undefined
  } catch (error) {
    return error instanceof ApiError && error.isUnauthenticated ? null : undefined
  }
}

/** Clears every cached financial dataset when the authenticated user changes. */
function resetForNewIdentity(queryClient: ReturnType<typeof useQueryClient>, user: AuthUser | null) {
  queryClient.clear()
  queryClient.setQueryData(AUTH_ME_KEY, user)
}

/**
 * A mutation whose request carries a secret. React Query keeps a mutation's
 * variables in its cache, so the request never goes in there: it waits here and
 * is taken as it is sent. It also never waits for the network: a secret goes out
 * when the person asks for it, or not at all.
 */
function useSecretMutation<Request, Answer, Context = unknown>(
  send: (request: Request) => Promise<Answer>,
  options?: Pick<UseMutationOptions<Answer, Error, void, Context>, 'onMutate' | 'onSuccess' | 'gcTime'>,
) {
  const waiting = useRef<Request[]>([])
  const mutation = useMutation<Answer, Error, void, Context>({
    ...options,
    mutationFn: () => send(waiting.current.shift() as Request),
    networkMode: 'always',
    retry: false,
  })
  return {
    error: mutation.error,
    isPending: mutation.isPending,
    reset: mutation.reset,
    mutate: (request: Request, callbacks?: MutateOptions<Answer, Error, void, Context>) => {
      waiting.current.push(request)
      mutation.mutate(undefined, callbacks)
    },
  }
}

export function useLogin() {
  const queryClient = useQueryClient()
  return useSecretMutation(
    (request: LoginRequest) => api.post<AuthUser>('/auth/login', request),
    { onSuccess: (user) => resetForNewIdentity(queryClient, user) },
  )
}

/*
 * A recovery code is handed straight to the screen that shows it and is never
 * returned by a mutation: no query or mutation cache ever holds it.
 */

export function useRegister(onRecoveryCode: (code: string) => void) {
  const queryClient = useQueryClient()
  return useSecretMutation(
    async (request: RegisterRequest): Promise<AuthUser> => {
      const { recoveryCode, ...user } = await api.post<RegisterResponse>('/auth/register', request)
      onRecoveryCode(recoveryCode)
      return user
    },
    { onSuccess: (user) => resetForNewIdentity(queryClient, user) },
  )
}

/** Sets a new password with the recovery code. It does not sign anybody in. */
export function useRecover(onRecoveryCode: (code: string) => void) {
  return useSecretMutation(
    async (request: RecoverRequest) => {
      const answer = await api.post<RecoveryCodeResponse>('/auth/recover', request)
      onRecoveryCode(answer.recoveryCode)
    },
    { gcTime: 0 },
  )
}

/** Creates the account's recovery code, replacing the one in force. */
export function useGenerateRecoveryCode(onRecoveryCode: (code: string) => void) {
  const queryClient = useQueryClient()
  return useSecretMutation(
    async (request: RecoveryCodeRequest) => {
      const answer = await api.post<RecoveryCodeResponse>('/profile/recovery-code', request)
      onRecoveryCode(answer.recoveryCode)
    },
    {
      onMutate: () => ({
        accountId: queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY)?.id,
      }),
      // Only the account that asked has the code: by now the screen may belong
      // to another one, or to nobody. Then nothing is written: writing even the
      // same value would count as that account's read having succeeded.
      onSuccess: (_answer, _variables, context) => {
        queryClient.setQueryData<AuthUser | null>(AUTH_ME_KEY, (user) =>
          user && user.id === context.accountId
            ? { ...user, hasRecoveryCode: true }
            : undefined,
        )
      },
      gcTime: 0,
    },
  )
}

/**
 * Ends the server session and drops everything derived from it.
 *
 * Deliberately does not delete the encrypted offline vault. It used to, and
 * that made deletion a side effect of signing out — invisible from the call
 * site, unconditional, and impossible to gate on whether the copy might still
 * hold work the server never received. Destroying that copy is now an explicit,
 * separately confirmed act by whoever asked for it (see VaultDeletionDialog).
 */
export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.post<void>('/auth/logout'),
    onSettled: () => {
      // Even if the request failed the local state must not keep stale data.
      setOfflineUnlocked(false)
      resetForNewIdentity(queryClient, null)
    },
  })
}

export function useUpdateProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: { displayName: string }) => api.put<AuthUser>('/profile', request),
    // The answer is about the account that saved: never put it over another one,
    // nor bring back a session that has ended (undefined writes nothing).
    onSuccess: (answer) =>
      queryClient.setQueryData<AuthUser | null>(AUTH_ME_KEY, (user) =>
        user && user.id === answer.id ? keepKnownCode(user, answer) : undefined,
      ),
  })
}

export function useChangePassword() {
  return useSecretMutation((request: { currentPassword: string; newPassword: string }) =>
    api.post<AuthUser>('/profile/password', request),
  )
}
