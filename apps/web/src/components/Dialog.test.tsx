import { useState, type ReactNode } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LegacyConversionDetail from '../features/legacy-conversions/LegacyConversionDetail'
import LegacyConversionWizard from '../features/legacy-conversions/LegacyConversionWizard'
import CategoryRuleManager from '../features/statement-imports/CategoryRuleManager'
import StatementUploadDialog from '../features/statement-imports/StatementUploadDialog'
import ConfirmDialog from './ConfirmDialog'
import Dialog from './Dialog'
import FormActions from './FormActions'

/**
 * Closing a dialog whose fields the person changed asks first. An untouched
 * one closes as it always did.
 */

const QUESTION = 'Descartar o que você preencheu?'

interface FormProps {
  close: () => void
  initial?: string
  save?: () => Promise<void>
}

function Form({ close, initial = '', save }: FormProps) {
  const [name, setName] = useState(initial)
  const [code, setCode] = useState('')
  const [extra, setExtra] = useState(false)
  const [footer, setFooter] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [nested, setNested] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function send(after: () => void) {
    setBusy(true)
    try {
      await save?.()
      after()
    } catch {
      setError('Recusado pelo servidor.')
    }
    setBusy(false)
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send(close)
      }}
    >
      <input aria-label="Nome" value={name} onChange={(event) => setName(event.target.value)} />
      <textarea aria-label="Observações" defaultValue="" />
      <select aria-label="Conta" defaultValue="">
        <option value="">Nenhuma</option>
        <option value="1">Principal</option>
      </select>
      <input type="checkbox" aria-label="Recorrente" />
      <input type="radio" name="tipo" aria-label="Despesa" defaultChecked />
      <input type="radio" name="tipo" aria-label="Receita" />
      <input type="number" aria-label="Parcelas" defaultValue="1" />
      <input type="date" aria-label="Vencimento" defaultValue="2030-01-10" />
      {/* A mask: only digits stay. */}
      <input aria-label="Código" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />
      {/* A field with its own Escape, as an open suggestion list has. */}
      <input
        aria-label="Sugestões"
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.preventDefault()
        }}
      />
      <input type="search" aria-label="Buscar" />
      <input type="file" aria-label="Anexo" />
      <button type="button" aria-pressed="false">Favorito</button>
      <button type="button" onClick={() => setName('Padrão')}>Usar padrão</button>
      <button type="button" onClick={() => setExtra(true)}>Mais campos</button>
      {extra && <input aria-label="Apelido" />}
      <button type="button" onClick={() => void send(() => setName(initial))}>Salvar e continuar</button>
      <button type="button" onClick={() => setFooter(false)}>Ocultar rodapé</button>
      <button type="button" onClick={() => setConfirming(true)}>Excluir</button>
      <button type="button" onClick={() => setNested(true)}>Detalhar</button>
      {error && <p role="alert">{error}</p>}
      {footer && <FormActions busy={busy} submitLabel="Salvar" onCancel={close} />}
      <ConfirmDialog
        open={confirming}
        title="Excluir anexo"
        message="Sem volta."
        onConfirm={() => setConfirming(false)}
        onCancel={() => setConfirming(false)}
      />
      <Dialog open={nested} title="Detalhe" onClose={() => setNested(false)}>
        <input aria-label="Complemento" />
      </Dialog>
    </form>
  )
}

function Page({ form, dirty }: { form?: (close: () => void) => ReactNode; dirty?: boolean }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Abrir</button>
      <button type="button" onClick={close}>Fechar por fora</button>
      <Dialog open={open} title="Novo item" onClose={close} dirty={dirty}>
        {form ? form(close) : <Form close={close} />}
      </Dialog>
    </>
  )
}

const button = (name: string) => screen.getByRole('button', { name })
const opener = () => button('Abrir')
const form = () => screen.getByRole('dialog', { name: 'Novo item' })
const inForm = () => within(form())
const field = (label: string) => inForm().getByLabelText<HTMLInputElement>(label)
const question = () => screen.queryByRole('alertdialog', { name: QUESTION })
const inQuestion = () => within(screen.getByRole('alertdialog', { name: QUESTION }))
const keep = () => inQuestion().getByRole('button', { name: 'Continuar preenchendo' })
const gone = () => {
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(question()).not.toBeInTheDocument()
}
const asked = () => {
  expect(question()).toBeInTheDocument()
  expect(form()).toBeInTheDocument()
}

