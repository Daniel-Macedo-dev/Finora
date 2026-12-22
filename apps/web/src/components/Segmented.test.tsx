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

describe('Segmented', () => {
  it('is a named group of buttons with the chosen one pressed', () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'Tipo da transação' })
    expect(group).toHaveClass('segmented')
    expect(screen.getByRole('button', { name: 'Despesa' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Receita' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('calls onChange with the value and moves the pressed state', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'Receita' }))
    expect(onChange).toHaveBeenCalledWith('INCOME')
    expect(screen.getByRole('button', { name: 'Receita' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Despesa' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('is chosen from the keyboard with Tab and Enter', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.tab()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Receita' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith('INCOME')
  })

  it('draws the datum once and places it under the chosen option', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'Tipo da transação' })
    expect(group.querySelectorAll('.segmented-datum')).toHaveLength(1)
    expect(group.querySelectorAll('.segmented-rule')).toHaveLength(1)
    expect(group.style.getPropertyValue('--segmented-index')).toBe('0')
    expect(group.style.getPropertyValue('--segmented-count')).toBe('2')
    await user.click(screen.getByRole('button', { name: 'Receita' }))
    expect(group.style.getPropertyValue('--segmented-index')).toBe('1')
    expect(group.querySelectorAll('.segmented-datum')).toHaveLength(1)
  })

  // A page sheet has `.segmented` rules of its own (brass fill and inset on the
  // pressed option). Neither sheet may restyle the other control.
  it('keeps its own colours when a page sheet with the same class names is loaded', () => {
    const rules = colourRules('components/Segmented.css', 'features/settings/settings.css')
    render(<Harness />)
    expect(colourOf(screen.getByRole('button', { name: 'Despesa' }), rules)).toBe('var(--ink-primary)')
    expect(colourOf(screen.getByRole('button', { name: 'Receita' }), rules)).toBe('var(--ink-secondary)')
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

  describe('the edge of an option', () => {
    const SHEETS = ['index.css', 'components/Segmented.css', 'features/settings/settings.css']

    const chosenAndNot = () => {
      render(<Harness />)
      return ['Despesa', 'Receita'].map((name) => screen.getByRole('button', { name }))
    }

    it.each([SHEETS, [...SHEETS].reverse()])(
      'is a real 1px border, seen only on the chosen one (%s first)',
      (...order) => {
        const rules = order.flatMap((path) => cssRules(path))
        const [chosen, other] = chosenAndNot()
        expect(declaredValue(chosen, 'border-top', rules)).toBe('1px solid transparent')
        expect(declaredValue(other, 'border-top', rules)).toBe('1px solid transparent')
        expect(declaredValue(chosen, 'border-color', rules)).toBe('var(--border)')
        expect(declaredValue(other, 'border-color', rules)).toBe('transparent')
        expect(declaredValue(chosen, 'box-shadow', rules)).toBe('var(--shadow-raised)')
      },
    )

    it('lifts a focused option above its neighbour, so the ring is not painted over', async () => {
      const user = userEvent.setup()
      const rules = cssRules('components/Segmented.css')
      const [chosen] = chosenAndNot()
      await user.tab()
      expect(chosen).toHaveFocus()
      expect(declaredValue(chosen, 'position', rules)).toBe('relative')
      expect(declaredValue(chosen, 'z-index', rules)).toBe('1')
    })

    it('marks the chosen option with system colours in forced-colours mode', () => {
      const rules = SHEETS.flatMap((path) => cssRules(path, ['(forced-colors: active)']))
      const [chosen, other] = chosenAndNot()
      expect(declaredValue(chosen, 'forced-color-adjust', rules)).toBe('none')
      expect(declaredValue(chosen, 'background', rules)).toBe('Highlight')
      expect(declaredValue(chosen, 'color', rules)).toBe('var(--ink-primary)')
      expect(declaredValue(chosen, '--ink-primary', rules)).toBe('HighlightText')
      expect(declaredValue(chosen, 'border-color', rules)).toBe('Highlight')
      expect(declaredValue(chosen, 'box-shadow', rules)).toBe('none')
      // Opting out of the adjustment keeps the app's ring colour: it must be a system one.
      expect(declaredValue(chosen, '--focus-ring', rules)).toBe('CanvasText')
      expect(declaredValue(chosen.querySelector('.segmented-dot')!, 'background', rules)).toBe('HighlightText')
      // A transparent border is painted in this mode, so the others take the track's colour.
      expect(declaredValue(other, 'border-color', rules)).toBe('Canvas')
      expect(declaredValue(other, 'forced-color-adjust', rules)).toBeUndefined()
    })
  })

  it('hides the ornaments from assistive technology and keeps the tone dots decorative', () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'Tipo da transação' })
    for (const ornament of group.querySelectorAll('.segmented-rule, .segmented-datum, .segmented-dot')) {
      expect(ornament).toHaveAttribute('aria-hidden', 'true')
    }
    expect(group.querySelectorAll('.segmented-dot')).toHaveLength(2)
  })
})
