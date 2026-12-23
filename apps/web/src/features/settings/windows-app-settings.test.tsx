import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Windows app is already installed: its settings say nothing about
 * installing it, and speak of the offline service only when it failed. The one
 * switch of the Windows notifications stays.
 */

const pwa = vi.hoisted(() => ({
  installState: 'unsupported' as string,
  serviceWorkerReady: true,
  registrationError: null as string | null,
  install: vi.fn(),
}))
const preferences = vi.hoisted(() => ({
  data: {
    enabled: true,
    upcomingLeadDays: 3,
    recurringDueEnabled: true,
    invoiceDueEnabled: true,
    executionFailureEnabled: true,
    cashRiskEnabled: true,
    browserEnabled: false,
    browserMinimumSeverity: 'WARNING',
    browserShowAmounts: false,
    browserEnabledAt: null,
  },
  save: vi.fn(),
}))

vi.mock('../../pwa/PwaProvider', () => ({ usePwa: () => pwa }))
vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({
    state: 'ABSENT',
    counts: { total: 0, pending: 0, blocked: 0, syncing: 0, conflicts: 0, retryable: 0, permanent: 0 },
    destructiveRisk: 'KNOWN_SAFE',
    updatedAt: null,
    size: null,
    lastSyncAt: null,
  }),
}))
vi.mock('../auth/api', () => ({
  useCurrentUser: () => ({ data: { id: 1, displayName: 'Dona', username: 'dona.sintetica' } }),
}))
vi.mock('../notifications/api', () => ({
  useNotificationPreferences: () => ({ data: preferences.data, isPending: false, isError: false }),
  useUpdateNotificationPreferences: () => ({
    mutate: preferences.save,
    error: null,
    isSuccess: false,
    isPending: false,
  }),
}))

const { default: OfflineSettings } = await import('./OfflineSettings')
const { default: NotificationPreferences } = await import('../notifications/NotificationPreferences')

const browserAgent = navigator.userAgent

function useAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

const useWindowsApp = () => useAgent('Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36')

beforeEach(() => {
  pwa.installState = 'unsupported'
  pwa.serviceWorkerReady = true
  pwa.registrationError = null
  preferences.save.mockReset()
})

afterEach(() => {
  useAgent(browserAgent)
  vi.unstubAllGlobals()
})

function renderWith(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{element}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const labels = () => [...document.querySelectorAll('dt')].map((term) => term.textContent)
const NOT_PREPARED = 'O acesso offline não pôde ser preparado.'

describe('the offline settings in the Windows app', () => {
  beforeEach(useWindowsApp)

  it.each(['unsupported', 'available', 'installed', 'accepted'])(
    'offers no installation and no service status (%s)',
    (installState) => {
      pwa.installState = installState
      renderWith(<OfflineSettings part="status" />)

      expect(labels()).toEqual(['Cópia offline', 'Alterações offline pendentes', 'Última sincronização'])
      expect(screen.queryByRole('button', { name: 'Instalar Finora' })).not.toBeInTheDocument()
      expect(document.body).not.toHaveTextContent(/iPhone|navegador|Serviço offline/)
      expect(screen.queryByText(NOT_PREPARED)).not.toBeInTheDocument()
    },
  )

  it('says nothing while the offline service is still waiting', () => {
    pwa.serviceWorkerReady = false
    renderWith(<OfflineSettings part="status" />)

    expect(document.body).not.toHaveTextContent(/Aguardando|Serviço offline/)
    expect(screen.queryByText(NOT_PREPARED)).not.toBeInTheDocument()
  })

  it('says in plain words that offline access could not be prepared', () => {
    pwa.registrationError = 'falha sintética'
    renderWith(<OfflineSettings part="status" />)

    expect(screen.getByText(NOT_PREPARED)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/Serviço offline|Falha no registro/)
  })
})

describe('the offline settings on the web', () => {
  it('keeps the installation row, the service status and the iPhone note', () => {
    renderWith(<OfflineSettings part="status" />)

    expect(labels()).toEqual(expect.arrayContaining(['Instalação', 'Serviço offline']))
    expect(screen.getByText('Ativo')).toBeInTheDocument()
    expect(screen.getByText(/No iPhone\/iPad/)).toBeInTheDocument()
  })

  it('keeps the install button and the failure in the status row', () => {
    pwa.installState = 'available'
    pwa.registrationError = 'falha sintética'
    renderWith(<OfflineSettings part="status" />)

    expect(screen.getByRole('button', { name: 'Instalar Finora' })).toBeInTheDocument()
    expect(screen.getByText('Falha no registro')).toBeInTheDocument()
    expect(screen.queryByText(NOT_PREPARED)).not.toBeInTheDocument()
  })
})

describe('the Windows notifications switch', () => {
  beforeEach(useWindowsApp)

  const ON = 'Ativar notificações do Windows'
  const OFF = 'Desativar notificações do Windows'

  function stubNotification(permission: NotificationPermission) {
    const requestPermission = vi.fn(async () => 'granted' as const)
    vi.stubGlobal('Notification', Object.assign(class {}, { permission, requestPermission }))
    return requestPermission
  }

  it('asks for permission, turns on and turns off', async () => {
    const requestPermission = stubNotification('default')
    const user = userEvent.setup()
    renderWith(<NotificationPreferences />)

    expect(requestPermission).not.toHaveBeenCalled()
    expect(document.body).not.toHaveTextContent(/Permissão|bloqueadas|navegador/)
    await user.click(screen.getByRole('button', { name: ON }))
    expect(requestPermission).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('button', { name: OFF })).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Salvar notificações' }))
    expect(preferences.save).toHaveBeenLastCalledWith(expect.objectContaining({ browserEnabled: true }))

    await user.click(screen.getByRole('button', { name: OFF }))
    expect(screen.getByRole('button', { name: ON })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar notificações' }))
    expect(preferences.save).toHaveBeenLastCalledWith(expect.objectContaining({ browserEnabled: false }))
  })

  it('says when Windows has them blocked, with no button to ask again', () => {
    stubNotification('denied')
    renderWith(<NotificationPreferences />)

    expect(screen.getByText('As notificações do Windows estão bloqueadas.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: ON })).not.toBeInTheDocument()
  })

  it('says when this computer has none', () => {
    // No `Notification` in the test environment's window.
    renderWith(<NotificationPreferences />)

    expect(screen.getByText('Este computador não oferece notificações do Windows.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: ON })).not.toBeInTheDocument()
  })
})
