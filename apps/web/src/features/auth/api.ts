import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
 * Server-owned authentication state. `data === null` means "definitely not
 * authenticated"; a network failure stays an error so the UI can distinguish
 * "logged out" from "API unreachable".
 */
export function useCurrentUser() {
  return useQuery<AuthUser | null>({
    queryKey: AUTH_ME_KEY,
    queryFn: async () => {
      try {
        return await api.get<AuthUser>('/auth/me')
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

/** Clears every cached financial dataset when the authenticated user changes. */
function resetForNewIdentity(queryClient: ReturnType<typeof useQueryClient>, user: AuthUser | null) {
  queryClient.clear()
  queryClient.setQueryData(AUTH_ME_KEY, user)
}

export function useLogin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: LoginRequest) => api.post<AuthUser>('/auth/login', request),
    onSuccess: (user) => resetForNewIdentity(queryClient, user),
  })
}

/*
 * A recovery code is handed straight to the screen that shows it and is never
 * returned by a mutation: no query or mutation cache ever holds it.
 */

export function useRegister(onRecoveryCode: (code: string) => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: RegisterRequest): Promise<AuthUser> => {
      const { recoveryCode, ...user } = await api.post<RegisterResponse>('/auth/register', request)
      onRecoveryCode(recoveryCode)
      return user
    },
    onSuccess: (user) => resetForNewIdentity(queryClient, user),
  })
}

/** Sets a new password with the recovery code. It does not sign anybody in. */
export function useRecover(onRecoveryCode: (code: string) => void) {
  return useMutation({
    mutationFn: async (request: RecoverRequest) => {
      const answer = await api.post<RecoveryCodeResponse>('/auth/recover', request)
      onRecoveryCode(answer.recoveryCode)
    },
    // A recovery is sent when the person asks for it, or not at all: without
    // this it would wait for the network and go out later on its own.
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  })
}

/** Creates the account's recovery code, replacing the one in force. */
export function useGenerateRecoveryCode(onRecoveryCode: (code: string) => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: RecoveryCodeRequest) => {
      const answer = await api.post<RecoveryCodeResponse>('/profile/recovery-code', request)
      onRecoveryCode(answer.recoveryCode)
    },
    onSuccess: async () => {
      // A session read already in flight would bring the old answer back.
      await queryClient.cancelQueries({ queryKey: AUTH_ME_KEY })
      queryClient.setQueryData<AuthUser | null>(
        AUTH_ME_KEY,
        (user) => user && { ...user, hasRecoveryCode: true },
      )
    },
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  })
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
    onSuccess: (user) => queryClient.setQueryData(AUTH_ME_KEY, user),
  })
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (request: { currentPassword: string; newPassword: string }) =>
      api.post<AuthUser>('/profile/password', request),
  })
}
