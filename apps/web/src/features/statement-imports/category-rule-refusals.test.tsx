import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { ConnectionProvider, reportApiReachability } from '../../offline/connection'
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

function setup(rules: CategoryRule[] = RULES) {
  const writes: Write[] = []
  /** What the next read of the list answers. */
  const server = { rules, failing: false }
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
      if (url.includes('/category-mapping-rules')) {
        return server.failing ? json({ detail: 'Falha na lista.' }, 500) : json(server.rules)
      }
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
      <ConnectionProvider>
        <MemoryRouter>
          <ImportPreview batch={BATCH} />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )

  async function sent(count: number): Promise<Write> {
    await waitFor(() => expect(writes).toHaveLength(count))
    return writes[count - 1]
  }
  return { writes, sent, server }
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
const remove = async (pattern: string) => {
  await click(`Excluir regra “${pattern}”`)
  await userEvent.click(
    within(screen.getByRole('dialog', { name: 'Excluir regra' })).getByRole('button', {
      name: 'Excluir',
    }),
  )
}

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

/**
 * Closing over a save that is still out: only possible once Finora stops
 * answering. It answers again right after, with that request still unanswered.
 */
async function leaveUnanswered(close: () => Promise<void> = closeDialog) {
  act(() => reportApiReachability(false))
  await close()
  act(() => reportApiReachability(true))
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
    holds: true,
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
    holds: true,
    // Typed here, so leaving the refused form asks first.
    typed: true,
    send: () => newRule('feira'),
    text: 'Regra “feira” não foi criada: Recusado.',
  },
]

describe.each([
  { way: 'X', close: closeDialog },
  { way: 'Escape', close: closeWithEscape },
])('a rule refusal that arrives after closing with $way', ({ close }) => {
  it.each(ACTIONS)('$action: stays on the preview screen', async ({ send, text, holds }) => {
    const { sent } = setup()
    await openRules()
    await send()
    const write = await sent(1)
    await (holds ? leaveUnanswered(close) : close())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await write.refuse('Recusado.')

    await waitFor(() => expect(alertTexts()).toEqual([text]))
  })
})

describe('a rule save that is still unanswered', () => {
  it.each(ACTIONS.filter((action) => action.holds))(
    '$action: keeps the dialog through X and Escape, and shows the refusal in the form',
    async ({ send, text, typed }) => {
      const { sent, writes } = setup()
      await openRules()
      await send()
      const write = await sent(1)

      await closeDialog()
      await closeWithEscape()

      expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
      expect(writes).toHaveLength(1)
      await write.refuse('Recusado.')
      await waitFor(() => expect(alertTexts()).toEqual([text]))
      expect(screen.getByRole('alert').closest('form')).not.toBeNull()
      await closeDialog()
      if (typed) await click('Descartar')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    },
  )
})

