import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { BrowserRouter, Link, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mainSource from '../main.tsx?raw'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../offline/connection'
import { setOfflineUnlocked } from '../offline/session'
import Dialog from './Dialog'
import FormActions from './FormActions'

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'

/**
 * What Chromium does with Esc on a modal dialog; jsdom has none of it. The
 * keydown comes first and, unless refused, a close request follows: `cancel`,
 * then the native close. `refusable: false` is a second Esc with no click in
 * between, whose `cancel` the page cannot prevent.
 */
function pressEscape(
  dialog: HTMLElement,
  { from = document.activeElement ?? document.body, refusable = true } = {},
) {
  if (!fireEvent.keyDown(from, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: refusable })
  fireEvent(dialog, cancel)
  if (!cancel.defaultPrevented) act(() => (dialog as HTMLDialogElement).close?.())
}

function Form({ busy, onClose, children }: { busy: boolean; onClose: () => void; children?: ReactNode }) {
  return (
    <Dialog open title="Teste" onClose={onClose}>
      <form>
        <input aria-label="Nome" />
        {children}
        <FormActions busy={busy} submitLabel="Salvar" onCancel={onClose} />
      </form>
    </Dialog>
  )
}

const dialog = () => screen.getByRole('dialog', { name: 'Teste' })
const button = (name: string) => within(dialog()).getByRole('button', { name })

/** Every way a person has to leave, Esc twice and also with the focus on <body>. */
async function tryToLeave(user: ReturnType<typeof userEvent.setup>) {
  pressEscape(dialog(), { from: screen.getByLabelText('Nome') })
  pressEscape(dialog(), { from: screen.getByLabelText('Nome'), refusable: false })
  pressEscape(dialog(), { from: document.body, refusable: false })
  await user.click(button('Fechar'))
  await user.click(button('Cancelar'))
}

/** The app with a connection, whose probes get no answer while `down`. */
function connected(ui: ReactNode) {
  const client = createQueryClient()
  const tree = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <ConnectionProvider>{node}</ConnectionProvider>
    </QueryClientProvider>
  )
  const view = render(tree(ui))
  return { rerender: (node: ReactNode) => view.rerender(tree(node)) }
}

function silence() {
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
  act(() => reportApiReachability(false))
}

