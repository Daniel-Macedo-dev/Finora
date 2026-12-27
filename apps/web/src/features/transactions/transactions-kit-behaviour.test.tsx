/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'tailwindcss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactElement } from 'react'
import { Button, buttonVariants } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/native-select'
import { formatMoney } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * What the list, its filters and its row menu do for the person, whatever parts
 * draw them.
 */

const queue = vi.hoisted(() => ({ vault: null as unknown }))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => queue.vault,
  useOptionalVault: () => queue.vault,
}))

function transaction(id: number, description: string): Transaction {
  return {
    id,
    type: 'EXPENSE',
    amount: 80,
    currency: 'BRL',
    description,
    date: '2026-08-10',
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
    account: null,
    paymentMethod: null,
    legacyCredit: false,
    financiallyActive: true,
    legacyConversionStatus: null,
    generatedCardPurchaseId: null,
    wishlistItemId: null,
    notes: null,
    version: 1,
  }
}

/** A server with the given pages; a filter by type or by name matches nothing. */
function renderPage(...pages: Transaction[][]) {
  const server = { pages }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      let body: unknown = []
      if (url.pathname.endsWith('/transactions')) {
        const page = Number(url.searchParams.get('page') ?? 0)
        const none = url.searchParams.has('type') || url.searchParams.has('search')
        const total = server.pages.flat().length
        body = {
          content: none ? [] : (server.pages[page] ?? []),
          page,
          size: 1,
          totalElements: none ? 0 : total,
          totalPages: none ? 0 : server.pages.length,
        }
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <TransactionsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  const readAgain = () => act(() => client.refetchQueries({ queryKey: ['transactions'] }))
  return { server, readAgain }
}

afterEach(() => {
  queue.vault = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const menuButton = (name: string) => screen.findByRole('button', { name: `Ações de ${name}` })
const item = (name: string) => screen.getByRole('menuitem', { name })
/** Longer than a frame: whatever a press schedules has run. */
const aFrame = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

describe('o menu da linha', () => {
  it('abre só no clique, com o primeiro item em foco, e o mesmo botão fecha', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    expect(button).toHaveAttribute('aria-haspopup', 'menu')

    fireEvent.pointerDown(button, { button: 0, pointerType: 'touch' })
    fireEvent.mouseDown(button, { button: 0 })
    await aFrame()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.mouseUp(button, { button: 0 })

    await user.click(button)
    expect(screen.getByRole('menu', { name: 'Ações de Padaria' })).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    await user.click(button)
    await aFrame()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  // A sentinel that takes the focus must not be hidden from a screen reader
  // (axe: aria-hidden-focus).
  it('aberto, não deixa nada que recebe foco escondido da leitura de tela', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])

    await user.click(await menuButton('Padaria'))
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    expect(document.querySelectorAll('[data-base-ui-focus-guard]').length).toBeGreaterThan(0)
    await waitFor(() => expect(document.querySelectorAll('[tabindex="0"][aria-hidden="true"]')).toHaveLength(0))
  })

  it.each([
    ['{Enter}', 'Editar'],
    [' ', 'Editar'],
    ['{ArrowDown}', 'Editar'],
    ['{ArrowUp}', 'Excluir'],
  ])('abre com %j no item %s', async (key, first) => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    ;(await menuButton('Padaria')).focus()

    await user.keyboard(key)

    await waitFor(() => expect(item(first)).toHaveFocus())
  })

  it('anda com as setas, Home, End e a letra inicial, e Esc volta ao botão', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    for (const [key, name] of [
      ['{ArrowUp}', 'Excluir'],
      ['{ArrowDown}', 'Editar'],
      ['{End}', 'Excluir'],
      ['{Home}', 'Editar'],
      ['ex', 'Excluir'],
    ]) {
      await user.keyboard(key)
      await waitFor(() => expect(item(name)).toHaveFocus())
    }

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await waitFor(() => expect(button).toHaveFocus())
  })

  it.each([
    [false, true],
    [true, false],
  ])('Tab (com shift: %s) sai do menu pelo botão (o navegador segue: %s)', async (shiftKey, movesOn) => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    await user.click(button)
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    const notPrevented = fireEvent.keyDown(item('Editar'), { key: 'Tab', shiftKey })

    expect(notPrevented).toBe(movesOn)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await aFrame()
    expect(button).toHaveFocus()
  })

  it('some sem erro quando a lista é lida de novo sem a linha dele', async () => {
    const user = userEvent.setup()
    const failures = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { server, readAgain } = renderPage([transaction(1, 'Padaria'), transaction(2, 'Feira')])
    await user.click(await menuButton('Padaria'))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    server.pages = [[transaction(2, 'Feira')]]
    await readAgain()

    await waitFor(() => expect(screen.queryByText('Padaria')).toBeNull())
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('button', { name: 'Ações de Feira' })).toBeInTheDocument()
    expect(failures).not.toHaveBeenCalled()
  })
})