/**
 * Escape as a browser delivers it, which jsdom does not: the keydown, and unless
 * something stopped it, a `cancel` on the top dialog.
 */
function escape(init: KeyboardEventInit = {}) {
  const passed = fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape', ...init })
  if (!passed) return
  const top = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
  if (top) fireEvent(top, new Event('cancel', { cancelable: true }))
}

type Way = () => void | Promise<void>

async function open(page: ReactNode = <Page />) {
  const user = userEvent.setup()
  render(page)
  await user.click(opener())
  const ways: Record<'Escape' | 'Fechar' | 'Cancelar', Way> = {
    Escape: () => escape(),
    Fechar: () => user.click(inForm().getByRole('button', { name: 'Fechar' })),
    Cancelar: () => user.click(inForm().getByRole('button', { name: 'Cancelar' })),
  }
  return { user, ways }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('closing an untouched dialog', () => {
  it.each(['Escape', 'Fechar', 'Cancelar'] as const)('%s closes with no question, and asks once something is typed', async (way) => {
    const { user, ways } = await open()
    // Walking through the fields changes nothing.
    await user.click(field('Nome'))
    await user.tab()
    await ways[way]()
    gone()

    await user.click(opener())
    await user.type(field('Nome'), 'Café')
    await ways[way]()
    asked()
  })

  it('does not ask about an edit form that only shows what was saved', async () => {
    const { user, ways } = await open(<Page form={(close) => <Form close={close} initial="Aluguel" />} />)
    await user.click(field('Nome'))
    await ways.Fechar()
    gone()

    await user.click(opener())
    await user.type(field('Nome'), 's')
    await ways.Fechar()
    asked()
  })
})

describe('closing a filled dialog', () => {
  it.each(['Escape', 'Fechar', 'Cancelar'] as const)('%s asks first and keeps what was typed', async (way) => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await ways[way]()

    asked()
    expect(question()).toHaveAccessibleDescription('Esses dados ainda não foram salvos.')
    expect(field('Nome')).toHaveValue('Café')
    expect(keep()).toHaveFocus()
    expect(inQuestion().getByRole('button', { name: 'Descartar' })).toHaveClass('btn-danger')
  })

  it.each([
    ['Continuar preenchendo', () => keep()],
    ['Fechar on the question', () => inQuestion().getByRole('button', { name: 'Fechar' })],
  ])('%s gives the focus back to where it was', async (_name, target) => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    await user.click(field('Observações'))
    escape()
    await user.click(target())

    expect(question()).not.toBeInTheDocument()
    expect(field('Observações')).toHaveFocus()
    expect(field('Nome')).toHaveValue('Café')
  })

  it('Descartar closes and gives the focus back to what opened the dialog', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await ways.Fechar()
    await user.click(inQuestion().getByRole('button', { name: 'Descartar' }))

    gone()
    expect(opener()).toHaveFocus()
  })

  it('Escape twice opens the question and closes it, and the form stays', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    escape()
    asked()
    escape()

    expect(question()).not.toBeInTheDocument()
    expect(field('Nome')).toHaveValue('Café')
    expect(field('Nome')).toHaveFocus()
  })

  it('a held Escape never closes the form', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    escape()
    escape({ repeat: true })
    escape({ repeat: true })
    asked()

    await user.click(keep())
    escape({ repeat: true })
    expect(question()).not.toBeInTheDocument()
    expect(field('Nome')).toHaveValue('Café')
  })

  it('a held Escape does not close an untouched dialog either', async () => {
    await open()
    escape({ repeat: true })
    expect(form()).toBeInTheDocument()
  })

  it('still asks when the focus is on nothing', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    field('Nome').blur()
    escape()
    asked()
  })

  it('asks on a close request that came with no keydown', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    fireEvent(form(), new Event('cancel', { cancelable: true }))
    asked()
  })

  it('is clean again after Descartar and a new opening', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await ways.Cancelar()
    await user.click(inQuestion().getByRole('button', { name: 'Descartar' }))

    await user.click(opener())
    expect(field('Nome')).toHaveValue('')
    await ways.Fechar()
    gone()
  })

  it('takes the question away when the code closes the dialog', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await ways.Fechar()
    await user.click(button('Fechar por fora'))
    gone()

    await user.click(opener())
    expect(question()).not.toBeInTheDocument()
  })
})

