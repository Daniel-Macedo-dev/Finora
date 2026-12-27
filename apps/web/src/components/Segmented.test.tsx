import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { colourOf, colourRules } from '../test/cascade'
import { cssRules, declaredValue } from './cascadeForTests'
import Segmented from './Segmented'

const OPTIONS = [
  { value: 'EXPENSE', label: 'Despesa', tone: 'negative' },
  { value: 'INCOME', label: 'Receita', tone: 'positive' },
] as const

function Harness({ onChange = () => undefined }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<'EXPENSE' | 'INCOME'>('EXPENSE')
  return (
    <Segmented
      label="Tipo da transação"
      options={OPTIONS}
      value={value}
      onChange={(next) => {
        setValue(next)
        onChange(next)
      }}
    />
  )
}

const side = (name: string) => screen.getByRole('button', { name })
const pressed = () => ['Despesa', 'Receita'].map((name) => side(name).getAttribute('aria-pressed'))

describe('Segmented', () => {
  it('is a named group of the kit toggle buttons with the chosen one pressed', () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'Tipo da transação' })
    expect(group).toHaveAttribute('data-kit')
    for (const name of ['Despesa', 'Receita']) {
      expect(group).toContainElement(side(name))
      expect(side(name)).toHaveAttribute('data-slot', 'toggle')
      expect(side(name)).toHaveAttribute('type', 'button')
    }
    expect(pressed()).toEqual(['true', 'false'])
  })

  it('calls onChange with the value and moves the pressed state', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.click(side('Receita'))
    expect(onChange).toHaveBeenCalledWith('INCOME')
    expect(pressed()).toEqual(['false', 'true'])
  })

  it('always keeps one option pressed: pressing the chosen one does not unset it', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.click(side('Despesa'))
    expect(onChange).toHaveBeenCalledWith('EXPENSE')
    expect(pressed()).toEqual(['true', 'false'])
  })

  it('gives each option a Tab stop of its own, chosen with Enter or Space', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.tab()
    expect(side('Despesa')).toHaveFocus()
    await user.tab()
    expect(side('Receita')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(pressed()).toEqual(['false', 'true'])
    await user.tab({ shift: true })
    await user.keyboard(' ')
    expect(pressed()).toEqual(['true', 'false'])
  })

  it('draws no rule or brass datum, and keeps the tone dots decorative', () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'Tipo da transação' })
    expect(group.children).toHaveLength(2)
    const dots = group.querySelectorAll('.kit-segmented-dot')
    expect(dots).toHaveLength(2)
    for (const dot of dots) expect(dot).toHaveAttribute('aria-hidden', 'true')
  })

  // A page sheet has `.segmented` rules of its own (brass fill and inset on the
  // pressed option). Neither sheet may restyle the other control.
  it('takes nothing from a page sheet that styles a segmented control of its own', () => {
    const rules = colourRules('features/settings/settings.css')
    render(<Harness />)
    expect(colourOf(side('Despesa'), rules)).toBeUndefined()
    expect(colourOf(side('Receita'), rules)).toBeUndefined()
  })

  it('leaves a segmented control that is not this component to its page sheet', () => {
    const rules = colourRules('features/settings/settings.css', 'components/Segmented.css')
    render(
      <div role="group" aria-label="Tema" className="segmented">
        <button type="button" className="segmented-option" aria-pressed="true">
          Claro
        </button>
      </div>,
    )
    expect(colourOf(screen.getByRole('button', { name: 'Claro' }), rules)).toBe('var(--brand-ink)')
  })

  // jsdom never matches `:active`, so the press rules are matched with it taken off.
  describe('the press effect of the Settings page sheet', () => {
    const pressRules = () =>
      cssRules('features/settings/settings.css', ['(prefers-reduced-motion: no-preference)']).flatMap((rule) => {
        const selectors = rule.selectors.filter((selector) => selector.includes(':active'))
        return selectors.length ? [{ ...rule, selectors: selectors.map((s) => s.replaceAll(':active', '')) }] : []
      })

    it('does not reach the options of this component', () => {
      render(<Harness />)
      for (const option of screen.getAllByRole('button')) {
        expect(declaredValue(option, 'transform', pressRules())).toBeUndefined()
      }
    })

    it('stays on the options of the Settings page', () => {
      render(
        <div role="group" aria-label="Tema" className="segmented">
          <button type="button" className="segmented-option" aria-pressed="false">
            Escuro
          </button>
        </div>,
      )
      const option = screen.getByRole('button', { name: 'Escuro' })
      expect(declaredValue(option, 'transform', pressRules())).toBe('scale(var(--press-scale))')
    })
  })

  it('marks the chosen option with system colours in forced-colours mode', () => {
    const rules = cssRules('components/Segmented.css', ['(forced-colors: active)'])
    render(<Harness />)
    const [chosen, other] = [side('Despesa'), side('Receita')]
    expect(declaredValue(chosen, 'forced-color-adjust', rules)).toBe('none')
    expect(declaredValue(chosen, 'background', rules)).toBe('Highlight !important')
    expect(declaredValue(chosen, 'color', rules)).toBe('HighlightText !important')
    expect(declaredValue(chosen, 'border-color', rules)).toBe('Highlight !important')
    // Opting out of the adjustment keeps the app's ring colour: it must be a system one.
    expect(declaredValue(chosen, '--focus-ring', rules)).toBe('CanvasText')
    expect(declaredValue(chosen.querySelector('.kit-segmented-dot')!, 'background', rules)).toBe(
      'HighlightText !important',
    )
    expect(declaredValue(other, 'forced-color-adjust', rules)).toBeUndefined()
  })
})