describe('o foco quando o menu da linha fecha', () => {
  // jsdom is made to do two things a browser does, or none of this can fail.
  // A closing menu stays on the page while it fades out, so it is gone only
  // after the press has moved the focus. And `focus()` reads `preventScroll`,
  // which the menu checks before it lets a press outside give the focus back.
  let focusProperty: PropertyDescriptor

  beforeEach(() => {
    focusProperty = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus')!
    const focus = HTMLElement.prototype.focus
    Object.defineProperty(HTMLElement.prototype, 'focus', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, options?: FocusOptions) {
        void options?.preventScroll
        focus.call(this, options)
      },
    })
    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      value(this: Element) {
        if (!this.hasAttribute('data-closed')) return []
        const finished = new Promise((resolve) => setTimeout(resolve, 20))
        return [{ finished, effect: { getTiming: () => ({ duration: 20, iterations: 1 }) } }]
      },
    })
  })

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).getAnimations
    Object.defineProperty(HTMLElement.prototype, 'focus', focusProperty)
  })

  async function openMenu(name = 'Jantar') {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Jantar'), transaction(2, 'Feira')])
    await user.click(await menuButton(name))
    await waitFor(() => expect(item('Editar')).toHaveFocus())
    return user
  }

  async function closed() {
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await aFrame()
  }

  it('um clique na busca deixa o foco nela, e o que se digita entra', async () => {
    const user = await openMenu()
    const search = screen.getByRole('searchbox', { name: 'Buscar por descrição' })

    await user.click(search)
    await closed()
    expect(search).toHaveFocus()

    await user.keyboard('mer')
    expect(search).toHaveValue('mer')
  })

  it.each([
    ['combobox', 'Filtrar por tipo'],
    ['combobox', 'Filtrar por categoria'],
    ['button', 'Mês anterior'],
    ['button', 'Próximo mês'],
  ])('um clique em outro controle (%s "%s") deixa o foco nele', async (role, name) => {
    const user = await openMenu()
    const control = screen.getByRole(role, { name })

    await user.click(control)
    await closed()

    expect(control).toHaveFocus()
  })

  it('um clique onde nada recebe o foco devolve o foco ao botão da linha', async () => {
    const user = await openMenu()

    await user.click(screen.getByRole('heading', { name: 'Transações' }))
    await closed()

    expect(screen.getByRole('button', { name: 'Ações de Jantar' })).toHaveFocus()
  })

  it.each([
    ['Jantar', 'Feira'],
    ['Feira', 'Jantar'],
  ])(
    'com o menu de "%s" aberto, o botão de "%s" abre só o menu dele, e excluir pergunta por ele',
    async (first, second) => {
      const user = await openMenu(first)

      await user.click(screen.getByRole('button', { name: `Ações de ${second}` }))
      await aFrame()

      const only = () => {
        expect(screen.getAllByRole('menu')).toHaveLength(1)
        expect(screen.getByRole('menu', { name: `Ações de ${second}` })).toContainElement(
          document.activeElement as HTMLElement,
        )
      }
      only()

      await user.keyboard('{ArrowDown}')
      await aFrame()
      only()

      await user.keyboard('{End}')
      await waitFor(() => expect(item('Excluir')).toHaveFocus())
      await user.keyboard('{Enter}')
      const confirmation = await screen.findByRole('dialog', { name: 'Excluir transação' })
      expect(confirmation).toHaveTextContent(second)
      expect(confirmation).not.toHaveTextContent(first)
    },
  )

  it.each([
    ['Editar', 'Editar transação'],
    ['Excluir', 'Excluir transação'],
  ])('"%s" abre o diálogo, e cancelar devolve o foco ao botão', async (action, title) => {
    const user = await openMenu()

    await user.click(item(action))
    const dialog = await screen.findByRole('dialog', { name: title })
    await closed()
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await aFrame()

    expect(screen.getByRole('button', { name: 'Ações de Jantar' })).toHaveFocus()
  })

  it.each([
    ['{Escape}', false],
    ['{Tab}', false],
    ['{Tab}', true],
  ])('%s (com shift: %s) fecha o menu e deixa o foco no botão', async (key, shiftKey) => {
    await openMenu()

    fireEvent.keyDown(item('Editar'), { key: key.slice(1, -1), shiftKey })
    await closed()

    expect(screen.getByRole('button', { name: 'Ações de Jantar' })).toHaveFocus()
  })
})