describe('what counts as changed', () => {
  type User = ReturnType<typeof userEvent.setup>
  type Step = (user: User) => Promise<void>
  const retype = (label: string, value: string): Step => async (user) => {
    await user.clear(field(label))
    if (value) await user.type(field(label), value)
  }

  it.each<[string, Step, Step]>([
    ['a text', retype('Nome', 'Café'), retype('Nome', '')],
    ['a textarea', retype('Observações', 'Nota'), retype('Observações', '')],
    ['a select', (user) => user.selectOptions(field('Conta'), '1'), (user) => user.selectOptions(field('Conta'), '')],
    ['a checkbox', (user) => user.click(field('Recorrente')), (user) => user.click(field('Recorrente'))],
    ['a radio', (user) => user.click(field('Receita')), (user) => user.click(field('Despesa'))],
    ['a number', retype('Parcelas', '3'), retype('Parcelas', '1')],
    ['a date', retype('Vencimento', '2030-02-01'), retype('Vencimento', '2030-01-10')],
    ['a masked field', retype('Código', '12'), retype('Código', '')],
  ])('%s asks, and put back to what it was does not', async (_name, change, restore) => {
    const { user, ways } = await open()
    await change(user)
    await ways.Fechar()
    asked()
    await user.click(keep())

    await restore(user)
    await ways.Fechar()
    gone()
  })

  it('a field that appeared after the dialog opened', async () => {
    const { user, ways } = await open()
    await user.click(button('Mais campos'))
    await user.type(field('Apelido'), 'Casa')
    await ways.Fechar()
    asked()
  })

  it('not what a mask refused to take', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'x')
    await ways.Fechar()
    asked()
    await user.click(keep())

    await user.clear(field('Nome'))
    await user.type(field('Código'), 'abc')
    await ways.Fechar()
    gone()
  })

  it('not a value the code put there, until the person changes it', async () => {
    const { user, ways } = await open()
    await user.click(button('Usar padrão'))
    await ways.Fechar()
    gone()

    await user.click(opener())
    await user.click(button('Usar padrão'))
    await user.type(field('Nome'), '!')
    await ways.Fechar()
    asked()
    await user.click(keep())
    // Back to what the code had put there.
    await user.type(field('Nome'), '{Backspace}')
    await ways.Fechar()
    gone()
  })

  it('a value the person typed and the code then overwrote with another', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await user.click(button('Usar padrão'))
    await ways.Fechar()
    asked()
  })

  it('not a form reset after a save that keeps the dialog open', async () => {
    const { user, ways } = await open()
    await user.type(field('Nome'), 'Café')
    await user.click(button('Salvar e continuar'))
    await waitFor(() => expect(field('Nome')).toHaveValue(''))
    await ways.Fechar()
    gone()
  })

  it('not a button choice, a search or a chosen file', async () => {
    const { user, ways } = await open()
    await user.click(button('Favorito'))
    await user.type(field('Buscar'), 'café')
    await user.upload(field('Anexo'), new File(['a'], 'a.txt'))
    await ways.Fechar()
    gone()

    await user.click(opener())
    await user.type(field('Nome'), 'Café')
    await ways.Fechar()
    asked()
  })

  it('what the caller says is dirty and no field shows', async () => {
    const { ways } = await open(<Page dirty />)
    await ways.Cancelar()
    asked()
  })
})

