import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

/** pt-BR wording of the offline status list: no English term for the service. */

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({
    state: 'ABSENT',
    counts: { total: 0, pending: 0, blocked: 0, syncing: 0, conflicts: 0, retryable: 0, permanent: 0 },
    destructiveRisk: 'KNOWN_SAFE',
    hasPendingWork: false,
    owner: null,
    remove: vi.fn(),
    lock: vi.fn(),
    error: null,
    updatedAt: null,
    size: null,
    entries: [],
    autoSync: true,
    lastSyncAt: null,
    replaying: false,
    setAutoSync: vi.fn(),
    unlock: vi.fn(),
    enable: vi.fn(),
    refresh: vi.fn(),
  }),
}))

vi.mock('../auth/api', () => ({
  useCurrentUser: () => ({ data: { id: 1, displayName: 'Dona', email: 'dona@finora.test' } }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('../../pwa/PwaProvider', () => ({
  usePwa: () => ({ installState: 'unsupported', serviceWorkerReady: true, registrationError: null }),
}))

const OfflineSettings = (await import('./OfflineSettings')).default

function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OfflineSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('textos do acesso offline em português', () => {
  it('rotula o serviço de "Serviço offline" e mostra o estado dele', () => {
    renderSettings()

    expect(screen.getByText('Serviço offline')).toBeInTheDocument()
    expect(screen.getByText('Ativo')).toBeInTheDocument()
  })

  it('não usa o termo em inglês "Service Worker" em nenhum rótulo', () => {
    const { container } = renderSettings()

    expect(screen.queryByText('Service Worker')).not.toBeInTheDocument()
    expect(container.textContent).not.toContain('Service Worker')
  })
})
