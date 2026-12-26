import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { screen, within } from '../../test/screen'
import LegacyConversionsPage from './LegacyConversionsPage'
import type { ConversionInventoryItem, ConvertRequest, PreviewRequest } from './types'

/*
 * The conversion saves the date the screen sends with the amount the database
 * holds, so the screen is where a change of the record has to show.
 */

const ITEM: ConversionInventoryItem = {
  transactionId: 101,
  description: 'Compra antiga',
  amount: 100,
  currency: 'BRL',
  date: '2025-11-05',
  category: { id: 1, name: 'Compras' },
  accountName: null,
  state: 'ELIGIBLE',
  stateReasonCode: null,
  stateMessage: null,
  conversionId: null,
  generatedCardPurchaseId: null,
  cardId: null,
}

const SECOND: ConversionInventoryItem = {
  ...ITEM,
  transactionId: 102,
  description: 'Geladeira antiga',
  amount: 900,
}

const CHANGED = { amount: 500, date: '2025-11-20' }

const CHANGED_SENTENCE = /A transação mudou/
const RECALCULATE_SENTENCE = /mudaram durante o cálculo/

function card(id: number, name: string) {
  return {
    id,
    name,
    archived: false,
    currency: 'BRL',
    limit: { currency: 'BRL', creditLimit: 10000, usedLimit: 0, availableLimit: 10000, utilizationPercent: 0 },
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The card closes on the 10th: a later day falls on the next month's invoice. */
function invoiceMonth(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1 + (day > 10 ? 1 : 0), 1))
  return shifted.toISOString().slice(0, 7)
}

/**
 * A server whose records can change under the screen, and whose previews can be
 * held. A preview answers with the record as it was when the request arrived.
 */
