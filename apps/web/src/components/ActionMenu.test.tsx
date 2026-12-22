/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import ActionMenu, { type ActionMenuItem } from './ActionMenu'
import Dialog from './Dialog'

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
/** Radix moves the focus after closing on a timer: let it run before asserting. */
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

  it('gives every item a 44px target', () => {
    // jsdom has no layout: the size is a rule of the stylesheet.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ActionMenu.css'), 'utf8')
    expect(css.match(/\.action-menu-item\s*\{[^}]*\}/)?.[0]).toContain('min-height: var(--target-min)')
  })

  it('never grows past the window: it scrolls, and the items keep their height', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ActionMenu.css'), 'utf8')
    const menu = css.match(/\.action-menu\s*\{[^}]*\}/)?.[0]
    expect(menu).toMatch(/max-height: var\(--radix-dropdown-menu-content-available-height[,)]/)
    expect(menu).toContain('overflow-y: auto')
    expect(css.match(/\.action-menu-item\s*\{[^}]*\}/)?.[0]).toContain('flex-shrink: 0')
  })
})
