import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultState } from '../../offline/VaultProvider'

/**
 * The backup of the whole installation belongs to the Windows app: the section
 * and its index line exist only there, and only when the shell lends its bridge.
 */

let vaultState: VaultState = 'ABSENT'

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { get: () => new Promise(() => undefined) } }
})
vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({ state: vaultState, destructiveRisk: 'NO_LOCAL_COPY', counts: { total: 0 } }),
}))
vi.mock('./OfflineSettings', () => ({ default: () => null }))
vi.mock('./CategoryManager', () => ({ default: () => null }))
vi.mock('./DataExportSettings', () => ({ default: () => null }))
vi.mock('../notifications/NotificationPreferences', () => ({ default: () => null }))

const { default: SettingsPage } = await import('./SettingsPage')

const TITLE = 'Cópia de segurança'
const LEAD =
  'Um só arquivo com os dados de todas as contas de usuário, para restaurar neste computador ou em outro. É diferente de “Exportar dados”, que gera arquivos que o Finora não lê de volta.'
const BACKUP = 'Fazer cópia de segurança…'
const RESTORE = 'Restaurar cópia de segurança…'

const browserAgent = navigator.userAgent
const requestBackup = vi.fn()
const requestRestore = vi.fn()

function useAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

const useWindowsApp = () => useAgent('Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36')
const lendBridge = () => {
  window.finoraDesktop = { requestBackup, requestRestore }
}

beforeEach(() => {
  vaultState = 'ABSENT'
  requestBackup.mockReset()
  requestRestore.mockReset()
})

afterEach(() => {
  useAgent(browserAgent)
  delete window.finoraDesktop
})

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const indexLabels = () =>
  within(screen.getByRole('navigation', { name: 'Seções de configurações' }))
    .getAllByRole('link')
    .map((link) => link.textContent)

describe('the backup section in the Windows app', () => {
  beforeEach(() => {
    useWindowsApp()
    lendBridge()
  })

  it('sits right after "Exportar dados", on the page and in the index', () => {
    renderPage()

    const section = screen.getByRole('region', { name: TITLE })
    expect(within(section).getByText(LEAD)).toBeInTheDocument()
    expect(section.previousElementSibling).toBe(screen.getByRole('region', { name: 'Exportar dados' }))
    const labels = indexLabels()
    expect(labels[labels.indexOf('Exportar dados') + 1]).toBe(TITLE)
    expect(screen.getByRole('link', { name: TITLE })).toHaveAttribute('href', `#${section.id}`)
  })

  it('names each button by its visible text and calls its own function once, with nothing', async () => {
    const user = userEvent.setup()
    renderPage()

    const buttons = within(screen.getByRole('region', { name: TITLE })).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual([BACKUP, RESTORE])
    expect(buttons[0]).toHaveAccessibleName(BACKUP)
    expect(buttons[1]).toHaveAccessibleName(RESTORE)

    await user.click(buttons[0])
    expect(requestBackup.mock.calls).toEqual([[]])
    expect(requestRestore).not.toHaveBeenCalled()

    await user.click(buttons[1])
    expect(requestRestore.mock.calls).toEqual([[]])
    expect(requestBackup).toHaveBeenCalledTimes(1)
  })

  it('turns both buttons off with the offline copy open, as the export ones', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    const user = userEvent.setup()
    renderPage()

    for (const name of [BACKUP, RESTORE]) {
      const button = screen.getByRole('button', { name })
      expect(button).toBeDisabled()
      await user.click(button)
    }
    expect(requestBackup).not.toHaveBeenCalled()
    expect(requestRestore).not.toHaveBeenCalled()
  })
})

describe('where there is no backup section', () => {
  it.each([
    ['the Windows app without the bridge', useWindowsApp],
    ['a browser that happens to have the bridge', lendBridge],
    ['a plain browser', () => undefined],
  ])('%s', (_, arrange) => {
    arrange()
    renderPage()

    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: TITLE })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /cópia de segurança/i })).not.toBeInTheDocument()
    expect(indexLabels()).not.toContain(TITLE)
  })
})
