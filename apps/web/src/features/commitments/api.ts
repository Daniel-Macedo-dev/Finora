import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { invalidateAfterRefusal, refetchFinancialData } from '../../lib/financialData'
import { useGuardedMutation } from '../../lib/singleFlight'
import { sendAsMutation } from '../../offline/connection'
import type { SettingsData } from '../settings/BaseCurrencySetting'
import type {
  Commitment,
  CommitmentRequest,
  LinkCandidate,
  Occurrence,
  OccurrencePreview,
  ProcessDueResult,
  UpcomingCommitments,
} from './types'

export function useCommitments() {
  return useQuery({
    queryKey: ['commitments'],
    queryFn: () => api.get<Commitment[]>('/commitments'),
  })
}

/** The user's base currency, from the same cached settings the settings page uses. */
export function useBaseCurrency() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsData>('/settings'),
  })
}

export function useUpcomingCommitments(months = 2) {
  return useQuery({
    queryKey: ['commitments', 'upcoming', months],
    queryFn: () => api.get<UpcomingCommitments>(`/commitments/upcoming?months=${months}`),
  })
}

export function useOccurrencePreview(commitmentId: number | null, from: string, to: string) {
  return useQuery({
    queryKey: ['commitments', commitmentId, 'occurrences', from, to],
    queryFn: () =>
      api.get<OccurrencePreview>(
        `/commitments/${commitmentId}/occurrences?from=${from}&to=${to}`,
      ),
    enabled: commitmentId !== null,
    // Entries change on other screens: never answer a reopening from cache.
    staleTime: 0,
    refetchOnMount: 'always',
  })
}

/**
 * Definition-level changes reshape projections only: the purchase analysis of a
 * wish counts them, and the first one stops the base currency from changing.
 */
function invalidateDefinitions(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ['commitments'] })
  queryClient.invalidateQueries({ queryKey: ['dashboard'] })
  queryClient.invalidateQueries({ queryKey: ['insights'] })
  queryClient.invalidateQueries({ queryKey: ['forecast'] })
  queryClient.invalidateQueries({ queryKey: ['wishlist'] })
  queryClient.invalidateQueries({ queryKey: ['settings'] })
}

/**
 * A write made here changes which entries can be linked, so it reads the whole
 * `commitments` root, link candidates included, instead of the shared list's part.
 */
function refetchAfterOccurrence(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    refetchFinancialData(queryClient, 'commitments'),
    queryClient.invalidateQueries({ queryKey: ['commitments'] }),
  ])
}

export function useCreateCommitment() {
  const queryClient = useQueryClient()
  // Guarded as a write of money: a definition made twice posts every bill twice.
  return useGuardedMutation({
    mutationFn: (request: CommitmentRequest) => api.post<Commitment>('/commitments', request),
    onSuccess: () => invalidateDefinitions(queryClient),
  })
}

export function useUpdateCommitment() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, request }: { id: number; request: CommitmentRequest }) =>
      api.put<Commitment>(`/commitments/${id}`, request),
    onSuccess: () => invalidateDefinitions(queryClient),
  })
}

export function useDeleteCommitment() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api.delete(`/commitments/${id}`),
    onSuccess: () => invalidateDefinitions(queryClient),
  })
}

export function useSetCommitmentActive() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) =>
      api.post<Commitment>(`/commitments/${id}/${active ? 'resume' : 'pause'}`, {}),
    onSuccess: () => invalidateDefinitions(queryClient),
  })
}

export interface MapLegacyCreditRequest {
  creditCardId: number
  installmentCount: number
  executionMode: 'MANUAL' | 'AUTOMATIC'
}

/**
 * Maps a "Crédito legado" definition to a real card target. Only future,
 * still-unmaterialized occurrences use the card — the backend records an
 * automation horizon so historical occurrences are never backfilled. Card
 * projections and the forecast change, hence the whole money set.
 */
export function useMapLegacyCredit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, request }: { id: number; request: MapLegacyCreditRequest }) =>
      api.post<Commitment>(`/commitments/${id}/legacy-card-mapping`, request),
    onSuccess: () => {
      void refetchAfterOccurrence(queryClient)
    },
  })
}

type OccurrenceAction = 'materialize' | 'retry' | 'skip' | 'unskip' | 'reverse'

export function useOccurrenceAction(commitmentId: number | null) {
  const queryClient = useQueryClient()
  return useGuardedMutation(
    {
      mutationFn: ({ date, action }: { date: string; action: OccurrenceAction }) =>
        api.post<Occurrence>(`/commitments/${commitmentId}/occurrences/${date}/${action}`, {}),
      // A failed materialization still persists a FAILED occurrence, so the
      // refresh must happen on settle, not only on success.
      onSettled: (_data, error) => {
        if (error) void invalidateAfterRefusal(queryClient, 'commitments', 'credit-cards')
        else void refetchAfterOccurrence(queryClient)
      },
    },
    commitmentId,
  )
}

/** Entries offered for the given pending occurrences, one query per date. */
export function useLinkCandidates(commitmentId: number | null, dates: string[]) {
  return useQueries({
    queries: dates.map((date) => ({
      queryKey: ['commitments', commitmentId, 'link-candidates', date],
      queryFn: () =>
        api.get<LinkCandidate[]>(
          `/commitments/${commitmentId}/occurrences/${date}/link-candidates`,
        ),
      enabled: commitmentId !== null,
      staleTime: 0,
      refetchOnMount: 'always' as const,
    })),
  })
}

/**
 * Linking and unlinking. The promise returned on settle holds the caller's
 * callbacks until the rows are refreshed, so focus can land on the new button.
 */
export function useOccurrenceLink(commitmentId: number | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ date, entry }: { date: string; entry: LinkCandidate | null }) =>
      api.post<Occurrence>(
        `/commitments/${commitmentId}/occurrences/${date}/${entry ? 'link' : 'unlink'}`,
        entry
          ? { [entry.source === 'CARD_PURCHASE' ? 'cardPurchaseId' : 'transactionId']: entry.id }
          : {},
      ),
    onSettled: async (_, error) => {
      if (!error) {
        // The inbox is persisted: reconcile it before reading it again. The
        // link is already saved, so a failure here is not the person's error.
        // A 401 still ends the session.
        await sendAsMutation(queryClient, () => api.post('/notifications/sync'))
          .catch(() => undefined)
      }
      // A refusal also means something changed elsewhere, so refresh either way.
      await (error
        ? invalidateAfterRefusal(queryClient, 'commitments', 'credit-cards', 'notifications', 'reports')
        : Promise.all([
            refetchAfterOccurrence(queryClient),
            queryClient.invalidateQueries({ queryKey: ['notifications'] }),
          ]))
    },
  })
}

export function useRescheduleOccurrence(commitmentId: number | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ date, newDate }: { date: string; newDate: string }) =>
      api.post<Occurrence>(`/commitments/${commitmentId}/occurrences/${date}/reschedule`, {
        newDate,
      }),
    onSuccess: () => {
      void refetchAfterOccurrence(queryClient)
    },
  })
}

export function useProcessDue() {
  const queryClient = useQueryClient()
  return useGuardedMutation({
    mutationFn: () => api.post<ProcessDueResult>('/commitments/process-due', {}),
    onSuccess: () => {
      void refetchAfterOccurrence(queryClient)
    },
  })
}