describe('a save', () => {
  it('unanswered: Escape and Fechar close with no question, and Cancelar stays disabled', async () => {
    const save = () => new Promise<void>(() => {})
    const { user, ways } = await open(<Page form={(close) => <Form close={close} save={save} />} />)
    for (const way of ['Escape', 'Fechar'] as const) {
      await user.type(field('Nome'), 'Café')
      await user.click(inForm().getByRole('button', { name: 'Salvar' }))
      expect(inForm().getByRole('button', { name: 'Cancelar' })).toBeDisabled()
      await ways[way]()
      gone()
      await user.click(opener())
    }
    // Nothing is left waiting in the new opening.
    await user.type(field('Nome'), 'Café')
    await ways.Fechar()
    asked()
  })

  it('refused: the values remain and closing asks', async () => {
    const save = () => Promise.reject(new Error('recusado'))
    const { user, ways } = await open(<Page form={(close) => <Form close={close} save={save} />} />)
    await user.type(field('Nome'), 'Café')
    await user.click(inForm().getByRole('button', { name: 'Salvar' }))
    expect(await inForm().findByRole('alert')).toBeInTheDocument()

    await ways.Cancelar()
    asked()
    expect(field('Nome')).toHaveValue('Café')
  })

  it('successful: the code closes with no question', async () => {
    const save = vi.fn(async () => {})
    const { user, ways } = await open(<Page form={(close) => <Form close={close} save={save} />} />)
    await user.type(field('Nome'), 'Café')
    await ways.Fechar()
    asked()
    await user.click(keep())

    await user.click(inForm().getByRole('button', { name: 'Salvar' }))
    await waitFor(gone)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('is forgotten when its footer leaves the screen', async () => {
    const save = () => new Promise<void>(() => {})
    const { user, ways } = await open(<Page form={(close) => <Form close={close} save={save} />} />)
    await user.type(field('Nome'), 'Café')
    await user.click(inForm().getByRole('button', { name: 'Salvar' }))
    await user.click(button('Ocultar rodapé'))
    await ways.Fechar()
    asked()
  })
})

describe('who answers a close', () => {
  it('an Escape a child already took does nothing to the dialog', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    await user.click(field('Sugestões'))
    escape()
    expect(question()).not.toBeInTheDocument()
    expect(form()).toBeInTheDocument()

    await user.click(field('Nome'))
    escape()
    asked()
  })

  it('a nested confirmation closes alone, over a filled form', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    await user.click(button('Excluir'))
    escape()

    expect(screen.queryByRole('dialog', { name: 'Excluir anexo' })).not.toBeInTheDocument()
    expect(question()).not.toBeInTheDocument()
    expect(field('Nome')).toHaveValue('Café')
  })

  it('a filled nested dialog asks for itself only', async () => {
    const { user } = await open()
    await user.click(button('Detalhar'))
    const nested = () => screen.getByRole('dialog', { name: 'Detalhe' })
    await user.type(within(nested()).getByLabelText('Complemento'), 'x')
    escape()
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    await user.click(inQuestion().getByRole('button', { name: 'Descartar' }))

    expect(screen.queryByRole('dialog', { name: 'Detalhe' })).not.toBeInTheDocument()
    expect(form()).toBeInTheDocument()
    expect(question()).not.toBeInTheDocument()
  })

  it('a dismissed file picker does not close the dialog', async () => {
    await open()
    fireEvent(field('Anexo'), new Event('cancel', { bubbles: true }))
    expect(form()).toBeInTheDocument()
  })

  it('a click on the backdrop leaves the dialog as it is', async () => {
    const { user } = await open()
    await user.type(field('Nome'), 'Café')
    // A click outside the box of a modal dialog lands on the dialog element.
    await user.click(form())
    expect(question()).not.toBeInTheDocument()
    expect(field('Nome')).toHaveValue('Café')

    escape()
    asked()
  })
})

/* ---------- the dialogs with their own rules ---------- */

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

function withData(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

function Mounted({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true)
  return open ? <>{children(() => setOpen(false))}</> : null
}

describe('Regras de categoria', () => {
  it('asks about a rule being written, and not about "Ativa", which is saved at once', async () => {
    const rule = {
      id: 5, active: true, transactionType: 'EXPENSE', accountId: null, accountName: null,
      matchField: 'DESCRIPTION', operation: 'CONTAINS', pattern: 'padaria', categoryId: 1,
      categoryName: 'Alimentação', priority: 100, matchCount: 0, lastUsedAt: null,
    }
    let active = true
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/category-mapping-rules')) return json([])
      if (init?.method === 'PUT') {
        active = false
        return json({ ...rule, active })
      }
      return json([{ ...rule, active }])
    }))
    const user = userEvent.setup()
    render(withData(<Mounted>{(close) => <CategoryRuleManager onClose={close} />}</Mounted>))
    const toggle = () => screen.getByRole('checkbox', { name: 'Regra “padaria” ativa' })
    await waitFor(() => expect(toggle()).toBeChecked())

    await user.click(button('Nova regra'))
    await user.type(screen.getByLabelText('Texto da regra'), 'feira')
    await user.click(button('Cancelar'))
    expect(question()).toBeInTheDocument()
    await user.click(inQuestion().getByRole('button', { name: 'Descartar' }))
    expect(screen.getByRole('dialog', { name: 'Regras de categoria' })).toBeInTheDocument()

    await user.click(toggle())
    await waitFor(() => expect(toggle()).not.toBeChecked())
    await user.click(screen.getAllByRole('button', { name: 'Fechar' }).at(-1)!)
    gone()
  })
})