afterEach(() => {
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('a dialog whose save is unanswered', () => {
  it('cannot be left by Esc (twice), Fechar or Cancelar', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<Form busy onClose={onClose} />)

    await tryToLeave(user)

    expect(onClose).not.toHaveBeenCalled()
    expect(dialog()).toHaveAttribute('open')
    expect(button('Fechar')).toBeDisabled()
    expect(button('Cancelar')).toBeDisabled()
    expect(screen.queryByText(LOST)).not.toBeInTheDocument()
  })

  it('is left as before once the save is answered', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    const view = render(<Form busy onClose={onClose} />)
    view.rerender(<Form busy={false} onClose={onClose} />)

    await user.click(button('Fechar'))
    await user.click(button('Cancelar'))
    expect(onClose).toHaveBeenCalledTimes(2)
    // Last: with a spy for `onClose`, the dialog stays natively closed after it.
    onClose.mockClear()
    pressEscape(dialog())
    expect(onClose).toHaveBeenCalled()
  })

  it('opens again after a native close that nothing could refuse', () => {
    const onClose = vi.fn()
    render(<Form busy onClose={onClose} />)
    const element = dialog() as HTMLDialogElement

    act(() => element.close())

    expect(element).toHaveAttribute('open')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('takes the signal from a dialog that draws its own footer', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <Dialog open busy title="Teste" onClose={onClose}>
        <input aria-label="Nome" />
      </Dialog>,
    )

    pressEscape(dialog(), { from: screen.getByLabelText('Nome') })
    await user.click(button('Fechar'))

    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves Esc to an open menu and to a dialog above it', () => {
    render(
      <Form busy onClose={vi.fn()}>
        <div role="menu">
          <button type="button" role="menuitem">Item</button>
        </div>
      </Form>,
    )
    const above = document.body.appendChild(document.createElement('dialog'))
    above.setAttribute('open', '')
    const inAbove = above.appendChild(document.createElement('input'))
    const escape = (from: Element) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      from.dispatchEvent(event)
      return event.defaultPrevented
    }

    expect(escape(screen.getByRole('menuitem', { name: 'Item' }))).toBe(false)
    expect(escape(inAbove)).toBe(false)
    expect(escape(screen.getByLabelText('Nome'))).toBe(true)
    above.remove()
  })

  it('can be left once the app says Finora is not answering, and says why to check', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    connected(<Form busy onClose={onClose} />)
    expect(button('Cancelar')).toBeDisabled()

    silence()

    expect(within(dialog()).getByRole('alert')).toHaveTextContent(LOST)
    expect(button('Cancelar')).toBeEnabled()
    expect(button('Salvando…')).toBeDisabled()
    await user.click(button('Fechar'))
    await user.click(button('Cancelar'))
    expect(onClose).toHaveBeenCalledTimes(2)
    onClose.mockClear()
    pressEscape(dialog())
    expect(onClose).toHaveBeenCalled()
  })

  it('stays free when Finora answers other requests and not yet this one', async () => {
    connected(<Form busy onClose={vi.fn()} />)
    silence()

    act(() => reportApiReachability(true))

    expect(button('Cancelar')).toBeEnabled()
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(LOST)
  })

  it('holds the next save again, with no message from the one before', () => {
    const onClose = vi.fn()
    const view = connected(<Form busy onClose={onClose} />)
    silence()
    act(() => reportApiReachability(true))

    view.rerender(<Form busy={false} onClose={onClose} />)
    expect(screen.queryByText(LOST)).not.toBeInTheDocument()
    view.rerender(<Form busy onClose={onClose} />)

    expect(button('Cancelar')).toBeDisabled()
    expect(button('Fechar')).toBeDisabled()
    expect(screen.queryByText(LOST)).not.toBeInTheDocument()
  })

  it('stays held while a copy unlocked offline writes to its own queue', () => {
    setOfflineUnlocked(true)
    connected(<Form busy onClose={vi.fn()} />)

    silence()

    expect(button('Cancelar')).toBeDisabled()
    expect(screen.queryByText(LOST)).not.toBeInTheDocument()
  })
})

/* ---------- the browser's back and forward, and links: real router and history ---------- */

/**
 * Every step the history took, refused ones included. Hoisted: registered ahead
 * of the module's own listener, so counting needs no capture order.
 */
const history = vi.hoisted(() => {
  const counted = { steps: 0 }
  window.addEventListener('popstate', () => { counted.steps += 1 })
  return counted
})

/**
 * As Chromium does it: `popstate` listeners on `window` run in the order they
 * were registered, capture or not. jsdom would run capture ones first.
 */
function ignoreCaptureOnPopstate() {
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) =>
      add(type, listener, type === 'popstate' ? false : options),
  )
  vi.spyOn(window, 'removeEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) =>
      remove(type, listener, type === 'popstate' ? false : options),
  )
}

/** Asks the history to move, and lets a refused step be undone. */
async function traverse(delta: number) {
  const before = history.steps
  act(() => window.history.go(delta))
  await waitFor(() => expect(history.steps).toBeGreaterThan(before))
  await act(() => new Promise<void>((done) => setTimeout(done, 50)))
}

const page = { answer: () => {}, rewrite: () => {} }

