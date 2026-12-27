// What every page shares with the two pages on the kit: badge, table, h3/h4 and
// the form field. Values are the ones of the parts in components/ui. jsdom lays
// nothing out, so the sheet and the classes are read.
import { describe, expect, it } from 'vitest'
import { cssRules } from './cascadeForTests'

const rules = cssRules('index.css')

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