function server(...initial: ConversionInventoryItem[]) {
  const records = new Map(initial.map((item) => [item.transactionId, { ...item }]))
  const previews: PreviewRequest[] = []
  const batches: ConvertRequest[][] = []
  const conversions: ConvertRequest[] = []
  const unlisted = new Set<number>()
  const state = {
    gate: null as Promise<void> | null,
    previewError: null as string | null,
    failBatches: 0,
    /** Set to accept single conversions, answering once it resolves. */
    conversion: null as Promise<void> | null,
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined

      if (method === 'POST' && url.endsWith('/legacy-conversions/preview')) {
        const request = body as PreviewRequest
        previews.push(request)
        const record = { ...records.get(request.transactionId)! }
        const error = state.previewError
        await state.gate
        if (error) return json({ detail: error }, 422)
        const month = invoiceMonth(request.effectivePurchaseDate)
        return json({
          source: { ...record, affectsAccountBalance: false },
          card: { cardId: request.cardId, name: 'Cartão Roxo', currency: 'BRL' },
          currency: 'BRL',
          totalAmount: record.amount,
          installmentCount: request.installmentCount,
          firstInvoiceMonth: month,
          installments: [],
          limit: { creditLimit: 10000, availableBefore: 10000, availableAfter: 9000, sufficient: true, currency: 'BRL' },
          monthlyExpenseShift: [],
          cashFlow: { explanation: 'Caixa.' },
          forecastExplanation: 'Previsão.',
          warnings: [],
          blockers: [],
          convertible: true,
        })
      }
      if (method === 'POST' && url.endsWith('/legacy-conversions/batch')) {
        const items = (body as { items: ConvertRequest[] }).items
        batches.push(items)
        const failed = state.failBatches-- > 0
        return json({
          results: items.map((item) => ({
            transactionId: item.transactionId,
            status: failed ? 'FAILED' : 'SUCCESS',
            message: failed ? 'Falha passageira.' : null,
          })),
        })
      }
      if (method === 'POST' && url.endsWith('/legacy-conversions')) {
        const request = body as ConvertRequest
        conversions.push(request)
        if (!state.conversion) return json({ detail: 'Recusada pelo teste.' }, 422)
        // Committed before the answer travels back, as a real server does.
        Object.assign(records.get(request.transactionId)!, { state: 'CONVERTED' })
        await state.conversion
        return json({ id: 7 }, 201)
      }
      if (url.endsWith('/legacy-conversions/7')) return json({ detail: 'Fora do teste.' }, 404)
      if (url.includes('/legacy-conversions?')) {
        const content = [...records.values()]
          .filter((record) => !unlisted.has(record.transactionId))
          .map((record) => ({ ...record }))
        return json({
          summary: { eligibleCount: content.length, convertedCount: 0, reversedCount: 0, pendingAmount: 0 },
          page: { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 },
        })
      }
      if (url.includes('/credit-cards')) return json([card(20, 'Cartão Roxo'), card(30, 'Cartão Azul')])
      return json([])
    }),
  )

  return {
    state,
    previews,
    batches,
    conversions,
    change(id: number, changes: Partial<ConversionInventoryItem>) {
      Object.assign(records.get(id)!, changes)
    },
    /** The record no longer comes in the list, as when a filter stops matching it. */
    unlist(id: number) {
      unlisted.add(id)
    },
    /** Holds every preview answer until the returned function runs. */
    hold() {
      let open = () => {}
      state.gate = new Promise<void>((resolve) => (open = resolve))
      return async () => {
        state.gate = null
        await act(async () => {
          open()
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    },
  }
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LegacyConversionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const refresh = (client: QueryClient) =>
  act(async () => {
    await client.refetchQueries({ queryKey: ['legacy-conversions'] })
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))

async function tick(...items: ConversionInventoryItem[]) {
  for (const item of items) {
    await userEvent.click(await screen.findByLabelText(`Selecionar ${item.description}`))
  }
}

async function openDialog() {
  await click(/Converter selecionadas/)
  await screen.findAllByRole('option', { name: /Cartão Azul/ })
}

function row(item: ConversionInventoryItem) {
  const dialog = screen.getByRole('dialog')
  return within(dialog).getByText(item.description).closest('li') as HTMLElement
}

const field = (item: ConversionInventoryItem, label: string) =>
  within(row(item)).getByLabelText(label) as HTMLInputElement

async function type(input: HTMLElement, text: string) {
  await userEvent.clear(input)
  await userEvent.type(input, text)
}

const pickCard = (item: ConversionInventoryItem, id = '20') =>
  userEvent.selectOptions(field(item, 'Cartão'), id)

const convertButton = () => screen.getByRole('button', { name: /^Converter \d+ transaç/ })

async function calculate() {
  await click('Calcular faturas')
  await screen.findByRole('button', { name: 'Calcular faturas' })
}

async function convert() {
  await waitFor(() => expect(convertButton()).toBeEnabled())
  await userEvent.click(convertButton())
}

function expectShown(item: ConversionInventoryItem, value: string, date: string) {
  expect(row(item)).toHaveTextContent(new RegExp(`R\\$\\s*${value}`))
  expect(row(item)).toHaveTextContent(date)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('batch conversion of a record that changed', () => {
  it('shows and saves what the record holds when the list refreshed after the tick', async () => {
    const api = server(ITEM)
    const client = mount()
    await tick(ITEM)

    api.change(101, CHANGED)
    await refresh(client)
    await openDialog()
    await pickCard(ITEM)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0]).toEqual([
      { transactionId: 101, cardId: 20, effectivePurchaseDate: '2025-11-20', installmentCount: 1, firstInvoiceMonth: '2025-12' },
    ])
  })

  it('follows the preview when the record changed after the dialog opened', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)

    api.change(101, CHANGED)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    expect(field(ITEM, 'Data efetiva').value).toBe('20/11/2025')
    expect(row(ITEM)).toHaveTextContent(CHANGED_SENTENCE)
    expect(row(ITEM)).toHaveTextContent(/Primeira fatura: dezembro de 2025/i)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })

  it('keeps the date the person typed and calculates the invoice for it', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    await type(field(ITEM, 'Data efetiva'), '08/11/2025')

    api.change(101, CHANGED)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    expect(field(ITEM, 'Data efetiva').value).toBe('08/11/2025')
    expect(row(ITEM)).toHaveTextContent(CHANGED_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject({
      effectivePurchaseDate: '2025-11-08',
      firstInvoiceMonth: '2025-11',
    })
    expect(api.previews).toHaveLength(1)
  })

  it.each([
    { name: 'its date and amount', later: { date: '2025-12-15', amount: 700 } },
    { name: 'its state', later: { state: 'BLOCKED' as const } },
  ])('retries a failed row with the values shown, whatever $name became', async ({ later }) => {
    const api = server(ITEM)
    api.state.failBatches = 1
    const client = mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    api.change(101, CHANGED)
    await calculate()
    await convert()
    const retry = await screen.findByRole('button', { name: 'Tentar novamente 1 falha' })

    api.change(101, later)
    await refresh(client)
    await userEvent.click(retry)

    await waitFor(() => expect(api.batches).toHaveLength(2))
    const shown = { effectivePurchaseDate: '2025-11-20', firstInvoiceMonth: '2025-12' }
    expect(api.batches[0][0]).toMatchObject(shown)
    expect(api.batches[1]).toEqual(api.batches[0])
  })
})