/** `own`: the dialog is told by its `busy` prop, not by a FormActions footer. */
function FormPage({ own }: { own: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  page.answer = () => setBusy(false)
  page.rewrite = () => navigate('/form?registro=2', { replace: true })
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Abrir</button>
      <Link to="/next">Adiante</Link>
      <Dialog open={open} busy={own && busy} title="Teste" onClose={() => setOpen(false)}>
        <form onSubmit={(event) => { event.preventDefault(); setBusy(true) }}>
          <input aria-label="Nome" />
          <Link to="/next"><span>Outra área</span></Link>
          <a href="/next">Endereço direto</a>
          <a href="/next" target="_blank" rel="noreferrer">Nova janela daqui</a>
          <a href="https://example.com" target="_blank" rel="noreferrer">Oferta</a>
          {own ? <button type="submit">Salvar</button> : (
            <FormActions busy={busy} submitLabel="Salvar" onCancel={() => setOpen(false)} />
          )}
        </form>
      </Dialog>
    </>
  )
}

function App({ own }: { own: boolean }) {
  return (
    <ConnectionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/start" element={<Link to="/form">Formulário</Link>} />
          <Route path="/form" element={<FormPage own={own} />} />
          <Route path="/next" element={<p>Próxima</p>} />
        </Routes>
      </BrowserRouter>
    </ConnectionProvider>
  )
}

