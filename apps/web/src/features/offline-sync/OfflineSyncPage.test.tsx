import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../offline/outbox/types'

/**
 * The sync screen's wiring: what each button on a queued entry does, and what
 * the person sees when the action fails. The vault is a stub so a failure can
 * be forced; the real provider is exercised by EditAndRetryFlow.test.tsx.
 */

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE',
  entries: [] as unknown[],
  counts: {
    total: 1,
    pending: 0,
    blocked: 0,
    syncing: 0,
    conflicts: 1,
    retryable: 0,
    permanent: 0,
  },
  replaying: false,
  lastSyncAt: null as string | null,
  error: null as string | null,
  retry: vi.fn(),
  discard: vi.fn(),
  resolve: vi.fn(),
  reviseAndRetry: vi.fn(),
  replay: vi.fn(),
  unlock: vi.fn(),
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

const { default: OfflineSyncPage } = await import('./OfflineSyncPage')
const { ConnectionProvider } = await import('../../offline/connection')

function conflictEntry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType: 'TRANSACTION',
    operation: 'UPDATE',
    target: { serverId: 1 },
    clientResourceId: 'c-1',
    baseVersion: 1,
    payload: { type: 'EXPENSE', amount: 25, description: 'Mercado', date: '2026-07-01' },
    dependencies: [],
    status: 'CONFLICT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH',
      localBaseVersion: 1,
      serverVersion: 2,
      serverSnapshot: { amount: 80 },
      resolutionOptions: ['KEEP_SERVER', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
      detail: 'O servidor tem uma versão mais recente.',
    },
    label: 'Mercado',
    ...overrides,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  // A wrapper, so that a test can draw the page again after the queue changed.
  return render(<OfflineSyncPage />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <ConnectionProvider>{children}</ConnectionProvider>
      </QueryClientProvider>
    ),
  })
}

async function openConflict(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
}

