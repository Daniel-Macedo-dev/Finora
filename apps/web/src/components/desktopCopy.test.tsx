import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * No screen of the Windows app offers to write offline: not the banner, not the
 * settings, not the price history of an item still in the queue.
 */

let connectionState = 'ONLINE'
let vaultState = 'ABSENT'

vi.mock('../offline/VaultProvider', () => ({
  useVault: () => ({
    state: vaultState,
    owner: null,
    counts: { total: 0, pending: 0, blocked: 0, syncing: 0, conflicts: 0, retryable: 0, permanent: 0 },
    destructiveRisk: 'KNOWN_SAFE',
    updatedAt: null,
    size: null,
    error: null,
    entries: [],
    mappings: [],
    autoSync: true,
    lock: vi.fn(),
  }),
  useOptionalVault: () => null,
}))
vi.mock('../features/auth/api', () => ({
  useCurrentUser: () => ({
    data: { id: 1, displayName: 'Dona', username: 'dona.sintetica', hasRecoveryCode: true },
  }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../offline/connection', () => ({
  useConnection: () => ({ state: connectionState, retry: vi.fn() }),
}))
vi.mock('../pwa/PwaProvider', () => ({
  usePwa: () => ({
    updateAvailable: false,
    installState: 'unsupported',
    serviceWorkerReady: true,
    registrationError: null,
  }),
}))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({ risk: 'NO_LOCAL_COPY', settling: false, confirming: false }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({ default: () => null }))
vi.mock('../features/settings/CategoryManager', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationPreferences', () => ({ default: () => null }))

const { default: AppShell } = await import('./AppShell')
const { default: OfflineSettings } = await import('../features/settings/OfflineSettings')
const { default: SettingsPage } = await import('../features/settings/SettingsPage')
const { default: LocalPriceHistory } = await import(
  '../features/wishlist/price-history/LocalPriceHistory'
)

const browserAgent = navigator.userAgent

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  connectionState = 'ONLINE'
  vaultState = 'ABSENT'
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          baseCurrency: 'BRL',
          baseCurrencyChangeable: true,
          minimumCashBuffer: 0,
          maxInstallmentCommitmentRatio: 0.3,
          monthlyOpportunityRate: 0.01,
          budgetWarningThreshold: 0.8,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  )
})

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  vi.unstubAllGlobals()
})

function renderWith(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/goals']}>{element}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const shell = (
  <Routes>
    <Route element={<AppShell />}>
      <Route path="*" element={<button type="button">Nova meta</button>} />
    </Route>
  </Routes>
)

describe('the Windows app offers no offline writing', () => {
  it.each(['OFFLINE', 'RECONNECTING'])('says in the banner that nothing is saved (%s)', (state) => {
    connectionState = state
    renderWith(shell)

    expect(
      screen.getByText('Sem resposta do Finora. Nada novo pode ser salvo agora.'),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/fila/)
  })

  it('keeps a queueable route read-only with the copy unlocked offline', () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderWith(shell)

    expect(screen.getByRole('button', { name: 'Nova meta' })).toBeDisabled()
    expect(screen.getByText('Modo offline (somente leitura)')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/ficam na fila/)
  })

  it('describes the offline copy as read-only in the settings', () => {
    renderWith(<OfflineSettings part="status" />)

    expect(document.body).toHaveTextContent(
      'A cópia offline serve só para consultar. Alterações sem enviar de uma versão anterior '
      + 'continuam na central de sincronização.',
    )
    expect(document.body).not.toHaveTextContent(/registrados offline/)
  })

  it('does not offer to record offline in the settings section lead', async () => {
    renderWith(<SettingsPage />)

    expect(
      await screen.findByText(/neste computador para consultá-los se o Finora não responder\./),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/e registrar/)
  })

  it('offers no price on an item that is still in the queue', () => {
    renderWith(
      <LocalPriceHistory
        itemId={-1}
        options={[]}
        offline={{} as never}
        entries={[]}
        itemClientResourceId="item-1"
        currency="BRL"
      />,
    )

    expect(screen.queryByRole('button', { name: 'Registrar preço' })).not.toBeInTheDocument()
    expect(
      screen.getByText('Envie o item pela central de sincronização para registrar preços.'),
    ).toBeInTheDocument()
  })
})
