import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DestructiveRisk } from '../../offline/destructiveRisk'
import type { VaultState } from '../../offline/VaultProvider'

/**
 * The base currency is the one setting that re-labels every figure the user
 * already has, without converting any of them. So the screen has to do two
 * things well: refuse the change whenever it could strand data (and say why in
 * words, reachable without a mouse or a colour), and make the one allowed
 * path unmistakable about the fact that nothing is converted.
 */

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { get: apiGet, put: apiPut } }
})

let vaultState: VaultState = 'ABSENT'
let vaultRisk: DestructiveRisk = 'NO_LOCAL_COPY'
let vaultTotal = 0

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({
    state: vaultState,
    destructiveRisk: vaultRisk,
    counts: { total: vaultTotal },
  }),
}))

vi.mock('./OfflineSettings', () => ({ default: () => null }))
vi.mock('../notifications/NotificationPreferences', () => ({ default: () => null }))

const { ApiError } = await import('../../lib/api')
const { default: BaseCurrencySetting } = await import('./BaseCurrencySetting')
const { default: SettingsPage } = await import('./SettingsPage')

const SETTINGS = {
  baseCurrency: 'BRL' as const,
  baseCurrencyChangeable: true,
  minimumCashBuffer: 1000,
  maxInstallmentCommitmentRatio: 0.3,
  monthlyOpportunityRate: 0.01,
  budgetWarningThreshold: 0.8,
}

