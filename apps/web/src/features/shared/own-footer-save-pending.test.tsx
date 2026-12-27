import { onlineManager, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import Occurrences from '../commitments/OccurrencesDialog'
import type { Commitment } from '../commitments/types'
import ImportDialog from '../exchange-rates/ImportDialog'
import CategoryRuleManager from '../statement-imports/CategoryRuleManager'
import DuplicateReview from '../statement-imports/DuplicateReview'
import ImportItemEditor from '../statement-imports/ImportItemEditor'
import StatementUploadDialog from '../statement-imports/StatementUploadDialog'
import type { StatementItem } from '../statement-imports/types'

/** The dialogs that record something and draw their own footer. Synthetic data. */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const REFUSED = 'Recusado pelo servidor.'

/** Chromium's Esc: the keydown and, unless refused, `cancel` and the native close. */
function pressEscape(dialog: HTMLElement, { refusable = true } = {}) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: refusable })
  fireEvent(dialog, cancel)
  if (!cancel.defaultPrevented) act(() => (dialog as HTMLDialogElement).close())
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const today = new Date()
const TODAY = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

const ITEM = {
  id: 4, sourceIndex: 1, externalId: null, sourceType: null, postedDate: TODAY, amount: 40,
  currency: 'BRL', type: 'EXPENSE', description: 'Mercado', memo: null, originalDate: TODAY,
  originalAmount: 40, originalType: 'EXPENSE', originalDescription: 'MERCADO',
  selectedCategoryId: 1, included: true, duplicateStatus: 'POSSIBLE_DUPLICATE',
  duplicateOverride: false, matchedTransaction: null, status: 'READY',
} as unknown as StatementItem

const COMMITMENT = {
  id: 2, description: 'Internet', amount: 99.9, currency: 'BRL',
  category: { id: 1, name: 'Casa', type: 'EXPENSE' }, cadence: 'MONTHLY', dueDay: 5,
  startDate: '2026-01-05', endDate: null, active: true, targetKind: 'ACCOUNT_TRANSACTION',
} as unknown as Commitment

const RATE_PREVIEW = {
  totalRows: 1, valid: [{ line: 2, from: 'USD', to: 'BRL', rateDate: TODAY, rate: '5' }],
  invalid: [], duplicates: [],
}

const server = {
  down: false,
  /** Writes held until the test answers them; the rate preview too when asked. */
  held: [] as Array<{ path: string; answer: (response: Response) => Promise<void> }>,
  holdPreview: false,
  hangReads: false,
  preview: RATE_PREVIEW as unknown,
  likely: true,
}

