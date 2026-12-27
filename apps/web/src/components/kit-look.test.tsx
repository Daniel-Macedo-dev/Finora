// What every page shares with the two pages on the kit: badge, table, h3/h4 and
// the form field. Values are the ones of the parts in components/ui. jsdom lays
// nothing out, so the sheet and the classes are read.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { cssRules, declaredValue } from './cascadeForTests'
import FormField from './FormField'
import { inputClasses, Input } from './ui/input'
import { nativeSelectClasses, NativeSelect } from './ui/native-select'
import { textareaClasses, Textarea } from './ui/textarea'

const rules = cssRules('index.css')
const hover = cssRules('index.css', ['(hover: hover)'])

/** The declarations of the rule with exactly this selector list. */
function ruleOf(selector: string, from = rules): Record<string, string> {
  const found = from.filter((rule) => rule.selectors.join(', ') === selector)
  if (found.length === 0) throw new Error(`no rule for ${selector}`)
  return Object.fromEntries(found.flatMap((rule) => rule.declarations))
}

describe('the badge of every page', () => {
  it('takes the measures of the kit badge', () => {
    expect(ruleOf('.badge')).toMatchObject({
      'min-height': '1.25rem',
      padding: '2px var(--space-sm)',
      gap: 'var(--space-xs)',
      'font-size': 'var(--fs-tick)',
      'font-weight': '500',
      // 16px at any font size a page gives it, so its box stays 20px.
      'line-height': '1rem',
      // The kit's rounded-4xl.
      'border-radius': 'var(--radius-4xl, 2rem)',
    })
  })

  it('has no dot before the word', () => {
    const dotted = rules.filter((rule) => rule.selectors.some((selector) => /\.badge[\w-]*::before/.test(selector)))
    expect(dotted).toEqual([])
  })

  it.each(['positive', 'negative', 'warning', 'info'])('keeps the colours of the %s tone', (tone) => {
    expect(ruleOf(`.badge-${tone}`)).toEqual({ background: `var(--${tone}-soft)`, color: `var(--${tone})` })
  })

  it('keeps the colours of the neutral tone', () => {
    expect(ruleOf('.badge-neutral')).toEqual({ background: 'var(--bg-inset)', color: 'var(--ink-secondary)' })
  })
})

