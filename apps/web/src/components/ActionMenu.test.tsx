import { useState, type FormEvent } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import ActionMenu, { type ActionMenuItem } from './ActionMenu'
import ConfirmDialog from './ConfirmDialog'
import Dialog from './Dialog'
import FormActions from './FormActions'

function Harness({ items }: { items?: ActionMenuItem[] }) {
  const [dialogOpen, setDialogOpen] = useState(false)
  return (
    <MemoryRouter>
      <Routes>
        <Route
          path="/"
          element={
            <>
              <button type="button">antes</button>
              <ActionMenu
                label="Ações de Mercado"
                trigger={<button type="button">Mais ações</button>}
                items={
                  items ?? [
                    { label: 'Arquivar' },
                    { label: 'Editar', onSelect: () => setDialogOpen(true) },
                    { label: 'Excluir', danger: true, divided: true },
                  ]
                }
              />
              <button type="button">depois</button>
              <Dialog open={dialogOpen} title="Editar item" onClose={() => setDialogOpen(false)}>
                <input aria-label="Nome" />
              </Dialog>
            </>
          }
        />
        <Route path="/destino" element={<p>chegou</p>} />
      </Routes>
    </MemoryRouter>
  )
}

const trigger = () => screen.getByRole('button', { name: 'Mais ações' })
const item = (name: string) => screen.getByRole('menuitem', { name })
/** The focus moves after closing, outside React: let it run before asserting. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('ActionMenu', () => {
  it('opens on click, names the menu and focuses the first item', async () => {
    render(<Harness />)
    expect(trigger()).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger()).toHaveAttribute('aria-expanded', 'false')

    await userEvent.click(trigger())

    const menu = screen.getByRole('menu', { name: 'Ações de Mercado' })
    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    expect(trigger()).toHaveAttribute('aria-controls', menu.id)
    await waitFor(() => expect(item('Arquivar')).toHaveFocus())

    await userEvent.click(trigger())
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it.each([
    ['{Enter}', 'Arquivar'],
    [' ', 'Arquivar'],
    ['{ArrowDown}', 'Arquivar'],
    ['{ArrowUp}', 'Excluir'],
  ])('opens with %j on the item %s', async (key, first) => {
    render(<Harness />)
    trigger().focus()
    await userEvent.keyboard(key)
    await waitFor(() => expect(item(first)).toHaveFocus())
  })

  it('scrolls to the last item when it opens on it', async () => {
    // jsdom has no scrolling: record which element asked to be brought into view.
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    try {
      render(<Harness />)
      trigger().focus()
      await userEvent.keyboard('{ArrowUp}')
      await waitFor(() => expect(scrolled).toContain(item('Excluir')))
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it('does not scroll back to the last item once the focus has left it', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    // Hold the next frame, so the focus can move before it runs.
    const frames: FrameRequestCallback[] = []
    const frame = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => frames.push(callback))
    try {
      render(<Harness />)
      trigger().focus()
      await userEvent.keyboard('{ArrowUp}')
      await waitFor(() => expect(item('Excluir')).toHaveFocus())
      await userEvent.keyboard('{Home}')
      await waitFor(() => expect(item('Arquivar')).toHaveFocus())

      scrolled.length = 0
      frames.splice(0).forEach((callback) => callback(0))

      expect(scrolled).not.toContain(item('Excluir'))
    } finally {
      frame.mockRestore()
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it('moves with the arrows (wrapping), Home, End and typeahead, and Escape returns', async () => {
    render(<Harness />)
    trigger().focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(item('Arquivar')).toHaveFocus())

    const moves: Array<[string, string]> = [
      ['{ArrowUp}', 'Excluir'],
      ['{ArrowDown}', 'Arquivar'],
      ['{End}', 'Excluir'],
      ['{Home}', 'Arquivar'],
      ['ed', 'Editar'],
    ]
    for (const [key, name] of moves) {
      await userEvent.keyboard(key)
      await waitFor(() => expect(item(name)).toHaveFocus())
    }

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await settle()
    expect(trigger()).toHaveFocus()
  })

  // The browser moves on from whatever is focused when the key's default runs.
  // userEvent.tab() starts from the key's target instead, so the two halves of
  // the contract are asserted directly: where the focus is, and whether the
  // browser is left to move it.
  it.each([
    [false, true],
    [true, false],
  ])('closes on Tab (shift: %s) from the button (browser moves on: %s)', async (shiftKey, movesOn) => {
    render(<Harness />)
    await userEvent.click(trigger())
    await waitFor(() => expect(item('Arquivar')).toHaveFocus())

    const notPrevented = fireEvent.keyDown(item('Arquivar'), { key: 'Tab', shiftKey })

    expect(notPrevented).toBe(movesOn)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await settle()
    expect(trigger()).toHaveFocus()
  })

  it('does not open on the press alone, so a touch scroll over the button does nothing', () => {
    render(<Harness />)
    // The browser's own handling of the press (focus, scroll) is not cancelled.
    expect(fireEvent.pointerDown(trigger(), { button: 0, pointerType: 'touch' })).toBe(true)
    fireEvent.pointerCancel(trigger(), { pointerType: 'touch' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes on a press outside without taking the focus from what was pressed', async () => {
    render(<Harness />)
    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: 'depois' }))

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await settle()
    expect(screen.getByRole('button', { name: 'depois' })).toHaveFocus()
  })

  it('leaves the focus in a dialog an item opens, and gets it back when it closes', async () => {
    render(<Harness />)
    await userEvent.click(trigger())
    await userEvent.click(item('Editar'))

    const dialog = screen.getByRole('dialog', { name: 'Editar item' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    await settle()
    expect(name).toHaveFocus()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(document.body.style.pointerEvents).not.toBe('none')

    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    await settle()
    expect(trigger()).toHaveFocus()
  })

  it('keeps a disabled item unreachable and unselectable', async () => {
    const onSelect = vi.fn()
    render(<Harness items={[{ label: 'Pausar', disabled: true, onSelect }, { label: 'Editar' }]} />)
    await userEvent.click(trigger())

    await waitFor(() => expect(item('Editar')).toHaveFocus())
    expect(item('Pausar')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(item('Pausar'))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('follows a link item from the keyboard', async () => {
    render(<Harness items={[{ label: 'Ver conversão', to: '/destino' }]} />)
    trigger().focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(item('Ver conversão')).toHaveFocus())
    expect(item('Ver conversão')).toHaveAttribute('href', '/destino')

    await userEvent.keyboard('{Enter}')
    expect(screen.getByText('chegou')).toBeInTheDocument()
  })

  it('draws the menu and its items with the kit sizes', async () => {
    render(<Harness />)
    await userEvent.click(trigger())

    expect(screen.getByRole('menu')).toHaveClass('action-menu', 'p-1')
    expect(item('Arquivar')).toHaveClass('action-menu-item', 'py-1', 'px-1.5', 'rounded-md', 'text-sm')
    expect(item('Excluir')).toHaveClass('action-menu-item', 'action-menu-item-danger')
  })

  it('never grows past the window: it scrolls instead', async () => {
    render(<Harness />)
    await userEvent.click(trigger())

    expect(screen.getByRole('menu')).toHaveClass(
      'max-h-(--available-height)',
      'max-w-(--available-width)',
      'overflow-y-auto',
    )
  })

  it('gives the button the focus before the action runs', async () => {
    let focused: Element | null = null
    render(<Harness items={[{ label: 'Pausar', onSelect: () => (focused = document.activeElement) }]} />)
    await userEvent.click(trigger())

    await userEvent.click(item('Pausar'))

    expect(focused).toBe(trigger())
  })

  // A browser scrolls to what takes the focus unless the call asks it not to,
  // and jsdom has no scrolling: what the calls ask for is what can be read.
  it('brings its button back into view when Escape closes it', async () => {
    render(<Harness />)
    await userEvent.click(trigger())
    await waitFor(() => expect(item('Arquivar')).toHaveFocus())
    const focus = vi.spyOn(trigger(), 'focus')

    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await settle()
    expect(trigger()).toHaveFocus()
    expect(focus.mock.calls[0]?.[0]?.preventScroll).not.toBe(true)
  })

  it('passes the arrows over a disabled item', async () => {
    render(<Harness items={[{ label: 'Editar' }, { label: 'Pausar', disabled: true }, { label: 'Excluir' }]} />)
    await userEvent.click(trigger())
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    await userEvent.keyboard('{ArrowDown}')

    await waitFor(() => expect(item('Excluir')).toHaveFocus())
  })
})

describe('inside a modal dialog', () => {
  // A popup drawn outside a modal dialog is inert, and under its backdrop.
  it('draws the menu inside the dialog, and Escape closes the menu alone', async () => {
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <Dialog open title="Editar item" onClose={onClose}>
          <ActionMenu
            label="Ações de Mercado"
            trigger={<button type="button">Mais ações</button>}
            items={[{ label: 'Arquivar' }]}
          />
        </Dialog>
      </MemoryRouter>,
    )
    await userEvent.click(trigger())

    expect(screen.getByRole('dialog', { name: 'Editar item' })).toContainElement(screen.getByRole('menu'))
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  // The offline sweep turns buttons off and says why in their `title`: the
  // pointer has to reach them for it to show.
  it('lets a disabled button of a confirmation show its title', () => {
    render(
      <ConfirmDialog open busy title="Pausar" message="Pausar Mercado?" onConfirm={() => {}} onCancel={() => {}} />,
    )

    for (const button of [
      screen.getByRole('button', { name: 'Cancelar' }),
      screen.getByRole('button', { name: 'Aguarde…' }),
    ]) {
      expect(button).toBeDisabled()
      expect(button).toHaveClass('disabled:cursor-not-allowed')
      expect(button.className).not.toMatch(/(^|\s)(disabled:)?pointer-events-none(\s|$)/)
      button.title = 'Indisponível sem conexão'
      expect(screen.getByTitle('Indisponível sem conexão')).toBe(button)
      button.removeAttribute('title')
    }
  })
})

describe('the dialogs of the kit', () => {
  const frame = () => screen.getByRole('dialog')

  it('frames a dialog on the kit, leaving what is inside to its own rules', () => {
    render(
      <Dialog open title="Editar item" onClose={() => {}}>
        <input aria-label="Nome" />
      </Dialog>,
    )

    expect(frame()).toHaveAttribute('data-kit', 'self')
    // The width is a variable a page sheet can override (Dialog.css reads it).
    expect(frame()).toHaveClass('dialog', 'p-4', 'gap-4', 'rounded-xl', '[--dialog-width:--theme(--container-lg)]')
    expect(screen.getByRole('button', { name: 'Fechar' })).toHaveClass('size-8')
  })

  it('gives the two-column form the wider frame', () => {
    render(
      <Dialog open wide title="Novo cartão" onClose={() => {}}>
        <input aria-label="Nome" />
      </Dialog>,
    )

    expect(frame()).toHaveClass('[--dialog-width:--theme(--container-2xl)]')
    expect(frame()).not.toHaveClass('[--dialog-width:--theme(--container-lg)]')
  })

  it('asks a confirmation in the narrow frame, its buttons the kit’s under a rule', () => {
    render(<ConfirmDialog open danger title="Excluir" message="Excluir?" onConfirm={() => {}} onCancel={() => {}} />)

    expect(frame()).toHaveClass('sm:max-w-sm')
    const confirm = screen.getByRole('button', { name: 'Confirmar' })
    expect(confirm).toHaveClass('btn', 'btn-danger', 'h-auto', 'min-h-8', 'rounded-lg')
    expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveClass('btn', 'btn-secondary', 'rounded-lg')
    expect(confirm.parentElement).toHaveClass('form-footer', 'border-t', 'p-4')
  })

  it('asks whether to discard in the narrow frame', async () => {
    render(
      <Dialog open title="Novo item" onClose={() => {}}>
        <input aria-label="Nome" />
      </Dialog>,
    )
    await userEvent.type(screen.getByRole('textbox', { name: 'Nome' }), 'Pão')

    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }))

    expect(screen.getByRole('alertdialog')).toHaveClass('sm:max-w-sm')
    expect(screen.getByRole('button', { name: 'Descartar' })).toHaveClass('btn', 'btn-danger', 'rounded-lg')
  })

  it('draws the form footer with the kit, the submit button still submitting', async () => {
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault())
    render(
      <Dialog open title="Novo item" onClose={() => {}}>
        <form onSubmit={onSubmit}>
          <FormActions busy={false} submitLabel="Salvar" onCancel={() => {}} />
        </form>
      </Dialog>,
    )

    const submit = screen.getByRole('button', { name: 'Salvar' })
    expect(submit).toHaveAttribute('type', 'submit')
    expect(submit).toHaveClass('btn', 'btn-primary', 'rounded-lg')
    expect(submit.parentElement).toHaveClass('form-footer', 'border-t')
    expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveAttribute('type', 'button')
    await userEvent.click(submit)
    expect(onSubmit).toHaveBeenCalledOnce()
  })
})