describe('leaving a held dialog by the history or by a link', () => {
  beforeEach(() => {
    ignoreCaptureOnPopstate()
    act(() => reportApiReachability(true))
    window.history.replaceState(null, '', '/start')
  })
  afterEach(() => vi.restoreAllMocks())

  it('is listening before the router mounts: main.tsx loads the module itself', () => {
    expect(mainSource).toMatch(/^import '\.\/components\/dialogBusy'/m)
  })

  type User = ReturnType<typeof userEvent.setup>

  /** `/start`, then `/form` with the dialog open and `42` typed in it. */
  async function openForm(own = false) {
    const user = userEvent.setup()
    render(<App own={own} />)
    await user.click(screen.getByRole('link', { name: 'Formulário' }))
    await user.click(screen.getByRole('button', { name: 'Abrir' }))
    await user.type(within(dialog()).getByLabelText('Nome'), '42')
    return user
  }

  const send = (user: User) => user.click(button('Salvar'))
  const link = (name: string) => within(dialog()).getByRole('link', { name })

  async function expectStillThere(path = '/form') {
    await waitFor(() => expect(window.location.pathname).toBe(path))
    expect(within(dialog()).getByLabelText('Nome')).toHaveValue('42')
  }

  function expectLeft(path: string) {
    expect(window.location.pathname).toBe(path)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  }

  describe.each([
    ['a FormActions footer', false],
    ['a footer of its own', true],
  ])('with %s', (_what, own) => {
    it('stays through back, and a later back goes one step', async () => {
      const user = await openForm(own)
      await send(user)

      await traverse(-1)
      await expectStillThere()
      await traverse(-1)
      await expectStillThere()

      act(() => page.answer())
      await traverse(-1)
      expectLeft('/start')
      expect(screen.getByRole('link', { name: 'Formulário' })).toBeInTheDocument()
    })

    // The place goes back on top, so what was ahead is now just behind it.
    it('stays through forward, and back reaches that page once it is answered', async () => {
      const user = userEvent.setup()
      render(<App own={own} />)
      await user.click(screen.getByRole('link', { name: 'Formulário' }))
      await user.click(screen.getByRole('link', { name: 'Adiante' }))
      await traverse(-1)
      await user.click(screen.getByRole('button', { name: 'Abrir' }))
      await user.type(within(dialog()).getByLabelText('Nome'), '42')
      await send(user)

      await traverse(1)
      await expectStillThere()

      act(() => page.answer())
      await traverse(-1)
      expectLeft('/next')
      expect(screen.getByText('Próxima')).toBeInTheDocument()
    })

    it('keeps its links from leaving, and follows them once answered', async () => {
      const user = await openForm(own)
      await send(user)

      await user.click(within(dialog()).getByText('Outra área'))
      await expectStillThere()
      // Refused: the browser does not follow it either.
      expect(fireEvent.click(link('Endereço direto'))).toBe(false)

      act(() => page.answer())
      await user.click(within(dialog()).getByText('Outra área'))
      expectLeft('/next')
    })
  })

  // In Chromium a traversal asked for while presses are still arriving cancels
  // the pending fetches, the unanswered save among them.
  it.each(['back', 'forward'] as const)(
    'puts the place back without traversing, after quick %s presses',
    async (way) => {
      const user = userEvent.setup()
      render(<App own={false} />)
      await user.click(screen.getByRole('link', { name: 'Formulário' }))
      await user.click(screen.getByRole('link', { name: 'Adiante' }))
      await traverse(-1)
      await user.click(screen.getByRole('button', { name: 'Abrir' }))
      await user.type(within(dialog()).getByLabelText('Nome'), '42')
      await send(user)
      const held = { url: window.location.href, state: window.history.state as unknown }
      const go = vi.spyOn(window.history, 'go')
      const before = history.steps

      act(() => {
        for (let press = 0; press < 4; press += 1) window.history[way]()
      })
      await waitFor(() => expect(history.steps).toBeGreaterThan(before))
      await act(() => new Promise<void>((done) => setTimeout(done, 100)))

      expect(go).not.toHaveBeenCalled()
      expect(window.location.href).toBe(held.url)
      expect(window.history.state).toEqual(held.state)
      expect(within(dialog()).getByLabelText('Nome')).toHaveValue('42')
    },
  )

  const WAYS: [string, (target: HTMLElement) => boolean][] = [
    ['a Ctrl click', (target) => fireEvent.click(target, { ctrlKey: true })],
    ['a Cmd click', (target) => fireEvent.click(target, { metaKey: true })],
    ['a Shift click', (target) => fireEvent.click(target, { shiftKey: true })],
    ['an Alt click', (target) => fireEvent.click(target, { altKey: true })],
    ['a middle click', (target) =>
      fireEvent(target, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))],
  ]

  // The Windows app loads a new window of this origin in the same window.
  it.each(WAYS)('refuses %s on a link of this app', async (_way, open) => {
    const user = await openForm()
    await send(user)

    expect(open(link('Outra área'))).toBe(false)
    expect(open(link('Endereço direto'))).toBe(false)
    expect(open(link('Nova janela daqui'))).toBe(false)
    await expectStillThere()

    act(() => page.answer())
    expect(open(link('Endereço direto'))).toBe(true)
  })

  it('refuses a plain click on a link of this app that asks for a new window', async () => {
    const user = await openForm()
    await send(user)

    expect(fireEvent.click(link('Nova janela daqui'))).toBe(false)
  })

  it.each([['a plain click', (target: HTMLElement) => fireEvent.click(target)] as const, ...WAYS])(
    'leaves %s on a link to elsewhere free',
    async (_way, open) => {
      const user = await openForm()
      await send(user)

      expect(open(link('Oferta'))).toBe(true)
    },
  )

  it('lets back go before anything is sent', async () => {
    await openForm()

    await traverse(-1)

    expectLeft('/start')
  })

  it.each(['back', 'a link'])('lets %s go once Finora stops answering', async (way) => {
    const user = await openForm()
    await send(user)
    silence()

    if (way === 'back') await traverse(-1)
    else await user.click(link('Outra área'))

    expectLeft(way === 'back' ? '/start' : '/next')
  })

  it('returns to the place the app moved to while it was held', async () => {
    const user = await openForm()
    await send(user)
    act(() => page.rewrite())

    await traverse(-1)

    await expectStillThere()
    expect(window.location.search).toBe('?registro=2')
  })

  it('returns even from an entry the router did not number', async () => {
    const user = await openForm()
    window.history.replaceState(null, '', '/form#topo')
    await send(user)

    await traverse(-1)

    await expectStillThere()
    expect(window.location.hash).toBe('#topo')
  })
})