function setVault(risk: DestructiveRisk, options: { total?: number; state?: VaultState } = {}) {
  vaultRisk = risk
  vaultTotal = options.total ?? 0
  vaultState = options.state ?? (risk === 'NO_LOCAL_COPY' ? 'ABSENT' : 'UNLOCKED_ONLINE')
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

function renderSetting(settings: Partial<typeof SETTINGS> = {}) {
  const client = newClient()
  client.setQueryData(['settings'], { ...SETTINGS, ...settings })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BaseCurrencySetting settings={{ ...SETTINGS, ...settings }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

function selector() {
  return screen.getByRole('combobox', { name: 'Moeda base' })
}

beforeEach(() => {
  apiGet.mockReset()
  apiPut.mockReset()
  setVault('NO_LOCAL_COPY')
})

describe('BaseCurrencySetting: when the change is allowed', () => {
  it.each<DestructiveRisk>(['NO_LOCAL_COPY', 'KNOWN_SAFE'])(
    'is enabled with %s and lists the whole catalogue',
    (risk) => {
      setVault(risk)
      renderSetting()

      expect(selector()).not.toHaveAttribute('aria-disabled', 'true')
      expect(selector()).toHaveValue('BRL')
      expect(screen.getAllByRole('option')).toHaveLength(8)
      expect(screen.queryByRole('link', { name: 'Abrir central de sincronização' })).toBeNull()
    },
  )

  it('does not call the API when a currency is only chosen, and says nothing is converted', async () => {
    renderSetting()

    await userEvent.selectOptions(selector(), 'USD')

    expect(apiPut).not.toHaveBeenCalled()
    const panel = screen.getByRole('group', { name: 'Confirmar troca da moeda base' })
    expect(panel).toHaveTextContent(/nenhum valor é convertido/i)
    expect(panel).toHaveTextContent(/mantêm os mesmos números/i)
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeEnabled()
  })

  it('keeps the old base when the change is cancelled', async () => {
    renderSetting()

    await userEvent.selectOptions(selector(), 'USD')
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(apiPut).not.toHaveBeenCalled()
    expect(selector()).toHaveValue('BRL')
    expect(selector()).toHaveFocus()
    expect(screen.queryByRole('group', { name: 'Confirmar troca da moeda base' })).toBeNull()
  })

  it('keeps the hint and asks with the whole sentence', async () => {
    renderSetting()
    expect(selector()).toHaveAccessibleDescription('Trocar não converte valores.')

    await userEvent.selectOptions(selector(), 'USD')

    const panel = screen.getByRole('group', { name: 'Confirmar troca da moeda base' })
    expect(panel.querySelector('p')?.textContent).toBe(
      'Trocar de BRL para USD? Nenhum valor é convertido. Os valores já registrados e os futuros mantêm os mesmos números; muda apenas a moeda em que a base é lida.',
    )
  })

  it('locks the panel while sending, and keeps it under the refusal of the server', async () => {
    let refuse: (error: unknown) => void = () => {}
    apiPut.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    renderSetting()

    await userEvent.selectOptions(selector(), 'USD')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    expect(await screen.findByRole('button', { name: 'Trocando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(selector()).toHaveAttribute('aria-disabled', 'true')

    refuse(new ApiError(500, 'Erro', 'Erro inventado.'))

    expect((await screen.findByRole('alert')).textContent).toBe('Erro inventado.')
    expect(screen.getByRole('group', { name: 'Confirmar troca da moeda base' })).toBeInTheDocument()
  })

  it('sends the base with the current values of the other fields only on confirmation', async () => {
    apiPut.mockResolvedValue({ ...SETTINGS, baseCurrency: 'USD' })
    const client = renderSetting()

    await userEvent.selectOptions(selector(), 'USD')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    expect(apiPut).toHaveBeenCalledWith('/settings', {
      baseCurrency: 'USD',
      minimumCashBuffer: 1000,
      maxInstallmentCommitmentRatio: 0.3,
      monthlyOpportunityRate: 0.01,
      budgetWarningThreshold: 0.8,
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Moeda base alterada para USD.')
    expect(client.getQueryData<typeof SETTINGS>(['settings'])?.baseCurrency).toBe('USD')
    expect(screen.queryByRole('group', { name: 'Confirmar troca da moeda base' })).toBeNull()
  })

  it('reads every dependent screen again once the change is confirmed', async () => {
    const dependent = [
      'accounts',
      'accounts-overview',
      'budgets',
      'commitments',
      'credit-cards',
      'dashboard',
      'forecast',
      'insights',
      'legacy-conversions',
      'reports',
      'statement-imports',
      'transactions',
      'wishlist',
    ]
    apiPut.mockResolvedValue({ ...SETTINGS, baseCurrency: 'USD' })
    const client = renderSetting()
    for (const root of dependent) client.setQueryData([root], {})

    await userEvent.selectOptions(selector(), 'USD')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Moeda base alterada para USD.')
    expect(dependent.filter((root) => client.getQueryState([root])?.isInvalidated)).toEqual(dependent)
    // The settings themselves come from the answer, not from a second read.
    expect(client.getQueryState(['settings'])?.isInvalidated).toBe(false)
    expect(client.getQueryData<typeof SETTINGS>(['settings'])?.baseCurrency).toBe('USD')
  })

  it('shows the server message verbatim when the change is blocked with a 422', async () => {
    const message = 'A moeda base não pode mais ser alterada: já existem 3 transações registradas.'
    apiPut.mockRejectedValue(
      new ApiError(422, 'Troca bloqueada', message, 'BASE_CURRENCY_CHANGE_BLOCKED'),
    )
    renderSetting()

    await userEvent.selectOptions(selector(), 'EUR')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(alert.textContent).toBe(message)
  })
})

describe('BaseCurrencySetting: when the change is refused', () => {
  async function expectRefused(reason: RegExp) {
    expect(selector()).toHaveAttribute('aria-disabled', 'true')
    expect(selector()).toHaveAccessibleDescription(reason)

    // The control ignores the choice instead of dropping out of the tab order.
    await userEvent.selectOptions(selector(), 'USD')
    expect(selector()).toHaveValue('BRL')
    expect(screen.queryByRole('group', { name: 'Confirmar troca da moeda base' })).toBeNull()
    expect(apiPut).not.toHaveBeenCalled()
  }

  it('explains that existing data pins the base, even on a clean device', async () => {
    setVault('KNOWN_SAFE')
    renderSetting({ baseCurrencyChangeable: false })

    await expectRefused(/já existem dados registrados nela/i)
    expect(selector()).toHaveAccessibleDescription(/nada é convertido/i)
    expect(screen.queryByRole('link', { name: 'Abrir central de sincronização' })).toBeNull()
  })

  it.each([
    [1, 'Há 1 alteração offline não sincronizada'],
    [3, 'Há 3 alterações offline não sincronizadas'],
  ])('KNOWN_PENDING with %i pending: %s, with a way to sync', async (total, text) => {
    setVault('KNOWN_PENDING', { total })
    renderSetting()

    await expectRefused(new RegExp(text))
    expect(screen.getByRole('link', { name: 'Abrir central de sincronização' })).toHaveAttribute(
      'href',
      '/offline-sync',
    )
  })

  it.each<DestructiveRisk>(['UNKNOWN_LOCKED', 'UNKNOWN_CORRUPTED'])(
    '%s asks the user to unlock to verify, with the sync link',
    async (risk) => {
      setVault(risk)
      renderSetting()

      await expectRefused(/desbloqueie para verificar/i)
      expect(
        screen.getByRole('link', { name: 'Abrir central de sincronização' }),
      ).toHaveAttribute('href', '/offline-sync')
    },
  )

  it('BUSY says the offline copy is still being checked', async () => {
    setVault('BUSY', { state: 'UNLOCKING' })
    renderSetting()

    await expectRefused(/ainda está sendo verificada/i)
    expect(screen.queryByRole('link', { name: 'Abrir central de sincronização' })).toBeNull()
  })

  it('offline read-only needs a connection, even when the copy is known safe', async () => {
    setVault('KNOWN_SAFE', { state: 'UNLOCKED_OFFLINE' })
    renderSetting()

    await expectRefused(/só funciona quando o Finora está respondendo/i)
  })

  const LINK = ' Abrir central de sincronização'

  it.each<[string, DestructiveRisk, { total?: number; state?: VaultState; changeable?: boolean }, string]>([
    ['data', 'KNOWN_SAFE', { changeable: false }, 'A moeda base não pode mais ser trocada: já existem dados registrados nela. Nada é convertido, então trocar a moeda mudaria o significado desses valores.'],
    ['offline', 'KNOWN_SAFE', { state: 'UNLOCKED_OFFLINE' }, 'Trocar a moeda base só funciona quando o Finora está respondendo. Com a cópia offline aberta, esta tela é somente leitura.'],
    ['one unsent', 'KNOWN_PENDING', { total: 1 }, `Há 1 alteração offline não sincronizada. Sincronize antes de trocar a moeda base.${LINK}`],
    ['several unsent', 'KNOWN_PENDING', { total: 3 }, `Há 3 alterações offline não sincronizadas. Sincronize antes de trocar a moeda base.${LINK}`],
    ['locked', 'UNKNOWN_LOCKED', {}, `Este computador tem uma cópia offline bloqueada, que pode guardar alterações não sincronizadas. Para trocar a moeda base, desbloqueie para verificar.${LINK}`],
    ['unreadable', 'UNKNOWN_CORRUPTED', {}, `A cópia offline deste computador não pôde ser lida e pode guardar alterações não sincronizadas. Para trocar a moeda base, desbloqueie para verificar.${LINK}`],
    ['being checked', 'BUSY', { state: 'UNLOCKING' }, 'A cópia offline deste computador ainda está sendo verificada. Aguarde um instante para trocar a moeda base.'],
  ])('words the reason exactly and gives it no role (%s)', (_, risk, options, text) => {
    setVault(risk, options)
    renderSetting({ baseCurrencyChangeable: options.changeable ?? true })

    const reason = document.getElementById(selector().getAttribute('aria-describedby')!.split(' ')[0])!
    expect(reason.textContent).toBe(text)
    expect(reason).not.toHaveAttribute('role')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the control keyboard-focusable and ties the reason to it', async () => {
    setVault('UNKNOWN_LOCKED')
    renderSetting()

    await userEvent.tab()
    expect(selector()).toHaveFocus()

    const reasonId = selector().getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    const reason = document.getElementById(reasonId!.split(' ')[0])
    expect(reason).toHaveTextContent(/desbloqueie para verificar/i)
    // The reason is text plus a decorative icon, never colour alone.
    expect(reason?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')

    // The link inside the reason is the next stop in the tab order.
    await userEvent.tab()
    expect(screen.getByRole('link', { name: 'Abrir central de sincronização' })).toHaveFocus()
  })
})

describe('SettingsPage: minimum cash buffer follows the base currency', () => {
  function renderPage() {
    return render(
      <QueryClientProvider client={newClient()}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('labels the buffer in BRL and keeps the two decimals', async () => {
    apiGet.mockResolvedValue(SETTINGS)
    renderPage()

    expect(await screen.findByLabelText('Reserva mínima de caixa (BRL)')).toHaveValue('1000,00')
  })

  it('labels the buffer in USD with two decimals', async () => {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency: 'USD', minimumCashBuffer: 2500.5 })
    renderPage()

    expect(await screen.findByLabelText('Reserva mínima de caixa (USD)')).toHaveValue('2500,50')
  })

  it('labels the buffer in JPY and shows no decimals', async () => {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 150000 })
    renderPage()

    const field = await screen.findByLabelText('Reserva mínima de caixa (JPY)')
    expect(field).toHaveValue('150000')
    expect((field as HTMLInputElement).value).not.toContain(',00')
  })

  it('refuses a fractional buffer in JPY instead of rounding it', async () => {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 150000 })
    renderPage()

    const field = await screen.findByLabelText('Reserva mínima de caixa (JPY)')
    await userEvent.clear(field)
    await userEvent.type(field, '1500,50')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/o iene não tem centavos/i)
    expect(apiPut).not.toHaveBeenCalled()
  })

  it('never rounds a stored yen buffer with centavos in the field', async () => {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 100.5 })
    renderPage()

    expect(await screen.findByLabelText('Reserva mínima de caixa (JPY)')).toHaveValue('100,50')
  })

  it('saves a whole-yen buffer as a number without touching the base', async () => {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 150000 })
    apiPut.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 200000 })
    renderPage()

    const field = await screen.findByLabelText('Reserva mínima de caixa (JPY)')
    await userEvent.clear(field)
    await userEvent.type(field, '200000')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    const [path, body] = apiPut.mock.calls[0]
    expect(path).toBe('/settings')
    expect(body.minimumCashBuffer).toBe(200000)
    expect(body).not.toHaveProperty('baseCurrency')
  })

  it('re-labels the buffer once the base change is confirmed', async () => {
    apiGet.mockResolvedValue(SETTINGS)
    apiPut.mockResolvedValue({ ...SETTINGS, baseCurrency: 'JPY', minimumCashBuffer: 1000 })
    renderPage()

    await screen.findByLabelText('Reserva mínima de caixa (BRL)')
    await userEvent.selectOptions(selector(), 'JPY')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    const field = await screen.findByLabelText('Reserva mínima de caixa (JPY)')
    expect(field).toHaveValue('1000')
  })
})
