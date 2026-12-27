// What every page shares with the two pages on the kit: badge, table, h3/h4 and
// the form field. Values are the ones of the parts in components/ui. jsdom lays
// nothing out, so the sheet and the classes are read.
import { describe, expect, it } from 'vitest'
import { cssRules, declaredValue } from './cascadeForTests'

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
  // padding, so it declares none of its own on them outside the narrow reflow.
  it('leaves the padding of the Reports rows and figures to the shared rules', () => {
    const reports = cssRules('features/reports/reports.css')
    const padded = reports.filter(
      (rule) =>
        rule.selectors.some((selector) => /report-(table (tbody|tfoot) th|table td\.report-values|line-)/.test(selector)) &&
        rule.declarations.some(([name]) => name.startsWith('padding')),
    )
    expect(padded.map((rule) => rule.selectors.join(', '))).toEqual([])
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
