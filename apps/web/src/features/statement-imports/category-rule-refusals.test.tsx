import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import ImportPreview from './ImportPreview'
import type { BatchDetail, CategoryRule } from './types'

/* ---------- fixtures ---------- */

const BATCH: BatchDetail = {
  id: 1,
  createdAt: '2026-07-19T10:00:00Z',
  accountId: 3,
  accountName: 'Conta Corrente',
  currency: {
    accountCurrency: 'BRL',
    currencySource: 'FILE',
    declaredCurrency: 'BRL',
    effectiveCurrency: 'BRL',
    valuesAreConverted: false,
    currencyAcknowledgementRequired: false,
  },
  originalFilename: 'extrato.ofx',
  format: 'OFX',
  status: 'PREVIEW_READY',
  fileSha256: 'abc123',
  fileSizeBytes: 2048,
  sourceAccountHint: null,
  fileAlreadyImported: false,
  csvMapping: null,
  csvMappingSuggestion: null,
  csvRawPreview: null,
  confirmedAt: null,
  undoneAt: null,
  totals: {
    currency: 'BRL',
    totalRows: 0,
    readyCount: 0,
    invalidCount: 0,
    importedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    undoneCount: 0,
    excludedCount: 0,
    includedPendingCount: 0,
    exactDuplicateCount: 0,
    possibleDuplicateCount: 0,
    withinFileDuplicateCount: 0,
    unmappedCategoryCount: 0,
    pendingIncomeTotal: 0,
    pendingExpenseTotal: 0,
    pendingNetEffect: 0,
  },
  items: [],
}

function rule(id: number, pattern: string): CategoryRule {
  return {
    id,
    active: true,
    transactionType: 'EXPENSE',
    accountId: null,
    accountName: null,
    matchField: 'DESCRIPTION',
    operation: 'CONTAINS',
    pattern,
    categoryId: 1,
    categoryName: 'Alimentação',
    priority: 100,
    matchCount: 0,
    lastUsedAt: null,
  }
}

const RULES = [rule(5, 'padaria'), rule(6, 'mercado')]

/* ---------- harness: every rule write is held until the test answers it ---------- */

interface Write {
  method: string
  url: string
  refuse: (detail: string) => Promise<void>
  accept: () => Promise<void>
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setup() {
  const writes: Write[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method !== 'GET' && url.includes('/category-mapping-rules')) {
        return new Promise<Response>((resolve) => {
          const answer = async (response: Response) => {
            await act(async () => {
              resolve(response)
              await new Promise((done) => setTimeout(done, 0))
            })
          }
          writes.push({
            method,
            url,
            refuse: (detail) => answer(json({ detail }, 409)),
            accept: () =>
              answer(
                method === 'DELETE' ? new Response(null, { status: 204 }) : json(RULES[0]),
              ),
          })
        })
      }
      if (url.includes('/category-mapping-rules')) return json(RULES)
      if (url.includes('/categories')) {
        return json([
          { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: true },
        ])
      }
      return json([])
    }),
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ImportPreview batch={BATCH} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  async function sent(count: number): Promise<Write> {
    await waitFor(() => expect(writes).toHaveLength(count))
    return writes[count - 1]
  }
  return { writes, sent }
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))

async function openRules() {
  await click('Regras de categoria')
  await screen.findByRole('checkbox', { name: 'Regra “padaria” ativa' })
}

const editRule = (index: number) =>
  userEvent.click(screen.getAllByRole('button', { name: 'Editar' })[index])
const toggle = (pattern: string) =>
  userEvent.click(screen.getByRole('checkbox', { name: `Regra “${pattern}” ativa` }))
const remove = (pattern: string) => click(`Excluir regra “${pattern}”`)

async function newRule(pattern: string) {
  await click('Nova regra')
  await userEvent.type(screen.getByLabelText('Texto da regra'), pattern)
  const category = screen.getByLabelText('Categoria')
  await within(category).findByRole('option', { name: 'Alimentação' })
  await userEvent.selectOptions(category, '1')
  await click('Criar regra')
}

async function closeWithEscape() {
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
}

/** The X of the dialog header: the first "Fechar" in both views. */
async function closeDialog() {
  await userEvent.click(
    within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Fechar' })[0],
  )
}

const alertTexts = () => screen.queryAllByRole('alert').map((node) => node.textContent)

/** The request is only over for the screen once its control is enabled again. */
const enabled = (name: string) =>
  waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled())

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ---------- A: refused after the dialog was closed ---------- */

const ACTIONS = [
  {
    action: 'save',
    send: async () => {
      await editRule(0)
      await click('Salvar regra')
    },
    text: 'Regra “padaria” não foi salva: Recusado.',
  },
  {
    action: 'switch',
    send: () => toggle('padaria'),
    text: 'Regra “padaria” não foi desativada: Recusado.',
  },
  {
    action: 'delete',
    send: () => remove('padaria'),
    text: 'Regra “padaria” não foi excluída: Recusado.',
  },
  {
    action: 'create',
    send: () => newRule('feira'),
    text: 'Regra “feira” não foi criada: Recusado.',
  },
]

describe.each([
  { way: 'X', close: closeDialog },
  { way: 'Escape', close: closeWithEscape },
])('a rule refusal that arrives after closing with $way', ({ close }) => {
  it.each(ACTIONS)('$action: stays on the preview screen', async ({ send, text }) => {
    const { sent } = setup()
    await openRules()
    await send()
    const write = await sent(1)
    await close()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await write.refuse('Recusado.')

    await waitFor(() => expect(alertTexts()).toEqual([text]))
  })
})