describe('batch conversion while a calculation is running', () => {
  it.each([
    {
      name: 'installments',
      edit: () => type(field(ITEM, 'Parcelas'), '3'),
      label: 'Parcelas',
      typed: '3',
      sent: { installmentCount: 3 },
    },
    {
      name: 'card',
      edit: () => pickCard(ITEM, '30'),
      label: 'Cartão',
      typed: '30',
      sent: { cardId: 30 },
    },
    {
      name: 'date',
      edit: () => type(field(ITEM, 'Data efetiva'), '15/11/2025'),
      label: 'Data efetiva',
      typed: '15/11/2025',
      sent: { effectivePurchaseDate: '2025-11-15', firstInvoiceMonth: '2025-12' },
    },
  ])('keeps the $name changed meanwhile and asks to calculate again', async (change) => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    const answer = api.hold()
    await click('Calcular faturas')

    await change.edit()
    await answer()

    expect(field(ITEM, change.label).value).toBe(change.typed)
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
    expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura/)
    expect(convertButton()).toBeDisabled()

    await calculate()
    expect(row(ITEM)).not.toHaveTextContent(RECALCULATE_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject(change.sent)
  })

  it('keeps the result of the row that did not change', async () => {
    const api = server(ITEM, SECOND)
    mount()
    await tick(ITEM, SECOND)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    const answer = api.hold()
    await click('Calcular faturas')

    await type(field(ITEM, 'Parcelas'), '3')
    await answer()

    expect(field(ITEM, 'Parcelas').value).toBe('3')
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
    expect(row(SECOND)).toHaveTextContent(/Primeira fatura: novembro de 2025/i)
    expect(row(SECOND)).not.toHaveTextContent(RECALCULATE_SENTENCE)

    await calculate()
    expect(api.previews.map((request) => request.transactionId)).toEqual([101, 102, 101])
  })

  it('discards an error that arrives after the row changed', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    api.state.previewError = 'Recusa antiga.'
    const answer = api.hold()
    await click('Calcular faturas')

    await type(field(ITEM, 'Parcelas'), '3')
    await answer()

    expect(row(ITEM)).not.toHaveTextContent('Recusa antiga.')
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
  })
})