describe('os filtros e a fila offline', () => {
  it('um filtro sem resultado na página 2 diz isso, e "Limpar filtros" volta ao mês na página 1', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')], [transaction(2, 'Feira')])
    await user.click(await screen.findByRole('button', { name: 'Próxima' }))
    await screen.findByText('Feira')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por tipo' }), 'INCOME')
    expect(await screen.findByText('Nada por aqui com esses filtros')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(await screen.findByText('Padaria')).toBeInTheDocument()
    expect(screen.getByText('Página 1 de 2')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Filtrar por tipo' })).toHaveValue('')
  })

  it('uma alteração na fila segue marcada, com o aviso dos totais, quando a lista é lida de novo', async () => {
    const saved = transaction(1, 'Padaria')
    queue.vault = {
      entries: [
        {
          clientMutationId: 'm-1',
          resourceType: 'TRANSACTION',
          operation: 'UPDATE',
          status: 'PENDING',
          clientResourceId: '1',
          target: { serverId: 1, clientResourceId: '1' },
          baseVersion: 1,
          payload: {
            type: 'EXPENSE',
            amount: 95,
            description: 'Padaria',
            date: saved.date,
            categoryId: 1,
          },
          label: 'Padaria',
          createdAt: '2026-08-11T12:00:00.000Z',
          updatedAt: '2026-08-11T12:00:00.000Z',
          conflict: null,
        },
      ],
      mappings: [],
      counts: { total: 1 },
    }
    const { readAgain } = renderPage([saved])
    const row = async () => (await screen.findByText('Padaria')).closest('li') as HTMLElement
    const shown = async () => {
      expect(within(await row()).getByText('Pendente')).toBeInTheDocument()
      expect((await row()).querySelector('.tx-amount')?.textContent).toBe(formatMoney(-95, 'BRL'))
      expect(screen.getByRole('note')).toHaveTextContent('Alguns totais ainda não incluem')
    }
    await shown()

    await readAgain()

    await shown()
  })
})

/** The longhands a declaration sets, so that a shorthand can be compared. */
function longhands(property: string): string[] {
  const sides = ['top', 'right', 'bottom', 'left']
  const box = /^(padding|margin)(?:-(inline|block|top|right|bottom|left))?$/.exec(property)
  if (box) {
    const [, name, part] = box
    const named =
      part === undefined ? sides : part === 'inline' ? ['left', 'right'] : part === 'block' ? ['top', 'bottom'] : [part]
    return named.map((side) => `${name}-${side}`)
  }
  const border = /^border(?:-(top|right|bottom|left))?(?:-(width|style|color))?$/.exec(property)
  if (border) {
    const [, side, part] = border
    return (side ? [side] : sides).flatMap((edge) =>
      (part ? [part] : ['width', 'style', 'color']).map((name) => `border-${edge}-${name}`),
    )
  }
  if (property === 'background') return ['background-color', 'background-image']
  if (property === 'flex') return ['flex-grow', 'flex-shrink', 'flex-basis']
  if (property === 'gap') return ['row-gap', 'column-gap']
  return [property]
}

/** Each rule's selectors and properties, media and container queries opened. */
function rulesOf(css: string): { selector: string; properties: string[] }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...text.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, head, body]) =>
    head
      .trim()
      // Commas inside :is() and :has() do not part selectors.
      .split(/,(?![^()]*\))/)
      .map((selector) => ({
        selector: selector.trim(),
        properties: [...body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((match) => match[1]),
      })),
  )
}

