import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