beforeEach(() => {
  Object.assign(server, {
    down: false, held: [], holdPreview: false, hangReads: false, preview: RATE_PREVIEW, likely: true,
  })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if (server.down) throw new TypeError('Failed to fetch')
      const preview = path === '/exchange-rates/import/preview'
      if (preview && !server.holdPreview) return json(server.preview)
      if ((init?.method ?? 'GET') !== 'GET') {
        return new Promise<Response>((resolve) => {
          server.held.push({
            path,
            answer: (response) =>
              act(async () => {
                resolve(response)
                await new Promise((done) => setTimeout(done, 0))
              }),
          })
        })
      }
      if (server.hangReads) return new Promise<Response>(() => {})
      if (path === '/categories') return json([{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }])
      if (path === '/accounts') {
        return json([{ id: 3, name: 'Corrente', type: 'CHECKING', currency: 'BRL', archived: false, currentBalance: 0 }])
      }
      if (path === '/commitments/2/occurrences') {
        return json({
          from: TODAY, to: TODAY,
          occurrences: [{
            commitmentId: 2, scheduledDate: TODAY, effectiveDate: TODAY, status: 'SCHEDULED',
            transactionId: null, cardPurchaseId: null, purchaseCardId: null, linked: false,
            confirmationDue: true, afterEnd: false, failureMessage: null,
          }],
        })
      }
      if (path.endsWith('/link-candidates')) {
        return json([{ source: 'TRANSACTION', id: 7, description: 'Fibra', date: TODAY, amount: 99.9, currency: 'BRL', likely: server.likely }])
      }
      return json([])
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

type User = ReturnType<typeof userEvent.setup>

function show(ui: ReactNode) {
  render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

interface Case {
  what: string
  dialog: string
  ui: (onClose: () => void) => ReactNode
  send: (user: User) => Promise<void>
  /** The footer's own way out, when it has one that leaves the form. */
  cancel?: string
}

const inDialog = () => within(screen.getByRole('dialog'))
const press = (user: User, name: string) => user.click(inDialog().getByRole('button', { name }))

const CASES: Case[] = [
  {
    what: 'linking an entry to a bill',
    dialog: 'Já está lançado · Internet',
    ui: () => <Occurrences commitment={COMMITMENT} />,
    send: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Já está lançado' }))
      await inDialog().findByText('Fibra')
      await press(user, 'Vincular')
    },
    cancel: 'Cancelar',
  },
  {
    what: 'editing a statement row',
    dialog: 'Editar lançamento',
    ui: (onClose) => <ImportItemEditor batchId={1} item={ITEM} onClose={onClose} />,
    send: (user) => press(user, 'Salvar alterações'),
    cancel: 'Cancelar',
  },
  {
    what: 'deciding a duplicate',
    dialog: 'Revisar duplicidade',
    ui: (onClose) => <DuplicateReview batchId={1} item={ITEM} accountName="Corrente" onClose={onClose} />,
    send: (user) => press(user, 'Importar mesmo assim'),
  },
  {
    what: 'sending a statement',
    dialog: 'Importar extrato bancário',
    ui: (onClose) => <StatementUploadDialog open onClose={onClose} onUploaded={vi.fn()} />,
    send: async (user) => {
      await inDialog().findByRole('option', { name: /Corrente/ })
      await user.selectOptions(inDialog().getByLabelText('Conta de destino'), '3')
      await user.upload(
        document.querySelector<HTMLInputElement>('input[type="file"]')!,
        new File(['data'], 'extrato.csv', { type: 'text/csv' }),
      )
      await press(user, 'Enviar extrato')
    },
    cancel: 'Cancelar',
  },
  {
    what: 'importing rates',
    dialog: 'Importar cotações',
    ui: (onClose) => <ImportDialog open onClose={onClose} onImported={vi.fn()} />,
    send: async (user) => {
      await user.upload(
        inDialog().getByLabelText('Arquivo CSV'),
        new File(['data'], 'cotacoes.csv', { type: 'text/csv' }),
      )
      await press(user, 'Pré-visualizar')
      await inDialog().findByRole('button', { name: 'Importar cotações' })
      await press(user, 'Importar cotações')
    },
  },
  {
    what: 'creating a category rule',
    dialog: 'Regras de categoria',
    ui: (onClose) => <CategoryRuleManager onClose={onClose} />,
    send: async (user) => {
      await press(user, 'Nova regra')
      await inDialog().findByRole('option', { name: 'Alimentação' })
      await user.type(inDialog().getByLabelText('Texto da regra'), 'feira')
      await user.selectOptions(inDialog().getByLabelText('Categoria'), '1')
      await press(user, 'Criar regra')
    },
    cancel: 'Cancelar',
  },
]

async function start({ ui, send, dialog }: Case) {
  const user = userEvent.setup()
  const onClose = vi.fn()
  show(ui(onClose))
  await send(user)
  await waitFor(() => expect(server.held).toHaveLength(1))
  expect(screen.getByRole('dialog', { name: dialog })).toBeInTheDocument()
  return { user, onClose }
}

describe.each(CASES)('$what, still being answered', (scenario) => {
  const { dialog, cancel } = scenario
  const element = () => screen.getByRole('dialog', { name: dialog })
  const closer = () => inDialog().getAllByRole('button', { name: 'Fechar' })[0]

  it('keeps the dialog, sends once and shows the refusal there', async () => {
    const { user, onClose } = await start(scenario)

    pressEscape(element())
    pressEscape(element(), { refusable: false })
    await user.click(closer())
    if (cancel) await user.click(inDialog().getByRole('button', { name: cancel }))

    expect(element()).toHaveAttribute('open')
    expect(onClose).not.toHaveBeenCalled()
    expect(server.held).toHaveLength(1)

    await server.held[0].answer(json({ detail: REFUSED }, 409))

    expect(await inDialog().findByRole('alert')).toHaveTextContent(REFUSED)
    expect(closer()).toBeEnabled()
  })

  it('can be left once Finora stops answering, with the warning', async () => {
    await start(scenario)
    server.down = true

    act(() => reportApiReachability(false))

    expect(inDialog().getByText(LOST)).toHaveAttribute('role', 'alert')
    expect(closer()).toBeEnabled()
    if (cancel) expect(inDialog().getByRole('button', { name: cancel })).toBeEnabled()
  })
})

describe('the statement upload, opened again', () => {
  function Upload() {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Abrir de novo</button>
        <StatementUploadDialog open={open} onClose={() => setOpen(false)} onUploaded={vi.fn()} />
      </>
    )
  }

  it.each(['Fechar', 'Cancelar'])('keeps no refusal of the upload before, left by %s', async (way) => {
    const scenario = CASES.find((entry) => entry.what === 'sending a statement')!
    const user = userEvent.setup()
    show(<Upload />)
    await scenario.send(user)
    await waitFor(() => expect(server.held).toHaveLength(1))
    await server.held[0].answer(json({ detail: REFUSED }, 409))
    expect(await inDialog().findByRole('alert')).toHaveTextContent(REFUSED)
    await press(user, way)
    await user.click(screen.getByRole('button', { name: 'Descartar' }))

    await user.click(screen.getByRole('button', { name: 'Abrir de novo' }))

    expect(inDialog().queryByRole('alert')).not.toBeInTheDocument()
    // Nothing is left chosen: sending again takes choosing again.
    expect(inDialog().getByRole('button', { name: 'Enviar extrato' })).toBeDisabled()
    expect(server.held).toHaveLength(1)
  })
})

describe('a save answered while what it changed is still being read', () => {
  /** From here on, reads never come back; the write is answered as accepted. */
  async function accept(body: unknown) {
    server.hangReads = true
    await server.held[0].answer(json(body))
  }

  async function expectLeftWithoutAsking(user: User, onClose: () => void) {
    await waitFor(() => expect(inDialog().getAllByRole('button', { name: 'Fechar' })[0]).toBeEnabled())
    await press(user, 'Fechar')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalled()
  }

  it('does not call a chosen entry unsaved after it was linked', async () => {
    server.likely = false
    const user = userEvent.setup()
    show(<Occurrences commitment={COMMITMENT} />)
    await user.click(await screen.findByRole('button', { name: 'Já está lançado' }))
    // Nothing comes preselected, so choosing is the person's own change.
    await user.click(await inDialog().findByRole('radio', { name: /Fibra/ }))
    await press(user, 'Vincular')
    await waitFor(() => expect(server.held).toHaveLength(1))
    await accept({})

    await waitFor(() => expect(inDialog().getByRole('button', { name: 'Fechar' })).toBeEnabled())
    await press(user, 'Fechar')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not call the duplicate choice unsaved after the rates were imported', async () => {
    server.preview = {
      ...RATE_PREVIEW,
      duplicates: [{ line: 3, from: 'EUR', to: 'BRL', rateDate: TODAY, rate: '6', existingRate: '5.9', reason: 'DUPLICATE_IN_DATABASE' }],
    }
    /** The ledger on the page behind, which the import reads again. */
    function Ledger() {
      useQuery({ queryKey: ['exchange-rates'], queryFn: async () => (await fetch('/api/exchange-rates')).json() })
      return null
    }
    const user = userEvent.setup()
    const onClose = vi.fn()
    show(
      <>
        <Ledger />
        <ImportDialog open onClose={onClose} onImported={vi.fn()} />
      </>,
    )
    await user.upload(
      inDialog().getByLabelText('Arquivo CSV'),
      new File(['data'], 'cotacoes.csv', { type: 'text/csv' }),
    )
    await press(user, 'Pré-visualizar')
    await user.click(await inDialog().findByRole('radio', { name: 'Substituir pela taxa do arquivo' }))
    await press(user, 'Importar cotações')
    await waitFor(() => expect(server.held).toHaveLength(1))
    await accept({ totalRows: 1, created: 1, overwritten: 0, skipped: 0, duplicatesInFile: 0, invalid: 0 })

    await expectLeftWithoutAsking(user, onClose)
  })
})

describe('a calculation that records nothing', () => {
  it('lets the rate preview be closed at once', async () => {
    server.holdPreview = true
    const user = userEvent.setup()
    const onClose = vi.fn()
    show(<ImportDialog open onClose={onClose} onImported={vi.fn()} />)
    await user.upload(
      inDialog().getByLabelText('Arquivo CSV'),
      new File(['data'], 'cotacoes.csv', { type: 'text/csv' }),
    )
    await press(user, 'Pré-visualizar')
    await inDialog().findByRole('button', { name: 'Pré-visualizando…' })

    const element = screen.getByRole('dialog')
    await press(user, 'Cancelar')
    expect(onClose).toHaveBeenCalledTimes(1)
    // Last: with a spy for `onClose`, the dialog stays natively closed after it.
    pressEscape(element)

    expect(element).not.toHaveAttribute('open')
  })
})