/** What each class of the kit sheet declares whatever the state: no variant. */
async function utilitiesOf(classes: string[]) {
  const source = join(dirname(fileURLToPath(import.meta.url)), '../..')
  const require = createRequire(join(source, '..', 'package.json'))
  const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
  const packages: Record<string, () => string> = {
    'tailwindcss/theme.css': () => require.resolve('tailwindcss/theme.css'),
    'tailwindcss/utilities.css': () => require.resolve('tailwindcss/utilities.css'),
    'tw-animate-css': () => join(source, '..', 'node_modules/tw-animate-css/dist/tw-animate.css'),
  }
  const compiler = await compile(read(join(source, 'kit.css')), {
    base: source,
    loadStylesheet: async (id, base) => {
      const path = packages[id]?.() ?? join(base, id)
      return { path, base: dirname(path), content: read(path) }
    },
  })
  const css = compiler.build(classes)
  return new Map(
    classes.map((name) => {
      const head = `.${name.replace(/[^\w-]/g, (char) => `\\${char}`)} {`
      const start = name.includes(':') ? -1 : css.indexOf(head)
      let body = ''
      for (let index = start + head.length, depth = 1; start !== -1 && depth > 0; index++) {
        if (css[index] === '{') depth++
        else if (css[index] === '}') depth--
        else if (depth === 1) body += css[index]
      }
      const properties = [...body.matchAll(/(?:^|;)\s*([a-z][a-z-]*)\s*:/g)].map((match) => match[1])
      return [name, properties.flatMap(longhands)]
    }),
  )
}

describe('a folha de transações e as utilidades do kit', () => {
  // The sheet sits in a layer under the utilities: what a plain utility of an
  // element decides, a rule of the sheet for that element can never change.
  it('a folha não declara em uma peça o que uma utilidade dela já decide', async () => {
    const elements: Element[] = []
    const collect = () => elements.push(...document.body.querySelectorAll('*'))
    const row = (id: number, extra: Partial<Transaction>) => ({ ...transaction(id, `Linha ${id}`), ...extra })
    const user = userEvent.setup()

    renderPage([
      row(1, { type: 'INCOME', paymentMethod: 'PIX' }),
      row(2, { legacyCredit: true }),
      row(3, { legacyCredit: true, financiallyActive: false }),
    ])
    await user.click(await menuButton('Linha 1'))
    collect()
    await user.keyboard('{Escape}')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por tipo' }), 'INCOME')
    await screen.findByText('Nada por aqui com esses filtros')
    collect()
    cleanup()
    renderPage([])
    await screen.findByText(/^Nenhuma movimentação em/)
    collect()

    const classes = [...new Set(elements.flatMap((element) => [...element.classList]))]
    const utilities = await utilitiesOf(classes)
    const decided = new Map(
      elements.map((element) => [
        element,
        new Set([...element.classList].flatMap((name) => utilities.get(name) ?? [])),
      ]),
    )
    const sheet = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'transactions.css'), 'utf8')

    const reached = new Set<string>()
    const dead: string[] = []
    for (const { selector, properties } of rulesOf(sheet)) {
      if (/::/.test(selector)) continue
      // A state is something the element can be in: match it at rest.
      const atRest = selector.replace(/:(hover|focus-visible|focus-within|focus|active)\b/g, '')
      const matched = elements.filter((element) => element.matches(atRest))
      if (matched.length === 0) continue
      reached.add(selector)
      for (const property of properties) {
        const beaten = matched.every((element) =>
          longhands(property).some((longhand) => decided.get(element)!.has(longhand)),
        )
        if (beaten) dead.push(`${selector} { ${property} }`)
      }
    }

    expect([...reached]).toEqual(
      expect.arrayContaining(['.tx-kind', '.tx-nomatch', '.ledger-empty', '.tx-filters .tx-filter', '.tx-row']),
    )
    // Two declarations the large-text contract (reflow-contract.test.ts) asks
    // the sheet for by name, although the part's utility says the same.
    expect(dead).toEqual(['.ledger-empty-cta { white-space }', '.tx-kind { line-height }'])
  })
})

