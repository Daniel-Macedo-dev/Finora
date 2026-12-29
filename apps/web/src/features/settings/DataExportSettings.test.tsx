import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultState } from '../../offline/VaultProvider'

/**
 * The export is the one place where the owner's financial data leaves the
 * server as a plain file. So the screen has to do three things well: say, before
 * the buttons, that the file is not encrypted; fire exactly one request per
 * click; and report what happened in words (success, and each kind of failure).
 * Nothing financial is computed here: the file is whatever the server sent.
 */

const { postBlob } = vi.hoisted(() => ({ postBlob: vi.fn() }))

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { postBlob } }
})

let vaultState: VaultState = 'ABSENT'

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({ state: vaultState }),
}))

const { ApiError, NetworkError, OfflineMutationError } = await import('../../lib/api')
const { default: DataExportSettings } = await import('./DataExportSettings')

const CSV_BUTTONS: Array<[string, string]> = [
  ['Baixar Transações (CSV)', '/exports/transactions.csv'],
  ['Baixar Contas (CSV)', '/exports/accounts.csv'],
  ['Baixar Categorias (CSV)', '/exports/categories.csv'],
  ['Baixar Cartões de crédito (CSV)', '/exports/credit-cards.csv'],
  ['Baixar Metas (CSV)', '/exports/goals.csv'],
  ['Baixar Lista de desejos (CSV)', '/exports/wishlist.csv'],
]

function file(filename: string | null) {
  return { blob: new Blob(['id\n1\n'], { type: 'text/csv' }), filename }
}

let clickedLinks: Array<{ download: string; href: string }> = []
let createObjectURL: ReturnType<typeof vi.fn>
let revokeObjectURL: ReturnType<typeof vi.fn>

beforeEach(() => {
  vaultState = 'ABSENT'
  postBlob.mockReset()
  clickedLinks = []
  createObjectURL = vi.fn(() => 'blob:finora-test')
  revokeObjectURL = vi.fn()
  // jsdom has no object URLs: install them for the test and remove them after.
  URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL
  // jsdom cannot navigate: record the anchor instead of following it.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clickedLinks.push({ download: this.download, href: this.href })
  })
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(URL, 'createObjectURL')
  Reflect.deleteProperty(URL, 'revokeObjectURL')
  vi.restoreAllMocks()
})

function renderExport() {
  return render(<DataExportSettings />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    ),
  })
}

describe('DataExportSettings: what the person reads before downloading', () => {
  it('says the file is not encrypted, as a note that every button is described by', () => {
    renderExport()

    const notice = screen.getByRole('note')
    expect(notice).toHaveTextContent(/não é criptografad/i)
    expect(notice).toHaveTextContent(/texto/i)
    expect(notice).toHaveTextContent(/não compartilhe/i)

    const buttons = screen.getAllByRole('button')
    for (const button of buttons) {
      expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(notice.id)
      expect(button).toHaveAccessibleDescription(expect.stringContaining('não é criptografado'))
    }
  })

  it('puts the notice before the first button in reading order', () => {
    renderExport()

    const notice = screen.getByRole('note')
    const first = screen.getAllByRole('button')[0]
    expect(notice.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('offers exactly seven downloads, each with its own name', () => {
    renderExport()

    const names = screen.getAllByRole('button').map((button) => button.textContent)
    expect(names).toEqual([...CSV_BUTTONS.map(([name]) => name), 'Baixar tudo (JSON)'])
    expect(new Set(names).size).toBe(7)
  })

  it('says what the JSON covers and what it leaves out', () => {
    renderExport()

    const json = screen.getByRole('button', { name: 'Baixar tudo (JSON)' })
    const description = json.getAttribute('aria-describedby') ?? ''
    const text = description
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
    expect(text).toMatch(/cotações de câmbio/)
    expect(text).toMatch(/moeda base/)
    expect(text).toMatch(/schemaVersion: 1/)
    expect(text).toMatch(/orçamentos/)
    expect(text).toMatch(/itens recorrentes/)
    expect(text).toMatch(/compras e faturas de cartão/)
    expect(text).toMatch(/ainda não/i)
  })
})

describe('DataExportSettings: downloading', () => {
  it.each(CSV_BUTTONS)('"%s" posts to %s', async (name, path) => {
    postBlob.mockResolvedValue(file('finora-x-2026-12-09.csv'))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name }))

    await waitFor(() => expect(postBlob).toHaveBeenCalledTimes(1))
    expect(postBlob).toHaveBeenCalledWith(path)
  })

  it('posts the JSON export to /exports/all.json', async () => {
    postBlob.mockResolvedValue(file('finora-all-2026-12-09.json'))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar tudo (JSON)' }))

    await waitFor(() => expect(postBlob).toHaveBeenCalledWith('/exports/all.json'))
  })

  it('saves the file under the server name and announces it', async () => {
    postBlob.mockResolvedValue(file('finora-transactions-2026-12-09.csv'))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Transações (CSV)' }))

    expect(await screen.findByText('Arquivo baixado: finora-transactions-2026-12-09.csv')).toBeVisible()
    expect(clickedLinks).toEqual([
      { download: 'finora-transactions-2026-12-09.csv', href: 'blob:finora-test' },
    ])
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    // The temporary link does not stay in the page.
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('falls back to <slug>.csv and all.json when the server sends no name', async () => {
    postBlob.mockResolvedValue(file(null))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Cartões de crédito (CSV)' }))
    await screen.findByText('Arquivo baixado: credit-cards.csv')
    await userEvent.click(screen.getByRole('button', { name: 'Baixar tudo (JSON)' }))
    await screen.findByText('Arquivo baixado: all.json')

    expect(clickedLinks.map((link) => link.download)).toEqual(['credit-cards.csv', 'all.json'])
  })

  it('revokes the object URL after the download starts and keeps nothing in storage', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const stored = vi.spyOn(Storage.prototype, 'setItem')
    postBlob.mockResolvedValue(file('finora-goals-2026-12-09.csv'))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Metas (CSV)' }))
    await screen.findByText('Arquivo baixado: finora-goals-2026-12-09.csv')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:finora-test')
    // The file is handed to the browser and nowhere else.
    expect(stored).not.toHaveBeenCalled()
  })

  it('lets only one export run: the active button says it is working, the rest are off', async () => {
    let finish: (value: ReturnType<typeof file>) => void = () => undefined
    postBlob.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Contas (CSV)' }))

    const working = await screen.findByRole('button', { name: /Gerando/ })
    expect(working).toBeDisabled()
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    expect(screen.getByRole('status')).toHaveTextContent('Gerando o arquivo…')

    await act(async () => finish(file('finora-accounts-2026-12-09.csv')))

    await screen.findByText('Arquivo baixado: finora-accounts-2026-12-09.csv')
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeEnabled()
    }
  })

  it('sends a single request when the button is clicked twice in a row', async () => {
    postBlob.mockReturnValue(new Promise(() => undefined))
    renderExport()

    const button = screen.getByRole('button', { name: 'Baixar Transações (CSV)' })
    await userEvent.dblClick(button)

    expect(postBlob).toHaveBeenCalledTimes(1)
  })

  it('does not start a second export while the first is still running', async () => {
    postBlob.mockReturnValue(new Promise(() => undefined))
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Transações (CSV)' }))
    await userEvent.click(screen.getByRole('button', { name: 'Baixar tudo (JSON)' }))

    expect(postBlob).toHaveBeenCalledTimes(1)
  })
})

