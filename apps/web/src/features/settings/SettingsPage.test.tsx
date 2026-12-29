import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getThemePreference } from '../../lib/theme'
import type { VaultState } from '../../offline/VaultProvider'

/**
 * The page is long, so it carries an index. The index is built from the same
 * list as the sections; these tests hold it to that: every link lands on a
 * section that exists, and the danger zone is offered only when there is a
 * local copy to delete.
 */

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { get: apiGet, put: apiPut } }
})

let vaultState: VaultState = 'ABSENT'

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({
    state: vaultState,
    destructiveRisk: vaultState === 'ABSENT' ? 'NO_LOCAL_COPY' : 'KNOWN_SAFE',
    counts: { total: 0 },
  }),
}))

vi.mock('./OfflineSettings', () => ({ default: () => null }))
vi.mock('./CategoryManager', () => ({ default: () => null }))
vi.mock('../notifications/NotificationPreferences', () => ({ default: () => null }))

const { default: SettingsPage } = await import('./SettingsPage')

const SETTINGS = {
  baseCurrency: 'BRL' as const,
  baseCurrencyChangeable: true,
  minimumCashBuffer: 1000,
  maxInstallmentCommitmentRatio: 0.3,
  monthlyOpportunityRate: 0.01,
  budgetWarningThreshold: 0.8,
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

function renderPage(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function index() {
  return screen.getByRole('navigation', { name: 'Seções de configurações' })
}

beforeEach(() => {
  apiGet.mockReset()
  apiGet.mockResolvedValue(SETTINGS)
  vaultState = 'ABSENT'
})

describe('SettingsPage: section index', () => {
  it('lists the sections in page order, each link pointing at a section that exists', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const links = within(index()).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      'Aparência',
      'Moeda base',
      'Categorias',
      'Premissas',
      'Notificações',
      'Exportar dados',
      'Acesso offline',
    ])
    for (const link of links) {
      const target = link.getAttribute('href')
      expect(target).toMatch(/^#settings-/)
      const section = document.getElementById((target as string).slice(1))
      expect(section).not.toBeNull()
      expect(section?.tagName).toBe('SECTION')
    }
  })

  it('names every section by its own heading, so the index and the page agree', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    for (const link of within(index()).getAllByRole('link')) {
      const section = document.getElementById((link.getAttribute('href') as string).slice(1))
      const heading = within(section as HTMLElement).getByRole('heading', { level: 2 })
      // "Premissas" is the short form of "Premissas dos cálculos".
      expect(heading.textContent).toContain(link.textContent)
    }
  })

  it('offers the danger zone only while this device holds an offline copy', async () => {
    const absent = renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')
    expect(within(index()).queryByRole('link', { name: 'Zona de risco' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Zona de risco' })).toBeNull()
    absent.unmount()

    vaultState = 'LOCKED'
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')
    const link = within(index()).getByRole('link', { name: 'Zona de risco' })
    expect(link).toHaveAttribute('href', '#settings-risco')
    expect(document.getElementById('settings-risco')).toBe(
      screen.getByRole('region', { name: 'Zona de risco' }),
    )
  })

  it('puts the danger zone last', async () => {
    vaultState = 'UNLOCKED_ONLINE'
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const links = within(index()).getAllByRole('link')
    expect(links[links.length - 1]).toHaveTextContent('Zona de risco')
    const regions = screen.getAllByRole('region')
    expect(regions[regions.length - 1]).toHaveAccessibleName('Zona de risco')
  })
})

describe('SettingsPage: appearance', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the three themes as pressed-state buttons and moves the pressed one', async () => {
    // This environment has no storage of its own.
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
    renderPage()
    const group = screen.getByRole('group', { name: 'Tema' })

    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Claro',
      'Escuro',
      'Sistema',
    ])
    await userEvent.click(within(group).getByRole('button', { name: 'Escuro' }))

    expect(within(group).getByRole('button', { name: 'Escuro' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).getByRole('button', { name: 'Claro' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(group).getAllByRole('button', { pressed: true })).toHaveLength(1)
    // Applied at once and remembered for the next start.
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(getThemePreference()).toBe('dark')

    // Pressing the chosen one again leaves it chosen.
    await userEvent.click(within(group).getByRole('button', { name: 'Escuro' }))
    expect(within(group).getByRole('button', { name: 'Escuro' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('SettingsPage: the assumptions form', () => {
  beforeEach(() => {
    apiPut.mockReset()
  })

  it('has the four fields, with their hints, in order', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const section = screen.getByRole('region', { name: 'Premissas dos cálculos' })
    const fields = [...section.querySelectorAll('input')]
    const expected = [
      ['Reserva mínima de caixa (BRL)', 'Piso do caixa após uma compra à vista.'],
      ['Comprometimento máximo da renda (%)', 'Teto de parcelas e recorrentes sobre a renda.'],
      ['Taxa de oportunidade mensal (%)', 'Rendimento se o dinheiro ficasse aplicado.'],
      ['Alerta de orçamento (%)', 'Consumo a partir do qual o orçamento entra em atenção.'],
    ]
    expect(fields).toHaveLength(expected.length)
    expected.forEach(([name, hint], index) => {
      expect(fields[index]).toHaveAccessibleName(name)
      expect(fields[index]).toHaveAccessibleDescription(hint)
    })
  })

  it.each([
    ['Comprometimento máximo da renda (%)', '101', 'O comprometimento máximo deve estar entre 0% e 100%.'],
    ['Comprometimento máximo da renda (%)', '-1', 'O comprometimento máximo deve estar entre 0% e 100%.'],
    ['Taxa de oportunidade mensal (%)', '21', 'A taxa de oportunidade deve estar entre 0% e 20% ao mês.'],
    ['Alerta de orçamento (%)', '101', 'O alerta de orçamento deve estar entre 0% e 100%.'],
  ])('refuses %s = %s in place of the saved line', async (label, typed, message) => {
    apiPut.mockResolvedValue(SETTINGS)
    renderPage()
    const field = await screen.findByLabelText(label)
    const valid = (field as HTMLInputElement).value
    const save = screen.getByRole('button', { name: 'Salvar premissas' })
    await userEvent.click(save)
    expect(await screen.findByText('Configurações salvas.')).toBeInTheDocument()

    await userEvent.clear(field)
    await userEvent.type(field, typed)
    await userEvent.click(save)

    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText('Configurações salvas.')).toBeNull()
    expect((field as HTMLInputElement).value).toBe(typed)
    expect(apiPut).toHaveBeenCalledTimes(1)

    await userEvent.clear(field)
    await userEvent.type(field, valid)
    await userEvent.click(save)

    expect(await screen.findByText('Configurações salvas.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // Without either one the control falls back to the browser's font and black ink.
  it('leaves no field or select outside the reach of a font and ink rule', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const section = screen.getByRole('region', { name: 'Premissas dos cálculos' })
    for (const input of section.querySelectorAll('input')) expect(input).toHaveClass('input')
    const select = screen.getByRole('combobox', { name: 'Moeda base' })
    expect(select.closest('[data-kit]:not([data-kit="self"])')).not.toBeNull()
  })

  it('says it is saving and takes no second press meanwhile', async () => {
    apiPut.mockReturnValue(new Promise(() => {}))
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()
  })
})

describe('SettingsPage: one line per control, the rest behind a disclosure', () => {
  it('gives each assumption a short helper line and keeps the full sentences folded', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const section = screen.getByRole('region', { name: 'Premissas dos cálculos' })
    expect(within(section).getByText('Piso do caixa após uma compra à vista.')).toBeInTheDocument()

    const summary = within(section).getByText('O que cada premissa faz')
    const details = summary.closest('details') as HTMLElement
    expect(details).not.toHaveAttribute('open')
    expect(details).toHaveTextContent(
      'Uma compra à vista nunca deve deixar o caixa abaixo desse valor.',
    )
    expect(details).toHaveTextContent('0 compara apenas valores nominais.')
  })

  it('keeps the projection disclaimer word for word, outside the fold', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const disclaimer = screen.getByText(
      'As recomendações do Finora são projeções baseadas nos seus dados e nessas premissas — não são aconselhamento financeiro profissional.',
    )
    expect(disclaimer.closest('details')).toBeNull()
  })

  it('folds the base currency rule and the category rules behind one line each', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    const base = screen.getByText('Quando a moeda base pode mudar').closest('details') as HTMLElement
    expect(base).toHaveTextContent('Só pode ser trocada enquanto ainda não há dados registrados nela.')
    const categories = screen.getByText('Regras de exclusão e de tipo').closest('details') as HTMLElement
    expect(categories).toHaveTextContent('Uma categoria com transações não pode ser excluída')
  })
})

describe('SettingsPage: the notification permission box', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function wrapper() {
    return document.querySelector('.settings-notifications') as HTMLElement
  }

  it('tells the stylesheet when the browser denied the permission, so the box can warn', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    expect(wrapper()).toHaveAttribute('data-permission', 'denied')
  })

  it('follows the permission when the window gets its focus back', async () => {
    const notification = { permission: 'default' }
    vi.stubGlobal('Notification', notification)
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')
    expect(wrapper()).toHaveAttribute('data-permission', 'default')

    notification.permission = 'granted'
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(wrapper()).toHaveAttribute('data-permission', 'granted')
  })

  it('calls a browser without notifications "unsupported"', async () => {
    renderPage()
    await screen.findByLabelText('Reserva mínima de caixa (BRL)')

    expect(wrapper()).toHaveAttribute('data-permission', 'unsupported')
  })
})

describe('SettingsPage: the typed assumptions', () => {
  beforeEach(() => {
    apiPut.mockReset()
    apiPut.mockResolvedValue(SETTINGS)
  })

  async function save() {
    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))
  }

  // Several print a long floating tail. The API refuses more than 6 decimals,
  // so the stored rate has to go back exactly: 0.000011 and 0.000027 do not
  // survive a bare * 100 then / 100.
  it.each([0.000001, 0.000011, 0.000027, 0.0007, 0.07, 0.14, 0.2])(
    'saves the rate %j the page itself printed, untouched',
    async (monthlyOpportunityRate) => {
      apiGet.mockResolvedValue({ ...SETTINGS, monthlyOpportunityRate })
      renderPage()
      await screen.findByLabelText('Reserva mínima de caixa (BRL)')
      await save()

      expect(apiPut).toHaveBeenCalledTimes(1)
      expect(apiPut.mock.calls[0][1].monthlyOpportunityRate).toBe(monthlyOpportunityRate)
    },
  )

  it.each(['1,500.00', '1,500'])(
    'refuses the unclear reserve %s and sends nothing',
    async (typed) => {
      renderPage()
      const field = await screen.findByLabelText('Reserva mínima de caixa (BRL)')
      await userEvent.clear(field)
      await userEvent.type(field, typed)
      await save()

      expect(screen.getByText('Informe um valor numérico válido.')).toBeInTheDocument()
      expect(apiPut).not.toHaveBeenCalled()
    },
  )

  async function saveReserve(baseCurrency: 'BRL' | 'JPY', typed: string) {
    apiGet.mockResolvedValue({ ...SETTINGS, baseCurrency })
    renderPage()
    const field = await screen.findByLabelText(`Reserva mínima de caixa (${baseCurrency})`)
    await userEvent.clear(field)
    if (typed) await userEvent.type(field, typed)
    await save()
  }

  const BLANK = 'Informe um valor válido para a reserva mínima.'
  const INVALID = 'Informe um valor numérico válido.'
  const NEGATIVE = 'A reserva mínima não pode ser negativa.'
  const NO_CENTS = 'O iene não tem centavos: informe um valor inteiro.'
  const TWO_DECIMALS = 'Use no máximo duas casas decimais.'

  it.each([
    ['BRL', '10,1234', TWO_DECIMALS],
    ['BRL', '', BLANK],
    ['BRL', '   ', BLANK],
    ['BRL', 'abc', INVALID],
    ['BRL', '1.2.3', INVALID],
    ['BRL', '-5', NEGATIVE],
    ['BRL', '-1.000', NEGATIVE],
    ['JPY', '1,500', INVALID],
    ['JPY', '1,500.00', INVALID],
    ['JPY', '01.500', INVALID],
    ['JPY', 'abc', INVALID],
    ['JPY', '-1.500', NEGATIVE],
    ['JPY', '1,50', NO_CENTS],
    ['JPY', '0.500', NO_CENTS],
  ] as const)('refuses the %s reserve "%s" with "%s"', async (currency, typed, message) => {
    await saveReserve(currency, typed)

    expect(screen.getByText(message)).toBeInTheDocument()
    expect(apiPut).not.toHaveBeenCalled()
  })

  it.each([
    ['JPY', '1.500', 1500],
    ['JPY', '1.000.000', 1000000],
    ['BRL', '1.500', 1500],
  ] as const)('saves the %s reserve "%s" as %d', async (currency, typed, expected) => {
    await saveReserve(currency, typed)

    expect(apiPut).toHaveBeenCalledTimes(1)
    expect(apiPut.mock.calls[0][1].minimumCashBuffer).toBe(expected)
  })
})

describe('SettingsPage: what is read again after saving', () => {
  /** What the saved settings can change, besides `settings` itself. */
  const DEPENDENT = [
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

  beforeEach(() => {
    apiPut.mockReset()
  })

  /** The page, with an answer of every other screen already in the cache. */
  async function typeANewReserve() {
    const client = newClient()
    for (const root of DEPENDENT) client.setQueryData([root], {})
    renderPage(client)
    const field = await screen.findByLabelText('Reserva mínima de caixa (BRL)')
    await userEvent.clear(field)
    await userEvent.type(field, '2500')
    return { client, field }
  }

  function readAgain(client: QueryClient) {
    return DEPENDENT.filter((root) => client.getQueryState([root])?.isInvalidated)
  }

  it('reads every dependent screen again and takes the settings from the answer', async () => {
    const answer = { ...SETTINGS, minimumCashBuffer: 2500 }
    apiPut.mockResolvedValue(answer)
    const { client } = await typeANewReserve()

    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

    expect(await screen.findByText('Configurações salvas.')).toHaveAttribute('role', 'status')
    expect(readAgain(client)).toEqual(DEPENDENT)
    expect(client.getQueryData(['settings'])).toEqual(answer)
    expect(apiGet).toHaveBeenCalledTimes(1)
  })

  it.each(['refused', 'unanswered'] as const)(
    'reads nothing as saved and keeps what was typed when the save is %s',
    async (outcome) => {
      const { ApiError, NetworkError } = await import('../../lib/api')
      const failure =
        outcome === 'refused' ? new ApiError(422, 'Recusado', 'Reserva recusada.') : new NetworkError()
      apiPut.mockRejectedValue(failure)
      const { client, field } = await typeANewReserve()

      await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(failure.message)
      expect(field).toHaveValue('2500')
      expect(screen.queryByText('Configurações salvas.')).toBeNull()
      expect(readAgain(client)).toEqual([])
      expect(client.getQueryData(['settings'])).toEqual(SETTINGS)
      expect(apiGet).toHaveBeenCalledTimes(1)
    },
  )
})

describe('SettingsPage: when the settings cannot be read', () => {
  const sentences = [
    'A moeda base não pôde ser lida agora.',
    'As premissas não puderam ser lidas agora.',
  ]

  it('does not ask twice to try again when the API did not answer', async () => {
    const { NetworkError } = await import('../../lib/api')
    apiGet.mockRejectedValue(new NetworkError())
    renderPage()

    for (const sentence of sentences) {
      expect(await screen.findByText(sentence)).toBeInTheDocument()
    }
    for (const alert of screen.getAllByRole('alert')) {
      expect(alert).not.toHaveTextContent('Tente novamente.')
    }
  })

  it('keeps the advice to try again after any other failure', async () => {
    const { ApiError } = await import('../../lib/api')
    apiGet.mockRejectedValue(new ApiError(500, 'Erro', 'Erro interno.'))
    renderPage()

    for (const sentence of sentences) {
      expect(await screen.findByText(`${sentence} Tente novamente.`)).toBeInTheDocument()
    }
  })

  it('offers a retry in the base currency and in the assumptions, and recovers', async () => {
    const { NetworkError } = await import('../../lib/api')
    apiGet.mockRejectedValueOnce(new NetworkError())
    renderPage()

    const retries = await screen.findAllByRole('button', { name: 'Tentar novamente' })
    expect(retries).toHaveLength(2)
    expect(screen.getByRole('region', { name: 'Moeda base' })).toContainElement(retries[0])
    expect(screen.getByRole('region', { name: 'Premissas dos cálculos' })).toContainElement(retries[1])

    await userEvent.click(retries[0])
    expect(await screen.findByLabelText('Reserva mínima de caixa (BRL)')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