describe('o menu da linha e o cabeçalho fixo do app', () => {
  /** The z-index of one rule of an app sheet. */
  const layerOf = (sheet: string, selector: string) => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../components', sheet), 'utf8')
    const escaped = selector.replace('.', '\\.')
    return Number(new RegExp(`(?:^|\\n)${escaped} \\{[^}]*?z-index:\\s*(\\d+)`).exec(css)![1])
  }

  it('o menu passa por baixo do cabeçalho e some enquanto o botão está fora da vista', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    await user.click(await menuButton('Padaria'))

    // The positioner is what the page stacks: it isolates the popup inside it.
    const positioner = screen.getByRole('menu').parentElement as HTMLElement
    const layer = Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(positioner.className)![1])

    expect(layer).toBeLessThan(layerOf('AppShell.css', '.shell-header'))
    // With no layout every box is empty, which the library reads as a button
    // that left the view: the mark is set, and the class hides what carries it.
    await waitFor(() => expect(positioner).toHaveAttribute('data-anchor-hidden'))
    expect(positioner).toHaveClass('data-anchor-hidden:opacity-0', 'data-anchor-hidden:pointer-events-none')
  })

  it('o menu não fica preso à largura do botão: segue o rótulo, a partir de 128 px', async () => {
    const user = userEvent.setup()
    renderPage([{ ...transaction(1, 'Padaria'), legacyCredit: true, financiallyActive: false }])
    await user.click(await menuButton('Padaria'))

    const menu = screen.getByRole('menu')
    expect(menu).toHaveClass('min-w-32', 'w-max', 'max-w-(--available-width)')
    expect(menu).not.toHaveClass('w-(--anchor-width)')
    expect(item('Ver conversão')).toBeInTheDocument()
  })
})

describe('as peças do kit desligadas', () => {
  const variants = ['default', 'outline', 'secondary', 'ghost', 'destructive', 'link'] as const

  // The app shell disables the buttons of a page it cannot serve offline and
  // says why in their `title`: the pointer has to reach them for it to show.
  it.each<[string, ReactElement]>([
    ...variants.map((variant): [string, ReactElement] => [
      `botão ${variant}`,
      <Button key={variant} variant={variant} disabled />,
    ]),
    [
      'botão do menu da linha',
      <button key="menu" className={buttonVariants({ variant: 'ghost', size: 'icon-xs' })} disabled />,
    ],
    ['campo', <Input key="input" disabled />],
    ['seleção', <NativeSelect key="select" disabled />],
  ])('%s: recebe o ponteiro, diz que não e não reage a ele', (_part, element) => {
    const { container } = render(element)
    const control = container.querySelector('button, input, select') as HTMLElement
    const classes = [...control.classList]

    expect(classes.filter((name) => name.endsWith('pointer-events-none') && !name.startsWith('[&_svg]'))).toEqual([])
    expect(classes).toContain('disabled:cursor-not-allowed')
    const hover = classes.filter((name) => /(^|:)hover:/.test(name))
    expect(hover.filter((name) => !name.includes('not-disabled:hover:'))).toEqual([])
  })

  // A link drawn as a button is never `:disabled`, and keeps its hover.
  it('o hover de um link com cara de botão continua valendo', () => {
    expect(buttonVariants({ variant: 'outline' })).toContain('not-disabled:hover:bg-muted')
  })
})

describe('o alcance das peças novas', () => {
  it('marca a página, o menu, a confirmação e o formulário', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')

    expect(screen.getByRole('heading', { name: 'Transações' }).closest('[data-kit]')).not.toBeNull()
    expect(button.closest('[data-kit]')).not.toBeNull()
    // The kit's 24px icon button.
    expect(button).toHaveClass('size-6')

    await user.click(button)
    expect(screen.getByRole('menu').closest('[data-kit]')).not.toBeNull()
    await user.click(item('Excluir'))
    const confirmation = await screen.findByRole('dialog', { name: 'Excluir transação' })
    expect(confirmation.closest('[data-kit]')).not.toBeNull()
    await user.click(within(confirmation).getByRole('button', { name: 'Cancelar' }))

    await user.click(screen.getByRole('button', { name: 'Nova transação' }))
    expect((await screen.findByRole('dialog')).closest('[data-kit]')).not.toBeNull()
  })

  it('pergunta antes de excluir no quadro estreito das confirmações', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    await user.click(await menuButton('Padaria'))
    await user.click(item('Excluir'))

    // The kit's 384px, as the shared confirmation has; a form's frame is wider.
    expect(await screen.findByRole('dialog', { name: 'Excluir transação' })).toHaveClass('sm:max-w-sm')
  })
})