describe('the table of every page', () => {
  it('writes in the text size of the kit table', () => {
    expect(ruleOf('table.data')).toMatchObject({ 'font-size': 'var(--fs-body-md)', 'line-height': '1.25rem' })
  })

  it('has a 40px header in medium foreground text, padded 8px at the sides', () => {
    expect(ruleOf('table.data th')).toMatchObject({
      height: 'var(--row-height)',
      padding: '0 var(--space-sm)',
      'font-weight': '500',
      color: 'var(--ink-primary)',
      'font-size': 'var(--fs-body-md)',
      'line-height': '1.25rem',
      // What the kit has not: it stays on the page.
      position: 'sticky',
    })
  })

  it('pads a cell 8px and leaves its text free to wrap', () => {
    const cell = ruleOf('table.data td')
    expect(cell.padding).toBe('var(--space-sm)')
    expect(cell).not.toHaveProperty('white-space')
    expect(ruleOf('table.data th')).not.toHaveProperty('white-space')
    expect(ruleOf('table.data td:has(.btn)')).toEqual({ 'padding-block': 'var(--space-xs)' })
  })

  // The kit has no row header: it is a cell of its row, not a column header.
  it('keeps a row header 8px above and below, as its cells', () => {
    expect(ruleOf('table.data tbody th, table.data tfoot th')).toEqual({ 'padding-block': 'var(--space-sm)' })
  })

  // Reports lines its labels and figures up under the headers with the shared
  // padding. One amount cannot take it: "Valor original" sits in the left half of
  // the cell that spans both value columns, so from 640px up it pads its own right
  // side to end with its header, 8px before the column's edge.
  it('leaves the padding of the Reports rows and figures to the shared rules', () => {
    const paddings = (media: string[]) =>
      cssRules('features/reports/reports.css', media)
        .filter((rule) =>
          rule.selectors.some((selector) => /report-(table (tbody|tfoot) th|table td\.report-values|line-)/.test(selector)),
        )
        .flatMap((rule) =>
          rule.declarations
            .filter(([name]) => name.startsWith('padding'))
            .map(([name, value]) => `${rule.selectors.join(', ')} { ${name}: ${value} }`),
        )
    expect(paddings([])).toEqual([])
    expect(paddings(['(min-width: 640px)'])).toEqual(['.report-line-native { padding-right: var(--space-sm) }'])
  })

  // A layer over each cell: a cell the page keeps opaque stays so, and a page
  // that takes the tint away with `background` still does.
  it('tints the row under the pointer at half the subtle fill', () => {
    const tint = 'color-mix(in oklab, var(--bg-subtle) 50%, transparent)'
    const painted = 'table.data:where(:not([data-slot])) tbody tr:hover td'
    const declarations = ruleOf(painted, hover)
    expect(Object.keys(declarations)).toEqual(['background-image'])
    expect(declarations['background-image'].replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')).toBe(
      `linear-gradient(${tint}, ${tint})`,
    )
    // Nothing paints the row as well, which would lay the tint twice.
    const rows = hover.filter((rule) => rule.selectors.some((selector) => /table\.data.*tr:hover$/.test(selector)))
    expect(rows).toEqual([])
  })

  // The kit's own table tints its row itself.
  it('leaves a kit table to its own hover', () => {
    const table = document.createElement('table')
    table.className = 'data'
    table.innerHTML = '<tbody><tr><td></td></tr></tbody>'
    const cell = table.querySelector('td')!
    const reaches = hover
      .flatMap((rule) => rule.selectors)
      .find((selector) => /table\.data.*tr:hover td$/.test(selector))!
      .replace(':hover', '')

    expect(cell.matches(reaches)).toBe(true)
    table.setAttribute('data-slot', 'table')
    expect(cell.matches(reaches)).toBe(false)
  })
})

describe('the small headings of every page', () => {
  it.each(['h3', 'h4'])('sets %s at 16px, medium, on a 24px line', (tag) => {
    const heading = document.createElement(tag)
    expect(declaredValue(heading, 'font-size', rules)).toBe('var(--fs-body-lg)')
    expect(declaredValue(heading, 'font-weight', rules)).toBe('500')
    expect(declaredValue(heading, 'line-height', rules)).toBe('var(--lh-body-lg)')
  })

  it('leaves h1 and h2 as they were', () => {
    expect(declaredValue(document.createElement('h1'), 'line-height', rules)).toBe('var(--lh-headline)')
    expect(declaredValue(document.createElement('h2'), 'font-size', rules)).toBe('var(--fs-title)')
    expect(declaredValue(document.createElement('h2'), 'font-weight', rules)).toBe('var(--fw-strong)')
    expect(declaredValue(document.createElement('h2'), 'line-height', rules)).toBe('var(--lh-title)')
  })
})