describe('a late answer and a list refresh in the batch dialog', () => {
  async function openBoth() {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    return { api, client }
  }

  const refusals = [
    { state: 'BLOCKED', stateMessage: 'Já não é crédito legado.' },
    { state: 'CONVERTED', stateMessage: null },
  ] as const

  it.each(
    refusals.flatMap((refusal) => [
      { ...refusal, name: 'alone', record: {}, error: null },
      { ...refusal, name: 'with a new date and amount', record: CHANGED, error: null },
      { ...refusal, name: 'and then an error', record: {}, error: 'Recusa antiga.' },
    ]),
  )(
    'keeps a row refused during the calculation: $state $name',
    async ({ state, stateMessage, record, error }) => {
      const { api, client } = await openBoth()
      api.state.previewError = error
      const answer = api.hold()
      await click('Calcular faturas')

      api.change(101, { ...record, state, stateMessage })
      await refresh(client)
      api.state.previewError = null
      await answer()

      const reason = stateMessage ?? 'Esta transação não pode mais ser convertida.'
      expect(row(ITEM)).toHaveTextContent(reason)
      expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura|Calcule as faturas|Recusa antiga/)
      if (error) await calculate()
      await convert()
      await waitFor(() => expect(api.batches).toHaveLength(1))
      expect(api.batches[0].map((item) => item.transactionId)).toEqual([102])
    },
  )

  it('asks to calculate again a row that was refused and then released', async () => {
    const { api, client } = await openBoth()
    await calculate()

    api.change(101, { state: 'BLOCKED' })
    await refresh(client)
    api.change(101, { state: 'ELIGIBLE' })
    await refresh(client)

    expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura/)
    expect(convertButton()).toBeDisabled()
    await calculate()
    await convert()
    await waitFor(() => expect(api.batches[0]).toHaveLength(2))
  })

  it('keeps the calculation of a row that was reversed, still convertible', async () => {
    const { api, client } = await openBoth()
    const answer = api.hold()
    await click('Calcular faturas')

    api.change(101, { state: 'REVERSED' })
    await refresh(client)
    await answer()

    expect(row(ITEM)).toHaveTextContent(/Primeira fatura: novembro de 2025/i)
    await convert()
    await waitFor(() => expect(api.batches[0]).toHaveLength(2))
  })

  it.each([
    { name: 'the old date', typed: '05/11/2025', sent: '2025-11-05', month: '2025-11' },
    { name: 'the new date', typed: '20/11/2025', sent: '2025-11-20', month: '2025-12' },
    { name: 'another date', typed: '08/11/2025', sent: '2025-11-08', month: '2025-11' },
  ])(
    'drops the result when the person types $name while the record is followed',
    async ({ typed, sent, month }) => {
      const { api } = await openBoth()
      api.change(101, CHANGED)
      const answer = api.hold()
      await click('Calcular faturas')

      await type(field(ITEM, 'Data efetiva'), typed)
      await answer()

      expect(field(ITEM, 'Data efetiva').value).toBe(typed)
      expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
      expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura/)
      expect(convertButton()).toBeDisabled()

      await calculate()
      await convert()
      await waitFor(() => expect(api.batches).toHaveLength(1))
      expect(api.batches[0][0]).toMatchObject({ effectivePurchaseDate: sent, firstInvoiceMonth: month })
    },
  )

  it('ends on the record when it moves and moves back between two answers', async () => {
    const { api } = await openBoth()
    const answer = api.hold()
    api.change(101, CHANGED)
    await click('Calcular faturas')
    api.change(101, { date: ITEM.date, amount: ITEM.amount })
    await answer()

    expectShown(ITEM, '100,00', '05/11/2025')
    expect(row(ITEM)).toHaveTextContent(/Primeira fatura: novembro de 2025/i)
  })

  it.each([
    { name: 'calculated', hold: false },
    { name: 'being calculated', hold: true },
  ])('voids a row $name that the list no longer brings', async ({ hold }) => {
    const { api, client } = await openBoth()
    const answer = hold ? api.hold() : null
    await (hold ? click('Calcular faturas') : calculate())

    api.change(101, CHANGED)
    api.unlist(101)
    await refresh(client)
    await answer?.()

    expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura/)
    expect(row(ITEM)).toHaveTextContent(/Calcule as faturas de novo/)
    expect(row(SECOND)).toHaveTextContent(/Primeira fatura/)
    expect(convertButton()).toBeDisabled()

    await calculate()
    expectShown(ITEM, '500,00', '20/11/2025')
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })

  it.each([
    { name: 'before any calculation', calculated: false, record: {} },
    { name: 'after the calculation', calculated: true, record: {} },
    { name: 'with a new date and amount', calculated: true, record: CHANGED },
  ])('offers no calculation when every row is refused $name', async ({ calculated, record }) => {
    const { api, client } = await openBoth()
    if (calculated) await calculate()

    api.change(101, { ...record, state: 'BLOCKED' })
    api.change(102, { ...record, state: 'CONVERTED' })
    await refresh(client)

    expect(screen.getByRole('button', { name: 'Calcular faturas' })).toBeDisabled()
    expect(convertButton()).toBeDisabled()
    for (const item of [ITEM, SECOND]) {
      expect(row(item)).toHaveTextContent('Esta transação não pode mais ser convertida.')
      expect(row(item)).not.toHaveTextContent(/Calcule as faturas/)
    }
  })
})

describe('batch conversion of a record that did not change', () => {
  it('sends the same requests as before and says nothing new', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)
    await refresh(client)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    await calculate()

    expect(row(ITEM)).not.toHaveTextContent(CHANGED_SENTENCE)
    expect(row(ITEM)).not.toHaveTextContent(RECALCULATE_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))

    const request = { cardId: 20, effectivePurchaseDate: '2025-11-05', installmentCount: 1 }
    expect(api.previews).toEqual([
      { transactionId: 101, ...request },
      { transactionId: 102, ...request },
    ])
    expect(api.batches).toEqual([
      [
        { transactionId: 101, ...request, firstInvoiceMonth: '2025-11' },
        { transactionId: 102, ...request, firstInvoiceMonth: '2025-11' },
      ],
    ])
  })
})