describe('after the dialog is closed', () => {
  it('shows nothing when the save succeeds, and reopens on the list', async () => {
    const { sent } = setup()
    await openRules()
    await editRule(0)
    await click('Salvar regra')
    const write = await sent(1)
    await closeDialog()

    await write.accept()

    expect(alertTexts()).toEqual([])
    await openRules()
    expect(screen.queryByLabelText('Texto da regra')).not.toBeInTheDocument()
  })

  it('keeps the refusal in the reopened dialog, exactly once', async () => {
    const { sent } = setup()
    await openRules()
    await remove('padaria')
    const write = await sent(1)
    await closeDialog()
    await write.refuse('Recusado.')

    await openRules()

    expect(alertTexts()).toEqual(['Regra “padaria” não foi excluída: Recusado.'])
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeInTheDocument()
  })
})

/* ---------- B: a refusal belongs to its own rule ---------- */

describe('a rule refusal and the other rules', () => {
  it('forgets a refused edit that was cancelled', async () => {
    const { sent } = setup()
    await openRules()
    await editRule(0)
    await click('Salvar regra')
    await (await sent(1)).refuse('Recusado.')
    await screen.findByRole('alert')
    await enabled('Cancelar')

    await click('Cancelar')

    expect(alertTexts()).toEqual([])
    await editRule(1)
    expect(alertTexts()).toEqual([])
  })

  it('forgets a refused creation that was cancelled', async () => {
    const { sent } = setup()
    await openRules()
    await newRule('feira')
    await (await sent(1)).refuse('Recusado.')
    await screen.findByRole('alert')
    await enabled('Cancelar')

    await click('Cancelar')
    await click('Nova regra')

    expect(alertTexts()).toEqual([])
  })

  it('forgets the refusal of a form that is closed with the dialog', async () => {
    const { sent } = setup()
    await openRules()
    await editRule(0)
    await click('Salvar regra')
    await (await sent(1)).refuse('Recusado.')
    await screen.findByRole('alert')

    await closeDialog()

    expect(alertTexts()).toEqual([])
  })

  it('does not let an old refused edit hide a later refused delete', async () => {
    const { sent } = setup()
    await openRules()
    await toggle('padaria')
    await (await sent(1)).refuse('Primeira.')
    await remove('mercado')
    await (await sent(2)).refuse('Segunda.')

    await waitFor(() =>
      expect(alertTexts()).toEqual([
        'Regra “padaria” não foi desativada: Primeira.',
        'Regra “mercado” não foi excluída: Segunda.',
      ]),
    )
  })

  it.each([
    { action: 'edit', act: () => editRule(0) },
    { action: 'switch', act: () => toggle('padaria') },
    { action: 'delete', act: () => remove('padaria') },
  ])('forgets the refusal when the person acts on that rule again: $action', async ({ act }) => {
    const { sent } = setup()
    await openRules()
    await remove('padaria')
    await (await sent(1)).refuse('Recusado.')
    await screen.findByRole('alert')
    await enabled('Excluir regra “padaria”')

    await act()

    expect(alertTexts()).toEqual([])
  })

  it('shows the refusal of rule 1 in the open form of rule 2, named', async () => {
    const { sent } = setup()
    await openRules()
    await remove('padaria')
    const first = await sent(1)
    await editRule(1)

    await first.refuse('Recusado.')

    await waitFor(() =>
      expect(alertTexts()).toEqual(['Regra “padaria” não foi excluída: Recusado.']),
    )
    expect(screen.getByLabelText('Texto da regra')).toHaveValue('mercado')
  })

  it('does not close or relabel the form of rule 2 when the save of rule 1 succeeds', async () => {
    const { sent } = setup()
    await openRules()
    await editRule(0)
    await click('Salvar regra')
    const first = await sent(1)
    await closeDialog()
    await openRules()
    await editRule(1)

    // Another rule's pending save is not this form's "Salvando…".
    expect(screen.queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar regra' })).toBeInTheDocument()

    await first.accept()
    await enabled('Salvar regra')

    expect(screen.getByLabelText('Texto da regra')).toHaveValue('mercado')
  })

  it('does not close a new form when an earlier creation succeeds', async () => {
    const { sent } = setup()
    await openRules()
    await newRule('feira')
    const first = await sent(1)
    await closeDialog()
    await openRules()
    await click('Nova regra')
    await userEvent.type(screen.getByLabelText('Texto da regra'), 'posto')

    expect(screen.queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()

    await first.accept()
    await enabled('Criar regra')

    expect(screen.getByLabelText('Texto da regra')).toHaveValue('posto')
  })

  it('does not say "Salvando…" in a form while a switch of another rule is pending', async () => {
    const { sent } = setup()
    await openRules()
    await toggle('padaria')
    await sent(1)

    await editRule(1)

    expect(screen.queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
  })

  it('keeps both of two refusals that are on their way at once', async () => {
    const { sent } = setup()
    await openRules()
    await remove('padaria')
    const first = await sent(1)
    await toggle('mercado')
    const second = await sent(2)
    await closeDialog()

    await second.refuse('Segunda.')
    await first.refuse('Primeira.')

    await waitFor(() =>
      expect([...alertTexts()].sort()).toEqual([
        'Regra “mercado” não foi desativada: Segunda.',
        'Regra “padaria” não foi excluída: Primeira.',
      ]),
    )
  })
})
