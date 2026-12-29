/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { compile } from 'tailwindcss'
import { describe, expect, it, vi } from 'vitest'
import { colourOf, colourRules } from '../test/cascade'
import { contrast } from '../test/color'
import { cssRules, declaredValue } from './cascadeForTests'
import Segmented from './Segmented'
import { Toggle } from './ui/toggle'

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

  // jsdom applies no Tailwind: the kit sheet is compiled for the classes the
  // element carries, and the rules that reach its state are read from it.
  describe('the edge of a pressed outline toggle', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..')
    const require = createRequire(join(src, '..', 'package.json'))
    const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
    const packages: Record<string, () => string> = {
      'tailwindcss/theme.css': () => require.resolve('tailwindcss/theme.css'),
      'tailwindcss/utilities.css': () => require.resolve('tailwindcss/utilities.css'),
      'tw-animate-css': () => join(src, '..', 'node_modules/tw-animate-css/dist/tw-animate.css'),
    }

    /** What the utilities declare at rest, and when pressed if it is. */
    async function declared(element: Element): Promise<Record<string, string>> {
      const compiler = await compile(read(join(src, 'kit.css')), {
        base: src,
        loadStylesheet: async (id, base) => {
          const path = packages[id]?.() ?? join(base, id)
          return { path, base: dirname(path), content: read(path) }
        },
      })
      const classes = [...element.classList]
      // In the sheet's order, which is the order the cascade reads them.
      const rules = [...compiler.build(classes).matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(
        ([, selector, body]) => ({ selector: selector.trim(), body }),
      )
      const own = classes.map((name) => `.${name.replace(/[^\w-]/g, (char) => `\\${char}`)}`)
      const bodiesOf = (state: string) =>
        rules.filter((rule) => own.some((name) => rule.selector === name + state)).map((rule) => rule.body)
      // A plain utility first, then the pressed ones: the state is more specific.
      // Rules for other states (hover, disabled) are left out.
      const pressedBodies = element.matches('[aria-pressed="true"]') ? bodiesOf('[aria-pressed="true"]') : []
      const result: Record<string, string> = {}
      for (const body of [...bodiesOf(''), ...pressedBodies]) {
        for (const [, property, value] of body.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g)) {
          result[property] = value.trim()
        }
      }
      return result
    }

    const INK = 'var(--ink-primary)'

    /** `ink` lists what else pressing changes: the text colour, where it does. */
    const expectEdge = async (chosen: Element, other: Element, ink: string[] = []) => {
      const [on, off] = [await declared(chosen), await declared(other)]
      // The 1px border and a 1px ring inside it, both in the text colour.
      expect(on['border-color']).toBe(INK)
      expect(on['--tw-inset-ring-shadow']).toMatch(/^inset 0 0 0 1px /)
      expect(on['--tw-inset-ring-color']).toBe(INK)
      expect(on['box-shadow']).toContain('var(--tw-inset-ring-shadow)')
      expect(off['border-color']).toBe('var(--control-border)')
      expect(off['box-shadow']).toBeUndefined()
      // Nothing that sizes or draws the text is among what pressing changes.
      const changed = Object.keys({ ...on, ...off }).filter((property) => on[property] !== off[property])
      expect(changed.sort()).toEqual(
        ['--tw-inset-ring-color', '--tw-inset-ring-shadow', 'background-color', 'border-color', 'box-shadow', ...ink].sort(),
      )
    }

    it('is on the chosen option of the segmented control, not on the other', async () => {
      render(<Harness />)
      await expectEdge(side('Despesa'), side('Receita'), ['color'])
    })

    it('the chosen option carries the primary fill and its ink, the other does not', async () => {
      render(<Harness />)
      const [chosen, other] = [await declared(side('Despesa')), await declared(side('Receita'))]
      expect(chosen['background-color']).toBe('var(--cta-bg)')
      expect(chosen['color']).toBe('var(--cta-ink)')
      expect(other['background-color']).toBe('var(--bg-surface)')
      expect(other['color']).toBeUndefined()
    })

    it.each(['light', 'dark'])('tells the chosen option from the others in the %s theme', async (theme) => {
      const sheet = read(join(src, 'index.css'))
      const block = new RegExp(`^:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(sheet)![1]
      const token = (name: string) => new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm').exec(block)![1]
      const resolve = (value: string) => token(/^var\((--[\w-]+)\)$/.exec(value)![1])
      render(<Harness />)
      const [chosen, other] = [await declared(side('Despesa')), await declared(side('Receita'))]
      const fill = resolve(chosen['background-color'])

      expect(contrast(fill, resolve(other['background-color']))).toBeGreaterThanOrEqual(3)
      expect(contrast(resolve(chosen['color']), fill)).toBeGreaterThanOrEqual(4.5)
      // The dot's ring against the fill, and each tone against the ring.
      expect(contrast(token('--cta-ink'), fill)).toBeGreaterThanOrEqual(3)
      for (const tone of ['--positive', '--negative', '--ink-secondary']) {
        expect(contrast(token(tone), token('--cta-ink')), tone).toBeGreaterThanOrEqual(3)
      }
      // The focus ring stands off the button, on the page.
      expect(contrast(token('--focus-ring'), token('--bg-page'))).toBeGreaterThanOrEqual(3)
    })

    // The hover rules are not read by `declared`: the classes that win over the
    // kit's hover are named instead.
    it('keeps the primary fill and its ink under the pointer', () => {
      render(<Harness />)
      for (const option of [side('Despesa'), side('Receita')]) {
        expect(option).toHaveClass(
          'aria-pressed:not-disabled:hover:bg-primary',
          'aria-pressed:not-disabled:hover:text-primary-foreground',
          'not-disabled:hover:bg-muted',
          'not-disabled:hover:text-foreground',
        )
      }
    })

    it('sets the tone dot of the chosen option on a ring of the ink, to be seen on the fill', () => {
      render(<Harness />)
      for (const dot of screen.getByRole('group').querySelectorAll('.kit-segmented-dot')) {
        expect(dot).toHaveClass(
          'group-aria-pressed/toggle:ring-2',
          'group-aria-pressed/toggle:ring-primary-foreground',
        )
      }
    })

    it('is on every pressed outline toggle, used by itself too', async () => {
      render(
        <>
          <Toggle variant="outline" pressed>
            Ligado
          </Toggle>
          <Toggle variant="outline" pressed={false}>
            Desligado
          </Toggle>
        </>,
      )
      await expectEdge(side('Ligado'), side('Desligado'))
    })

    it('is not on a toggle without outline', async () => {
      render(<Toggle pressed>Sem contorno</Toggle>)
      const on = await declared(side('Sem contorno'))
      expect(on['background-color']).toBe('var(--bg-subtle)')
      expect(on['box-shadow']).toBeUndefined()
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
    // Nothing flattens the kit's ring here: it would stay in the app's colour.
    expect(declaredValue(chosen, 'box-shadow', rules)).toBe('none !important')
    // Opting out of the adjustment keeps the app's ring colour: it must be a system one.
    expect(declaredValue(chosen, '--focus-ring', rules)).toBe('CanvasText')
    expect(declaredValue(chosen.querySelector('.kit-segmented-dot')!, 'background', rules)).toBe(
      'HighlightText !important',
    )
    // The dot's ring is a shadow too, and the opt-out is inherited.
    expect(declaredValue(chosen.querySelector('.kit-segmented-dot')!, 'box-shadow', rules)).toBe('none !important')
    expect(declaredValue(other, 'forced-color-adjust', rules)).toBeUndefined()
  })
})