beforeEach(() => {
  vault.state = 'UNLOCKED_ONLINE'
  vault.entries = [conflictEntry()]
  vault.replaying = false
  vault.error = null
  vault.counts = {
    total: 1,
    pending: 0,
    blocked: 0,
    syncing: 0,
    conflicts: 1,
    retryable: 0,
    permanent: 0,
  }
  for (const key of ['retry', 'discard', 'resolve', 'reviseAndRetry', 'replay', 'unlock'] as const) {
    vault[key].mockReset()
    vault[key].mockResolvedValue(undefined)
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('edit and retry', () => {
  it('opens the dialog from the button instead of silently resolving', async () => {
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    expect(screen.getByRole('dialog', { name: 'Editar e tentar de novo' })).toBeVisible()
    expect(screen.getByLabelText('Descrição')).toHaveValue('Mercado')
    expect(vault.resolve).not.toHaveBeenCalled()
  })

  it('saves through reviseAndRetry and closes the dialog', async () => {
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, '31')
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(vault.reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      {
        type: 'EXPENSE',
        amount: 31,
        description: 'Mercado',
        date: '2026-07-01',
      },
      // Neither the snapshot, the payload nor the base names a currency: none is stamped.
      { expectedCurrency: null },
    )
  })

  it('cancel leaves the entry untouched', async () => {
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(vault.reviseAndRetry).not.toHaveBeenCalled()
    expect(vault.resolve).not.toHaveBeenCalled()
    expect(vault.discard).not.toHaveBeenCalled()
  })

  it('does not offer the button for a delete', async () => {
    vault.entries = [conflictEntry({ operation: 'DELETE', payload: {} })]
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)

    expect(screen.getByRole('button', { name: 'Manter o do Finora' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Editar e tentar de novo' })).not.toBeInTheDocument()
  })
})

describe('what the discard dialog says depends on the entry', () => {
  const queued = (overrides: Partial<OutboxEntry>) =>
    conflictEntry({ status: 'PENDING', conflict: null, attemptCount: 0, ...overrides })
  const asked = 'Descartar "Mercado"? '

  it.each([
    [
      'never sent',
      queued({ notOnServer: true }),
      `${asked}Esta alteração ainda não chegou ao Finora e será perdida definitivamente.`,
      'Descartar definitivamente',
      [['m-1']],
    ],
    [
      'a creation that may be saved',
      queued({ operation: 'CREATE' }),
      `${asked}Esta alteração já foi enviada e pode estar salva no Finora. Ela continua nesta `
        + 'lista até o Finora responder, e depois o registro é excluído.',
      'Excluir o registro',
      [['m-1']],
    ],
    [
      'an edit that may be saved',
      queued({ status: 'FAILED_RETRYABLE', attemptCount: 7 }),
      'Esta alteração de "Mercado" já foi enviada e pode estar salva no Finora, por isso não '
        + 'dá para descartá-la agora. Ela continua nesta lista até o Finora responder.',
      'Entendi',
      [],
    ],
    [
      'one whose retries ran out',
      queued({ status: 'FAILED_RETRYABLE', attemptCount: 8 }),
      `${asked}O Finora não respondeu depois de várias tentativas, e esta alteração pode já `
        + 'estar salva nele. Ela sai deste computador, junto com o que está esperando por ela. '
        + 'Depois de sincronizar, confira a lista.',
      'Remover deste computador',
      [['m-1', { removeUnconfirmed: true }]],
    ],
  ])('%s', async (_name, entry, text, confirm, calls) => {
    vault.entries = [entry]
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Descartar: Mercado' }))

    // A sent edit or deletion cannot be discarded: its dialog only informs.
    const informs = confirm === 'Entendi'
    const dialog = screen.getByRole('dialog', {
      name: informs ? 'Alteração já enviada' : 'Descartar alteração offline',
    })
    expect(within(dialog).getByText(text)).toBeVisible()
    expect(within(dialog).queryByRole('button', { name: 'Cancelar' }) === null).toBe(informs)
    await user.click(within(dialog).getByRole('button', { name: confirm }))

    expect(vault.discard.mock.calls).toEqual(calls)
  })

  it('only informs about a deletion that was sent', async () => {
    vault.entries = [queued({ operation: 'DELETE', payload: {} })]
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Descartar: Mercado' }))

    const dialog = screen.getByRole('dialog', { name: 'Alteração já enviada' })
    expect(within(dialog).queryByRole('button', { name: 'Cancelar' })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Entendi' })).toBeVisible()
  })

  it.each(['CONFLICT', 'FAILED_PERMANENT'] as const)(
    'keeps a sent edit answered with %s while its dialog is open',
    async (status) => {
      vault.entries = [queued({ status: 'FAILED_RETRYABLE', attemptCount: 7 })]
      const user = userEvent.setup()
      const view = renderPage()
      await user.click(screen.getByRole('button', { name: 'Descartar: Mercado' }))

      vault.entries = [queued({ status })]
      view.rerender(<OfflineSyncPage />)
      await user.click(screen.getByRole('button', { name: 'Entendi' }))

      expect(vault.discard).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByText('Mercado', { selector: '.sync-entry-title' })).toBeVisible()
    },
  )
})

describe('action failures are shown, not swallowed', () => {
  it('shows an alert when discarding fails and keeps the entry listed', async () => {
    vault.discard.mockRejectedValue(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Descartar: Mercado' }))
    await user.click(screen.getByRole('button', { name: 'Descartar definitivamente' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível descartar "Mercado". Tente novamente.',
    )
    expect(screen.getByText('Mercado', { selector: '.sync-entry-title' })).toBeVisible()
  })

  it('shows an alert when keeping the server version fails', async () => {
    vault.resolve.mockRejectedValue(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Manter o do Finora' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível resolver o conflito de "Mercado". Tente novamente.',
    )
  })

  it('shows an alert when discarding the local change of a conflict fails', async () => {
    vault.resolve.mockRejectedValue(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Descartar minha alteração' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível resolver o conflito de "Mercado". Tente novamente.',
    )
  })

  it('shows an alert when applying the local change fails', async () => {
    vault.entries = [
      conflictEntry({
        conflict: {
          conflictType: 'VERSION_MISMATCH',
          localBaseVersion: 1,
          serverVersion: 2,
          serverSnapshot: { amount: 80 },
          resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL'],
          detail: 'O servidor tem uma versão mais recente.',
        },
      }),
    ]
    vault.resolve.mockRejectedValue(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Aplicar minha alteração' }))
    const confirm = screen.getByRole('dialog', { name: 'Aplicar sua alteração' })
    await user.click(within(confirm).getByRole('button', { name: 'Aplicar minha alteração' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível aplicar sua alteração em "Mercado". Tente novamente.',
    )
  })

  it('shows an alert when a retry fails', async () => {
    vault.entries = [conflictEntry({ status: 'FAILED_RETRYABLE', conflict: null })]
    vault.retry.mockRejectedValue(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Tentar novamente: Mercado' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível tentar de novo "Mercado". Tente novamente.',
    )
  })

  it('clears the alert once a later action succeeds', async () => {
    vault.entries = [conflictEntry({ status: 'FAILED_RETRYABLE', conflict: null })]
    vault.retry.mockRejectedValueOnce(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    const retry = screen.getByRole('button', { name: 'Tentar novamente: Mercado' })
    await user.click(retry)
    await screen.findByRole('alert')
    await user.click(retry)

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})

describe('one action at a time', () => {
  it('calls resolve once on a double click and disables the row while it runs', async () => {
    let finish!: () => void
    vault.resolve.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    const keep = screen.getByRole('button', { name: 'Manter o do Finora' })
    await user.dblClick(keep)

    expect(vault.resolve).toHaveBeenCalledTimes(1)
    expect(keep).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar minha alteração' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar: Mercado' })).toBeDisabled()

    await act(async () => finish())
  })

  it('calls retry once on a double click', async () => {
    vault.entries = [conflictEntry({ status: 'FAILED_RETRYABLE', conflict: null })]
    let finish!: () => void
    vault.retry.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const user = userEvent.setup()
    renderPage()
    const retry = screen.getByRole('button', { name: 'Tentar novamente: Mercado' })
    await user.dblClick(retry)

    expect(vault.retry).toHaveBeenCalledTimes(1)
    expect(retry).toBeDisabled()
    await act(async () => finish())
    await waitFor(() => expect(retry).toBeEnabled())
  })

  it('enables the row again after a failure so it can be tried again', async () => {
    vault.resolve.mockRejectedValueOnce(new Error('storage'))
    const user = userEvent.setup()
    renderPage()
    await openConflict(user)
    const keep = screen.getByRole('button', { name: 'Manter o do Finora' })
    await user.click(keep)
    await screen.findByRole('alert')

    expect(keep).toBeEnabled()
    await user.click(keep)
    expect(vault.resolve).toHaveBeenCalledTimes(2)
  })
})

describe('the page-level error does not outlive the next attempt', () => {
  async function failDiscard(user: ReturnType<typeof userEvent.setup>) {
    vault.discard.mockRejectedValueOnce(new Error('storage'))
    await user.click(screen.getByRole('button', { name: 'Descartar: Mercado' }))
    await user.click(screen.getByRole('button', { name: 'Descartar definitivamente' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível descartar')
  }

  it('clears when a later row action succeeds', async () => {
    vault.entries = [conflictEntry({ status: 'BLOCKED', conflict: null })]
    const user = userEvent.setup()
    renderPage()
    await failDiscard(user)

    await user.click(screen.getByRole('button', { name: 'Tentar novamente: Mercado' }))

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('clears as soon as a new attempt starts, before it settles', async () => {
    vault.entries = [conflictEntry({ status: 'BLOCKED', conflict: null })]
    vault.retry.mockReturnValue(new Promise<void>(() => {}))
    const user = userEvent.setup()
    renderPage()
    await failDiscard(user)

    await user.click(screen.getByRole('button', { name: 'Tentar novamente: Mercado' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('clears when the edit dialog is opened for another attempt', async () => {
    const user = userEvent.setup()
    renderPage()
    await failDiscard(user)

    await openConflict(user)
    await user.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    expect(within(screen.getByRole('dialog')).queryByText(/Não foi possível descartar/)).toBeNull()
    expect(screen.queryByText(/Não foi possível descartar/)).not.toBeInTheDocument()
  })
})

describe('queue row', () => {
  it('offers one discard action whose accessible name carries the item', () => {
    vault.entries = [conflictEntry({ status: 'FAILED_RETRYABLE', conflict: null })]
    renderPage()

    const discard = screen.getAllByRole('button', { name: /^Descartar/ })
    expect(discard).toHaveLength(1)
    expect(discard[0]).toHaveAccessibleName('Descartar: Mercado')
    expect(discard[0]).toHaveTextContent(/^Descartar$/)
  })

  it('shows attempts in the meta line only above zero', () => {
    vault.entries = [conflictEntry({ attemptCount: 0 })]
    const { unmount } = renderPage()
    expect(screen.queryByText('Tentativas')).not.toBeInTheDocument()
    expect(document.querySelector('.sync-entry-meta')?.textContent).not.toMatch(/tentativa/)
    unmount()

    vault.entries = [conflictEntry({ attemptCount: 3 })]
    renderPage()
    expect(document.querySelector('.sync-entry-meta')?.textContent).toMatch(/· 3 tentativas$/)
    expect(screen.queryByText('Tentativas')).not.toBeInTheDocument()
  })

  it('mutes zero counts and tones the non-zero ones', () => {
    vault.counts = { ...vault.counts, pending: 0, conflicts: 2, permanent: 1, retryable: 0 }
    renderPage()

    const figure = (label: string) =>
      screen.getByText(label, { selector: 'dt' }).closest('.sync-figure') as HTMLElement
    expect(figure('Pendentes')).toHaveAttribute('data-zero', 'true')
    expect(figure('Conflitos')).toHaveAttribute('data-tone', 'warning')
    expect(figure('Conflitos')).not.toHaveAttribute('data-zero')
    expect(figure('Falhas')).toHaveAttribute('data-tone', 'negative')
  })

  it('keeps connection, copy, last run and messages in one status strip', () => {
    renderPage()
    expect(document.querySelectorAll('.sync-status')).toHaveLength(1)
    const strip = document.querySelector('.sync-status') as HTMLElement
    expect(within(strip).getByText('Finora')).toBeVisible()
    expect(within(strip).getByText('Cópia offline')).toBeVisible()
    expect(within(strip).getByRole('status')).toBeInTheDocument()
  })
})

describe('connection wording', () => {
  it('says Respondendo while online and Sem resposta while offline', async () => {
    renderPage()
    const row = screen.getByText('Finora', { selector: 'dt' }).closest('div') as HTMLElement
    expect(within(row).getByText('Respondendo')).toBeVisible()

    // The browser's event alone decides nothing: the API has to be unreachable.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    await waitFor(() => expect(within(row).getByText('Sem resposta')).toBeVisible())
    expect(screen.queryByText('Online')).not.toBeInTheDocument()
    expect(screen.queryByText('Offline')).not.toBeInTheDocument()
  })
})
