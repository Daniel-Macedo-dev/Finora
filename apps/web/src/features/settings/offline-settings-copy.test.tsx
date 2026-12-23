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
  useCurrentUser: () => ({
    data: { id: 1, displayName: 'Dona', username: 'dona.sintetica', hasRecoveryCode: true },
  }),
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

describe('layout do acesso offline', () => {
  it('lista os fatos numa única lista de definição, cada rótulo com o seu valor', () => {
    const { container } = renderSettings()

    const lists = container.querySelectorAll('dl')
    expect(lists).toHaveLength(1)
    const [facts] = Array.from(lists)
    const labels = Array.from(facts.querySelectorAll('dt')).map((term) => term.textContent)
    expect(labels).toEqual([
      'Instalação',
      'Serviço offline',
      'Cópia offline',
      'Alterações offline pendentes',
      'Última sincronização',
    ])
    expect(facts.querySelectorAll('dd')).toHaveLength(labels.length)
    // Terms and values alternate directly: one grid, two columns.
    for (const child of Array.from(facts.children)) {
      expect(['DT', 'DD']).toContain(child.tagName)
    }
  })

  it('põe os controles num bloco próprio, separado dos fatos, com o aviso da senha antes dos campos', () => {
    const { container } = renderSettings()

    const block = screen.getByRole('group', { name: 'Ativar acesso offline' })
    const facts = container.querySelector('dl') as HTMLElement
    expect(block).not.toContainElement(facts)
    expect(block).toContainElement(screen.getByLabelText('Senha offline (mínimo de 12 caracteres)'))
    expect(block).toContainElement(
      screen.getByRole('button', { name: 'Ativar acesso offline neste computador' }),
    )

    const warning = block.querySelector('.settings-notice-warning') as HTMLElement
    expect(warning).toHaveTextContent(
      'A senha offline é separada da senha da conta e não pode ser recuperada pelo Finora. Se perdê-la, exclua e recrie a cópia local. Sair da conta também exclui a cópia.',
    )
    const field = screen.getByLabelText('Senha offline (mínimo de 12 caracteres)')
    expect(warning.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('mantém o texto de como o acesso offline funciona, dobrado num disclosure', () => {
    renderSettings()

    const summary = screen.getByText('Como o acesso offline funciona')
    const details = summary.closest('details') as HTMLElement
    expect(details).not.toHaveAttribute('open')
    expect(details).toHaveTextContent('O acesso offline é opcional.')
    expect(details).toHaveTextContent(
      'somente com o aplicativo aberto, com o Finora respondendo e com a cópia offline desbloqueada',
    )
  })
})