describe('a native control in a FormField', () => {
  const CASES = [
    ['input', inputClasses, 'input', <input key="i" className="input" />],
    [
      'select',
      nativeSelectClasses,
      'native-select',
      <select key="s" className="select">
        <option>a</option>
      </select>,
    ],
    ['textarea', textareaClasses, 'textarea', <textarea key="t" className="textarea" />],
  ] as const

  it.each(CASES)('gives a plain %s the classes of the kit control', (name, classes, slot, child) => {
    render(<FormField label="Campo">{child}</FormField>)

    const control = screen.getByLabelText('Campo')
    // Its old name stays: tests and page sheets look it up.
    expect(control).toHaveClass(name)
    expect(control.className.split(' ')).toEqual(expect.arrayContaining(classes.split(' ')))
    expect(control).toHaveAttribute('data-slot', slot)
  })

  it('keeps the native attributes and adds only the associations of the field', () => {
    render(
      <FormField label="Valor" error="Informe um valor.">
        <input className="input" type="number" name="amount" min={1} required defaultValue={3} />
      </FormField>,
    )

    const control = screen.getByLabelText('Valor')
    for (const [name, value] of [['type', 'number'], ['name', 'amount'], ['min', '1'], ['aria-invalid', 'true']]) {
      expect(control).toHaveAttribute(name, value)
    }
    expect(control).toBeRequired()
    expect(control).toHaveValue(3)
    expect(control.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
  })

  it('takes over the aria attributes a child already had, as before', () => {
    render(
      <FormField label="Valor" hint="Em reais.">
        <input className="input" aria-invalid="true" aria-describedby="outra" aria-required="true" />
      </FormField>,
    )

    const control = screen.getByLabelText('Valor')
    expect(control).not.toHaveAttribute('aria-invalid')
    expect(control.getAttribute('aria-describedby')).toBe(screen.getByText('Em reais.').id)
    expect(control).toHaveAttribute('aria-required', 'true')
    expect(control).toHaveClass('input', 'h-8')
  })

  it.each([
    ['a second class', <input key="a" className="input cc-amount-input" />, 'input cc-amount-input'],
    ['another class', <input key="b" className="goto-input" />, 'goto-input'],
    ['the class of another control', <input key="c" className="select" />, 'select'],
    ['no class', <input key="d" />, ''],
  ])('leaves a child with %s as it is', (_name, child, classes) => {
    render(<FormField label="Campo">{child}</FormField>)

    const control = screen.getByLabelText('Campo')
    expect(control.className).toBe(classes)
    expect(control).not.toHaveAttribute('data-slot')
  })

  it('leaves a component child to draw itself', () => {
    const Own = (props: { id?: string }) => <input {...props} data-testid="own" className="input" />
    render(
      <FormField label="Campo">
        <Own />
      </FormField>,
    )

    expect(screen.getByTestId('own').className).toBe('input')
  })

  it('does not hand a component the classes its props ask for', () => {
    const Own = ({ className, ...props }: { id?: string; className: string }) => (
      <input {...props} data-testid="own" data-given={className} />
    )
    render(
      <FormField label="Campo">
        <Own className="input" />
      </FormField>,
    )

    expect(screen.getByTestId('own')).toHaveAttribute('data-given', 'input')
  })

  it('is dressed like the kit part itself', () => {
    render(
      <>
        <Input aria-label="kit input" />
        <NativeSelect aria-label="kit select" />
        <Textarea aria-label="kit textarea" />
      </>,
    )

    expect(screen.getByLabelText('kit input').className).toBe(inputClasses)
    expect(screen.getByLabelText('kit select').className).toBe(nativeSelectClasses)
    expect(screen.getByLabelText('kit textarea').className).toBe(textareaClasses)
  })

  // The kit halves the border colour of an invalid field on the dark theme, under
  // the 3:1 floor. A sheet of the app sits under the utilities, so only
  // `!important` wins; the colour alone, so the kit's width stays.
  it('keeps the full negative border on an invalid dressed field', () => {
    const selectors = ['input', 'select', 'textarea'].map((name) => `.${name}[data-slot][aria-invalid='true']`)
    expect(ruleOf(selectors.join(', '))).toEqual({ 'border-color': 'var(--negative) !important' })
  })

  // The invalid field in a FormField keeps the 2px ring of the app: the soft-halo
  // rule, which hides it, is for the controls the kit does not dress.
  it.each(['input', 'select', 'textarea'])('keeps the ring of an invalid dressed %s in focus', (name) => {
    const soft = rules.find((rule) =>
      rule.selectors.some((selector) => selector.startsWith(`.${name}[aria-invalid='true']:focus-visible`)),
    )!
    const selector = soft.selectors.find((each) => each.startsWith(`.${name}`))!
    const control = document.createElement(name)
    control.className = name
    control.setAttribute('aria-invalid', 'true')
    const target = selector.replace(':focus-visible', '')

    expect(control.matches(target)).toBe(true)
    control.setAttribute('data-slot', name)
    expect(control.matches(target)).toBe(false)
  })
})
