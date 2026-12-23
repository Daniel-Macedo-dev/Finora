import { useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutateOptions,
  type UseMutationOptions,
} from '@tanstack/react-query'
import { api, ApiError, StaleSessionError } from '../../lib/api'
import type {
  AuthUser,
  LoginRequest,
  RecoverRequest,
  RecoveryCodeRequest,
  RecoveryCodeResponse,
  RegisterRequest,
  RegisterResponse,
} from './types'
import { sessionStamp, setOfflineUnlocked } from '../../offline/session'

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
        // The session changed while this was on its way: what is known since
        // stands, and there is no failure to show.
        if (error instanceof StaleSessionError) {
          const known = queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY)
          if (known !== undefined) return known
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
 * Holds from the moment a form's request is asked for until it is answered.
 * `isPending` only turns true on a later render, so two submits in the same
 * instant would both get past it.
 */
function useSingleFlight() {
  const inFlight = useRef(false)
  return {
    take() {
      if (inFlight.current) return false
      inFlight.current = true
      return true
    },
    release() {
      inFlight.current = false
    },
  }
}

/**
 * A mutation whose request carries a secret. React Query keeps a mutation's
 * variables in its cache, so the request never goes in there: it waits here and
 * is taken as it is sent. It also never waits for the network: a secret goes out
 * when the person asks for it, or not at all.
 */
function useSecretMutation<Request, Answer, Context = unknown>(
  send: (request: Request) => Promise<Answer>,
  options?: Pick<
    UseMutationOptions<Answer, Error, void, Context>,
    'onMutate' | 'onSuccess' | 'gcTime' | 'meta'
  >,
) {
  const waiting = useRef<Request[]>([])
  const flight = useSingleFlight()
  const mutation = useMutation<Answer, Error, void, Context>({
    ...options,
    mutationFn: () => send(waiting.current.shift() as Request),
    networkMode: 'always',
    retry: false,
    onSettled: flight.release,
  })
  return {
    error: mutation.error,
    isPending: mutation.isPending,
    reset: mutation.reset,
    mutate: (request: Request, callbacks?: MutateOptions<Answer, Error, void, Context>) => {
      if (!flight.take()) return
      waiting.current.push(request)
      mutation.mutate(undefined, callbacks)
    },
  }
}

/** For the public requests: their 401 is about what was typed, not the session. */
const REFUSES_CREDENTIALS = { refusesCredentials: true }

export function useLogin() {
  const queryClient = useQueryClient()
  return useSecretMutation(
    (request: LoginRequest) => api.post<AuthUser>('/auth/login', request),
    { onSuccess: (user) => resetForNewIdentity(queryClient, user), meta: REFUSES_CREDENTIALS },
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
    { onSuccess: (user) => resetForNewIdentity(queryClient, user), meta: REFUSES_CREDENTIALS },
  )
}

/** Sets a new password with the recovery code. It does not sign anybody in. */
export function useRecover(onRecoveryCode: (code: string) => void) {
  return useSecretMutation(
    async (request: RecoverRequest) => {
      const answer = await api.post<RecoveryCodeResponse>('/auth/recover', request)
      onRecoveryCode(answer.recoveryCode)
    },
    { gcTime: 0, meta: REFUSES_CREDENTIALS },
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
      onMutate: () => askingAccount(queryClient),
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
    onMutate: () => ({ stillSameSession: sessionStamp() }),
    onSettled: (_answer, _error, _variables, context) => {
      // Somebody signed in since the request left: that login is not this one's
      // to end. A session that only ended is still cleared.
      const signedInSince = !context?.stillSameSession()
        && queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY) != null
      if (signedInSince) return
      // Even if the request failed the local state must not keep stale data.
      setOfflineUnlocked(false)
      resetForNewIdentity(queryClient, null)
    },
  })
}

/** The account this tab shows as a request leaves, to read its answer against. */
function askingAccount(queryClient: ReturnType<typeof useQueryClient>) {
  return { accountId: queryClient.getQueryData<AuthUser | null>(AUTH_ME_KEY)?.id }
}

/**
 * Whether the answer to a request of the account still shown names another one:
 * the cookie changed hands, through a sign-in on another tab.
 */
function namesAnother(shown: AuthUser, askedBy: number | undefined, answer: AuthUser | undefined) {
  return shown.id === askedBy && typeof answer?.id === 'number' && answer.id !== shown.id
}

export function useUpdateProfile() {
  const queryClient = useQueryClient()
  const flight = useSingleFlight()
  const mutation = useMutation({
    mutationFn: (request: { displayName: string }) => api.put<AuthUser>('/profile', request),
    onMutate: () => askingAccount(queryClient),
    onSettled: flight.release,
    // The answer is about the account that saved: never put it over another one
    // that signed in here since, nor bring back a session that has ended
    // (undefined writes nothing). When it names another account than the one
    // that asked, that account is the session now.
    onSuccess: (answer, _request, context) =>
      queryClient.setQueryData<AuthUser | null>(AUTH_ME_KEY, (user) => {
        if (!user) return undefined
        if (user.id === answer.id) return keepKnownCode(user, answer)
        return namesAnother(user, context.accountId, answer) ? answer : undefined
      }),
  })
  const mutate: typeof mutation.mutate = (request, callbacks) => {
    if (flight.take()) mutation.mutate(request, callbacks)
  }
  return { ...mutation, mutate }
}

export function useChangePassword() {
  const queryClient = useQueryClient()
  return useSecretMutation(
    (request: { currentPassword: string; newPassword: string }) =>
      api.post<AuthUser>('/profile/password', request),
    {
      onMutate: () => askingAccount(queryClient),
      onSuccess: (answer, _variables, context) => {
        queryClient.setQueryData<AuthUser | null>(AUTH_ME_KEY, (user) =>
          user && namesAnother(user, context.accountId, answer) ? answer : undefined,
        )
      },
    },
  )
}