describe('DataExportSettings: when it fails', () => {
  async function failWith(error: unknown) {
    postBlob.mockRejectedValue(error)
    renderExport()
    await userEvent.click(screen.getByRole('button', { name: 'Baixar Transações (CSV)' }))
    return screen.findByRole('alert')
  }

  it('asks for a new sign-in on 401 and on 403', async () => {
    expect(await failWith(new ApiError(401, 'Não autenticado', 'x'))).toHaveTextContent(/sessão/i)
  })

  it('says the same for 403', async () => {
    expect(await failWith(new ApiError(403, 'Acesso negado', 'x'))).toHaveTextContent(/sessão/i)
  })

  it('answers a server error in plain words, without the raw detail', async () => {
    const alert = await failWith(new ApiError(500, 'Erro interno', 'NullPointerException at x'))
    expect(alert).toHaveTextContent('Não foi possível gerar o arquivo. Tente novamente.')
    expect(alert).not.toHaveTextContent('NullPointerException')
  })

  it('answers a network failure the same way', async () => {
    expect(await failWith(new NetworkError())).toHaveTextContent(
      'Não foi possível gerar o arquivo. Tente novamente.',
    )
  })

  it('explains that exporting needs a connection when the client refuses offline', async () => {
    expect(await failWith(new OfflineMutationError())).toHaveTextContent(/exportar só funciona quando o finora está respondendo/i)
  })

  it('saves nothing and lets the person try again', async () => {
    const alert = await failWith(new NetworkError())
    expect(alert).toBeVisible()
    expect(clickedLinks).toHaveLength(0)
    expect(createObjectURL).not.toHaveBeenCalled()

    postBlob.mockResolvedValue(file('finora-transactions-2026-12-09.csv'))
    await userEvent.click(screen.getByRole('button', { name: 'Baixar Transações (CSV)' }))

    await screen.findByText('Arquivo baixado: finora-transactions-2026-12-09.csv')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('DataExportSettings: with the offline copy open', () => {
  it('turns every download off and says why', () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderExport()

    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    // The id is on the note itself, around the element that holds its words.
    const reason = screen
      .getByText(/exportar só funciona quando o finora está respondendo/i)
      .closest('[data-slot="alert"]') as HTMLElement
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(reason.id)
    }
    // A standing explanation, not an error: nothing was attempted.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never calls the server', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderExport()

    await userEvent.click(screen.getByRole('button', { name: 'Baixar Transações (CSV)' }))

    expect(postBlob).not.toHaveBeenCalled()
  })
})