describe('Importar extrato bancário', () => {
  it('forgets the chosen account after Descartar, though the dialog stays mounted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      json([{ id: 3, name: 'Conta Corrente', type: 'CHECKING', currency: 'BRL', archived: false }]),
    ))
    function Uploads() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Importar extrato</button>
          <StatementUploadDialog open={open} onClose={() => setOpen(false)} onUploaded={() => {}} />
        </>
      )
    }
    const user = userEvent.setup()
    render(withData(<Uploads />))
    await screen.findByRole('option', { name: /Conta Corrente/ })
    await user.selectOptions(screen.getByLabelText('Conta de destino'), '3')
    await user.click(button('Cancelar'))
    await user.click(inQuestion().getByRole('button', { name: 'Descartar' }))
    gone()

    await user.click(button('Importar extrato'))
    expect(screen.getByLabelText('Conta de destino')).toHaveValue('')
  })
})

describe('conversão de crédito legado', () => {
  const source = {
    transactionId: 101, description: 'Compra antiga', amount: 100, currency: 'BRL' as const,
    date: '2025-11-20', category: { id: 1, name: 'Compras' }, accountName: null,
    state: 'ELIGIBLE' as const, stateReasonCode: null, stateMessage: null, conversionId: null,
    generatedCardPurchaseId: null, cardId: null,
  }

  it('asks about a card chosen in a step that is no longer on screen', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/preview')
        ? new Promise<Response>(() => {})
        : json([{ id: 20, name: 'Cartão Roxo', archived: false, currency: 'BRL', limit: { currency: 'BRL', availableLimit: 100 } }]),
    ))
    const user = userEvent.setup()
    render(withData(
      <Mounted>{(close) => <LegacyConversionWizard source={source} onClose={close} onConverted={close} />}</Mounted>,
    ))
    await user.click(button('Avançar'))
    await screen.findByRole('option', { name: /Cartão Roxo/ })
    await user.selectOptions(screen.getByLabelText('Cartão que receberá a compra'), '20')
    await user.click(button('Avançar'))

    escape()
    expect(question()).toBeInTheDocument()
    await user.click(keep())

    // "Voltar" only goes back; "Cancelar", on the first step, asks.
    await user.click(button('Voltar'))
    await user.click(button('Voltar'))
    expect(question()).not.toBeInTheDocument()
    await user.click(button('Cancelar'))
    expect(question()).toBeInTheDocument()
  })

  it('asks about a reversal reason written and then put aside', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({
      id: 7, sourceDescription: 'Compra antiga', amount: 100, currency: 'BRL', cardId: 20,
      cardName: 'Cartão Roxo', originalTransactionDate: '2025-11-20', effectivePurchaseDate: '2025-11-20',
      installmentCount: 1, firstInvoiceMonth: '2025-12', status: 'ACTIVE',
      convertedAt: '2026-07-01T12:00:00Z', reversedAt: null, reversible: true,
    })))
    const user = userEvent.setup()
    render(withData(<Mounted>{(close) => <LegacyConversionDetail conversionId={7} onClose={close} />}</Mounted>))
    await user.click(await screen.findByRole('button', { name: 'Estornar conversão' }))
    await user.type(screen.getByLabelText('Motivo (opcional)'), 'Cartão errado')
    await user.click(button('Manter conversão'))
    await user.click(screen.getAllByRole('button', { name: 'Fechar' }).at(-1)!)
    expect(question()).toBeInTheDocument()
  })
})
