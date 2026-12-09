import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'

const reviseAndRetry = vi.hoisted(() => vi.fn())

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({ reviseAndRetry }),
}))

const { default: EditAndRetryDialog } = await import('./EditAndRetryDialog')
const { canEditAndRetry } = await import('./editableFields')

function entryOf(
  resourceType: SyncResourceType,
  payload: Record<string, unknown>,
  overrides: Partial<OutboxEntry> = {},
): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType,
    operation: 'UPDATE',
    target: { serverId: 1 },
    clientResourceId: 'c-1',
    baseVersion: 1,
    payload,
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
      serverSnapshot: null,
      resolutionOptions: ['KEEP_SERVER', 'EDIT_AND_RETRY'],
      detail: 'O servidor tem uma versão mais recente.',
    },
    label: 'Mercado',
    ...overrides,
  }
}

function renderDialog(entry: OutboxEntry | null, onClose = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <EditAndRetryDialog entry={entry} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { onClose }
}

beforeEach(() => {
  reviseAndRetry.mockReset()
  reviseAndRetry.mockResolvedValue(undefined)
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

describe('EditAndRetryDialog', () => {
  it('renders nothing while no entry is being edited', () => {
    renderDialog(null)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('is a labelled dialog prefilled with the queued values', () => {
    renderDialog(
      entryOf('TRANSACTION', {
        type: 'EXPENSE',
        amount: 25.5,
        description: 'Mercado',
        date: '2026-07-01',
        categoryId: 3,
        notes: 'Semana',
      }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Editar e tentar de novo' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByLabelText(/^Valor/)).toHaveValue('25,50')
    expect(screen.getByLabelText('Descrição')).toHaveValue('Mercado')
    expect(screen.getByLabelText('Data')).toHaveValue('2026-07-01')
    expect(screen.getByLabelText('Observações')).toHaveValue('Semana')
  })

  it('only offers fields the queued payload carries', () => {
    renderDialog(
      entryOf('TRANSACTION', { amount: 10, description: 'Café', date: '2026-07-01' }),
    )
    expect(screen.queryByLabelText('Observações')).not.toBeInTheDocument()
  })

  it('shows a yen amount whole, with no centavos', () => {
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }))
    const field = screen.getByLabelText(/^Valor alvo/)
    expect(field).toHaveValue('150000')
    expect(screen.getByText('Valor alvo (JPY)')).toBeInTheDocument()
  })

  it('refuses a fractional yen amount and does not save', async () => {
    const user = userEvent.setup()
    renderDialog(entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }))
    const field = screen.getByLabelText(/^Valor alvo/)
    await user.clear(field)
    await user.type(field, '100,50')
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('JPY não tem centavos: informe um valor inteiro.')).toBeVisible()
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('accepts a yen amount typed with a thousands dot', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('GOAL', { name: 'Viagem', targetAmount: 150000, currency: 'JPY' }),
    )
    const field = screen.getByLabelText(/^Valor alvo/)
    await user.clear(field)
    await user.type(field, '200.000')
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      expect.objectContaining({ targetAmount: 200000 }),
    )
  })

  it('saves the edited payload through reviseAndRetry and keeps unknown fields', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', {
        type: 'EXPENSE',
        amount: 25,
        description: 'Mercado',
        date: '2026-07-01',
        categoryId: 3,
        currency: 'USD',
        futureField: { keep: true },
      }),
    )
    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, '31,75')
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(reviseAndRetry).toHaveBeenCalledTimes(1)
    expect(reviseAndRetry).toHaveBeenCalledWith('m-1', {
      type: 'EXPENSE',
      amount: 31.75,
      description: 'Mercado',
      date: '2026-07-01',
      categoryId: 3,
      currency: 'USD',
      futureField: { keep: true },
    })
  })

  it('drops an optional field the user cleared instead of sending an empty one', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', {
        amount: 25,
        description: 'Mercado',
        date: '2026-07-01',
        notes: 'Semana',
      }),
    )
    await user.clear(screen.getByLabelText('Observações'))
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][1]).not.toHaveProperty('notes')
  })

  it('explains an invalid amount in Portuguese and does not save', async () => {
    const user = userEvent.setup()
    renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    const amount = screen.getByLabelText(/^Valor/)
    await user.clear(amount)
    await user.type(amount, 'abc')
    await user.clear(screen.getByLabelText('Descrição'))
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByText('Informe um valor numérico válido.')).toBeVisible()
    expect(screen.getByText('Preencha o campo "Descrição".')).toBeVisible()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('cancel closes without touching the entry', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.type(screen.getByLabelText('Descrição'), ' editado')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(reviseAndRetry).not.toHaveBeenCalled()
  })

  it('keeps the dialog open and shows an alert when saving fails', async () => {
    reviseAndRetry.mockRejectedValue(new Error('disk full'))
    const user = userEvent.setup()
    const { onClose } = renderDialog(
      entryOf('TRANSACTION', { amount: 25, description: 'Mercado', date: '2026-07-01' }),
    )
    await user.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível salvar a alteração. Tente novamente.',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('canEditAndRetry', () => {
  it('is false for a delete, which has nothing to edit', () => {
    expect(canEditAndRetry(entryOf('TRANSACTION', {}, { operation: 'DELETE' }))).toBe(false)
  })

  it('is false when the payload holds no editable field', () => {
    expect(canEditAndRetry(entryOf('TRANSACTION', { categoryId: 3 }))).toBe(false)
  })

  it('is true for an update that carries editable fields', () => {
    expect(canEditAndRetry(entryOf('BUDGET', { month: '2026-07', limitAmount: 400 }))).toBe(true)
  })
})