describe('after the dialog is closed', () => {
  it('shows nothing when the save succeeds, and reopens on the list', async () => {
    const { sent } = setup()
    await openRules()
    await editRule(0)
    await click('Salvar regra')
    const write = await sent(1)
    await leaveUnanswered()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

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
    await click('Descartar')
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
    await leaveUnanswered()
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
    await leaveUnanswered()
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

/* ---------- where the list shows a refusal ---------- */

const SEVERAL = [...RULES, rule(7, 'posto'), rule(8, 'feira')]

const ruleRow = (pattern: string) =>
  screen.getByRole('checkbox', { name: `Regra “${pattern}” ativa` }).closest('tr')!

/** Exactly one alert with this text on screen, and it is inside the rule's row. */
function expectInRow(pattern: string, text: string) {
  expect(within(ruleRow(pattern)).getByRole('alert')).toHaveTextContent(text)
  expect(screen.getAllByText(text)).toHaveLength(1)
}

/** Exactly one alert on screen, and no table holds it. */
function expectOutsideTable(text: string) {
  expect(alertTexts()).toEqual([text])
  expect(screen.getByRole('alert').closest('table')).toBeNull()
}

describe('a rule refusal in the list', () => {
  it.each([
    {
      action: 'switch',
      send: () => toggle('posto'),
      text: 'Regra “posto” não foi desativada: Recusado.',
    },
    {
      action: 'delete',
      send: () => remove('posto'),
      text: 'Regra “posto” não foi excluída: Recusado.',
    },
  ])('$action: sits in the row of its rule', async ({ send, text }) => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await send()

    await (await sent(1)).refuse('Recusado.')

    await screen.findByRole('alert')
    expectInRow('posto', text)
    expect(alertTexts()).toHaveLength(1)
  })

  const SAVE_REFUSED = 'Regra “posto” não foi salva: Recusado.'

  async function savePosto() {
    await editRule(2)
    await click('Salvar regra')
  }

  it('save with the form left open: shows once, in the form', async () => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await savePosto()

    await (await sent(1)).refuse('Recusado.')

    await screen.findByRole('alert')
    expectOutsideTable(SAVE_REFUSED)
    expect(screen.getByRole('alert').closest('form')).not.toBeNull()
  })

  it('save with the form closed, list reopened before the answer: sits in its row', async () => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await savePosto()
    const write = await sent(1)
    await leaveUnanswered()
    await openRules()

    await write.refuse('Recusado.')

    await screen.findByRole('alert')
    expectInRow('posto', SAVE_REFUSED)
    expect(alertTexts()).toHaveLength(1)
  })

  it.each([
    { action: 'save', send: savePosto, text: SAVE_REFUSED, holds: true },
    {
      action: 'delete',
      send: () => remove('posto'),
      text: 'Regra “posto” não foi excluída: Recusado.',
    },
  ])('$action refused after close: sits in its row on reopening', async ({ send, text, holds }) => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await send()
    const write = await sent(1)
    await (holds ? leaveUnanswered() : closeDialog())
    await write.refuse('Recusado.')

    await openRules()

    expectInRow('posto', text)
    expect(alertTexts()).toHaveLength(1)
  })

  it('brings a refusal that lands in a row into view, moving only if needed', async () => {
    const shown: Array<[string | null, unknown]> = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      shown.push([this.textContent, options])
    }
    try {
      const { sent } = setup(SEVERAL)
      await openRules()
      await remove('posto')

      await (await sent(1)).refuse('Recusado.')

      await screen.findByRole('alert')
      expect(shown).toEqual([['Regra “posto” não foi excluída: Recusado.', { block: 'nearest' }]])
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('puts two refusals of different rules each in its own row', async () => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await toggle('padaria')
    const first = await sent(1)
    await remove('posto')
    const second = await sent(2)

    await second.refuse('Segunda.')
    await first.refuse('Primeira.')

    await waitFor(() => expect(alertTexts()).toHaveLength(2))
    expectInRow('padaria', 'Regra “padaria” não foi desativada: Primeira.')
    expectInRow('posto', 'Regra “posto” não foi excluída: Segunda.')
  })

  it('shows a refused creation once, outside the table', async () => {
    const { sent } = setup(SEVERAL)
    await openRules()
    await newRule('banca')
    const write = await sent(1)
    await leaveUnanswered()
    await openRules()

    await write.refuse('Recusado.')

    await screen.findByRole('alert')
    expectOutsideTable('Regra “banca” não foi criada: Recusado.')
  })

  it.each([
    {
      state: 'no longer listed',
      next: { rules: SEVERAL.slice(1), failing: false },
      gone: () =>
        expect(
          screen.queryByRole('checkbox', { name: 'Regra “padaria” ativa' }),
        ).not.toBeInTheDocument(),
    },
    {
      state: 'gone with the whole list',
      next: { rules: [], failing: false },
      gone: () => expect(screen.getByText('Nenhuma regra ainda')).toBeInTheDocument(),
    },
    {
      state: 'behind a list in error',
      next: { rules: SEVERAL, failing: true },
      gone: () => expect(screen.getByText('Falha na lista.')).toBeInTheDocument(),
    },
  ])('shows the refusal of a rule $state once, outside the table', async ({ next, gone }) => {
    const { sent, server } = setup(SEVERAL)
    await openRules()
    await remove('padaria')
    const first = await sent(1)
    // Another rule's success reads the list again, and it has changed meanwhile.
    await toggle('mercado')
    Object.assign(server, next)
    await (await sent(2)).accept()
    await waitFor(gone)

    await first.refuse('Recusado.')

    await waitFor(() =>
      expect(alertTexts()).toContain('Regra “padaria” não foi excluída: Recusado.'),
    )
    const alert = screen.getByText('Regra “padaria” não foi excluída: Recusado.')
    expect(alert.closest('table')).toBeNull()
  })
})