describe('a ticked record that can no longer be converted', () => {
  const blocked = { state: 'BLOCKED', stateMessage: 'Já não é crédito legado.' } as const

  it('leaves the selection when the list refreshes', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)

    api.change(101, blocked)
    await refresh(client)

    expect(screen.getByText('1 transação selecionada')).toBeInTheDocument()
    await openDialog()
    expect(within(screen.getByRole('dialog')).queryByText(ITEM.description)).not.toBeInTheDocument()
  })

  it('is refused with its reason in the open dialog and never sent', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    await calculate()

    api.change(101, blocked)
    await refresh(client)

    expect(row(ITEM)).toHaveTextContent('Já não é crédito legado.')
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0].map((item) => item.transactionId)).toEqual([102])
  })
})

describe('single conversion of a record that changed', () => {
  async function openWizard() {
    await userEvent.click(await screen.findByRole('button', { name: 'Converter' }))
    await screen.findByText('Valor histórico')
    await click('Avançar')
    await userEvent.selectOptions(await screen.findByLabelText('Cartão que receberá a compra'), '20')
  }

  async function confirm() {
    for (let step = 2; step < 4; step += 1) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Avançar' })).toBeEnabled())
      await click('Avançar')
    }
    await click('Confirmar e criar compra real no cartão')
  }

  const next = () => screen.getByRole('button', { name: 'Avançar' })
  const confirmButton = () =>
    screen.getByRole('button', { name: 'Confirmar e criar compra real no cartão' })
  const REFUSED = 'Esta transação não pode mais ser convertida.'

  /** From a step, the card one (1) unless said, to a later one. */
  async function advanceTo(step: number, from = 1) {
    for (let at = from; at < step; at += 1) {
      await waitFor(() => expect(next()).toBeEnabled())
      await userEvent.click(next())
    }
    if (step >= 2) await screen.findByText(/A compra entra|Limite disponível antes|Valor total/)
  }

  async function open(step: number) {
    const api = server(ITEM)
    const client = mount()
    await openWizard()
    if (step === 0) await click('Voltar')
    else await advanceTo(step)
    return { api, client }
  }

  it.each(
    [
      { state: 'BLOCKED', stateMessage: 'Já não é crédito legado.' },
      { state: 'BLOCKED', stateMessage: null },
      { state: 'CONVERTED', stateMessage: 'Já foi convertida.' },
      { state: 'CONVERTED', stateMessage: null },
    ].flatMap((refusal) => [0, 1, 2, 3, 4].map((step) => ({ ...refusal, step }))),
  )(
    'shows why and does not go on: $state ($stateMessage) on step $step',
    async ({ state, stateMessage, step }) => {
      const { api, client } = await open(step)

      api.change(101, { state: state as 'BLOCKED' | 'CONVERTED', stateMessage })
      await refresh(client)

      expect(screen.getByText(stateMessage ?? REFUSED)).toBeInTheDocument()
      expect(step === 4 ? confirmButton() : next()).toBeDisabled()
      if (step === 1) {
        await userEvent.type(screen.getByLabelText('Número de parcelas'), '{Enter}')
        expect(screen.getByLabelText('Número de parcelas')).toBeInTheDocument()
        expect(api.previews).toHaveLength(0)
      }
    },
  )

  it('keeps the reason when a preview asked before the refusal answers', async () => {
    const api = server(ITEM)
    const client = mount()
    await openWizard()
    const answer = api.hold()
    await userEvent.click(next())

    api.change(101, { state: 'BLOCKED', stateMessage: 'Já não é crédito legado.' })
    await refresh(client)
    await answer()

    expect(screen.getByText('Já não é crédito legado.')).toBeInTheDocument()
    expect(next()).toBeDisabled()
  })

  it.each([0, 4])('leaves a reversed record convertible on step %i', async (step) => {
    const { api, client } = await open(step)

    api.change(101, { state: 'REVERSED', stateMessage: 'Conversão estornada.' })
    await refresh(client)

    expect(screen.queryByText('Conversão estornada.')).not.toBeInTheDocument()
    expect(step === 4 ? confirmButton() : next()).toBeEnabled()
  })

  it('asks for the calculation again when the record is released', async () => {
    const { api, client } = await open(4)
    api.change(101, { state: 'BLOCKED' })
    await refresh(client)

    api.change(101, { state: 'ELIGIBLE' })
    await refresh(client)

    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Número de parcelas')).toBeInTheDocument()
    await advanceTo(4)
    expect(api.previews).toHaveLength(2)
  })

  it('never says it was refused while its own confirmation succeeds', async () => {
    const { api, client } = await open(4)
    let answer = () => {}
    api.state.conversion = new Promise<void>((resolve) => (answer = resolve))
    let flashed = false
    const observer = new MutationObserver(() => {
      flashed ||= (document.body.textContent ?? '').includes(REFUSED)
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })

    await userEvent.click(confirmButton())
    // The server has committed: a refresh already reads the row as converted.
    await refresh(client)
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    observer.disconnect()

    expect(screen.queryByRole('button', { name: /Confirmar e criar/ })).not.toBeInTheDocument()
    expect(flashed).toBe(false)
  })

  it.each([2, 4])('calculates again from step %i when the list no longer brings it', async (step) => {
    const { api, client } = await open(step)

    api.change(101, CHANGED)
    api.unlist(101)
    await refresh(client)

    expect(screen.queryByRole('button', { name: /Confirmar e criar/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Número de parcelas')).toBeInTheDocument()
    expect(screen.getByText(/saiu da lista/)).toBeInTheDocument()
    await advanceTo(4)
    await click('Confirmar e criar compra real no cartão')
    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })

  it.each([
    { name: 'back to what it was', later: { date: ITEM.date, amount: ITEM.amount }, shown: '05/11/2025', value: '100,00' },
    { name: 'on to another date', later: { date: '2025-12-15', amount: 700 }, shown: '15/12/2025', value: '700,00' },
  ])('ends on the record when it moves $name between two answers', async ({ later, shown, value }) => {
    const api = server(ITEM)
    mount()
    await openWizard()
    const answer = api.hold()
    api.change(101, CHANGED)
    await userEvent.click(next())
    api.change(101, later)
    await answer()

    await advanceTo(4, 2)
    expect(screen.getByText('Data efetiva').closest('div')).toHaveTextContent(shown)
    expect(screen.getByText('Valor total').closest('div')).toHaveTextContent(
      new RegExp(`R\\$\\s*${value}`),
    )
  })

  it.each([
    { name: 'amount', between: { amount: 500 }, listed: { amount: 700 }, value: '700,00' },
    { name: 'date', between: CHANGED, listed: { date: '2025-12-15', amount: 700 }, value: '700,00' },
  ])(
    'does not put a late $name over what the list brought',
    async ({ between, listed, value }) => {
      const api = server(ITEM)
      const client = mount()
      await openWizard()
      const answer = api.hold()
      api.change(101, between)
      await userEvent.click(next())

      api.change(101, listed)
      await refresh(client)
      await answer()

      await click('Voltar')
      expect(screen.getByText('Valor histórico').closest('div')).toHaveTextContent(
        new RegExp(`R\\$\\s*${value}`),
      )
    },
  )

  it('saves the date the preview reports, with its invoice', async () => {
    const api = server(ITEM)
    mount()
    await openWizard()
    api.change(101, CHANGED)
    await click('Avançar')

    await screen.findByText(CHANGED_SENTENCE)
    await confirm()

    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
    expect(screen.getByText('Data efetiva').closest('div')).toHaveTextContent('20/11/2025')
    expect(screen.getByText('Valor total').closest('div')).toHaveTextContent(/R\$\s*500,00/)
  })

  it('keeps the date the person typed', async () => {
    const api = server(ITEM)
    mount()
    await openWizard()
    await type(screen.getByLabelText('Data efetiva da compra'), '08/11/2025')
    api.change(101, CHANGED)
    await click('Avançar')

    await screen.findByText(CHANGED_SENTENCE)
    await confirm()

    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-08',
      firstInvoiceMonth: '2025-11',
    })
    expect(api.previews).toHaveLength(1)
  })

  it('goes back to be calculated again when the list brings another record', async () => {
    const api = server(ITEM)
    const client = mount()
    await openWizard()
    await click('Avançar')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Avançar' })).toBeEnabled())

    api.change(101, CHANGED)
    await refresh(client)

    expect(screen.getByText(CHANGED_SENTENCE)).toBeInTheDocument()
    expect((screen.getByLabelText('Data efetiva da compra') as HTMLInputElement).value).toBe(
      '20/11/2025',
    )
    await click('Avançar')
    await confirm()
    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })
})
