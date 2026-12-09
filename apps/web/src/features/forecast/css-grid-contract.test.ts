import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/*
 * Layout is not measurable in jsdom, so this contract reads the stylesheets and
 * does the arithmetic of a CSS grid for the viewports the app is used at.
 *
 * It exists because of one failure class: a track with a fixed maximum
 * (`minmax(0, 18rem)`) or two wide fixed tracks next to the `1fr` title track
 * starve the title once the content area gets narrow (768px viewport, or
 * 901–1100px beside the 260px sidebar). Titles then collapse to a few pixels,
 * break in the middle of a word and run under the next column.
 *
 * The model is deliberately plain:
 *  - content width = viewport − sidebar (above 900px) − page padding, capped at
 *    the page's maximum width;
 *  - a content-sized track (`auto`) is budgeted at AUTO_BUDGET, a track with a
 *    fixed maximum at that maximum: the worst case for the flexible tracks;
 *  - every flexible track must keep at least a per-selector floor.
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (...path: string[]) => readFileSync(join(here, ...path), 'utf8')

const REM = 16
const AUTO_BUDGET = 9 * REM
const SIDEBAR = 260
const PAGE_MAX = 1180
const VIEWPORTS = [390, 640, 768, 901, 960, 1024, 1100, 1280, 1440]

/** Smallest width a flexible track may be given, by selector. Default: 8rem. */
const DEFAULT_FLOOR = 8 * REM
const FLOORS: Record<string, number> = {
  // Four short labels, each a 44px-high button.
  '.forecast-horizons': 4.5 * REM,
  // The display-size balance must fit on one line.
  '.forecast-hero': 20 * REM,
}
/** Padding and borders between the page content and the grid's own tracks. */
const INSETS: Record<string, number> = {
  '.forecast-horizons': 2 * (4 + 1),
}

const spaceTokens = new Map<string, number>()
for (const match of read('..', '..', 'index.css').matchAll(/--space-(xs|sm|md|lg|xl|xxl|section):\s*([\d.]+)rem/g)) {
  spaceTokens.set(`--space-${match[1]}`, Number(match[2]) * REM)
}

interface Rule {
  selector: string
  min: number
  max: number
  decls: Map<string, string>
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Flat list of style rules with the width range of the @media that holds them. */
function parseRules(source: string): Rule[] {
  const rules: Rule[] = []
  function walk(css: string, min: number, max: number) {
    let i = 0
    while (i < css.length) {
      const open = css.indexOf('{', i)
      if (open === -1) break
      const prelude = css.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth++
        else if (css[j] === '}') depth--
        j++
      }
      const body = css.slice(open + 1, j - 1)
      if (prelude.startsWith('@media')) {
        const lo = prelude.match(/min-width:\s*([\d.]+)px/)
        const hi = prelude.match(/max-width:\s*([\d.]+)px/)
        walk(body, lo ? Number(lo[1]) : min, hi ? Number(hi[1]) : max)
      } else if (!prelude.startsWith('@')) {
        const decls = new Map<string, string>()
        for (const part of body.split(';')) {
          const colon = part.indexOf(':')
          if (colon > 0) decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim())
        }
        for (const selector of prelude.split(',')) {
          rules.push({ selector: selector.trim().replace(/\s+/g, ' '), min, max, decls })
        }
      }
      i = j
    }
  }
  walk(stripComments(source), 0, Infinity)
  return rules
}

function length(value: string): number | null {
  const m = value.trim().match(/^(-?[\d.]+)(rem|px)?$/)
  if (!m) return null
  return m[2] === 'rem' ? Number(m[1]) * REM : Number(m[1])
}

/** `var(--space-md)` or `1rem` to pixels. */
function space(value: string): number {
  const token = value.trim().match(/^var\((--[\w-]+)\)$/)
  if (token) return spaceTokens.get(token[1]) ?? 0
  return length(value) ?? 0
}

function topLevelTokens(value: string): string[] {
  const tokens: string[] = []
  let depth = 0
  let current = ''
  for (const char of value.trim()) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (/\s/.test(char) && depth === 0) {
      if (current) tokens.push(current)
      current = ''
    } else {
      current += char
    }
  }
  if (current) tokens.push(current)
  return tokens.flatMap((token) => {
    const repeat = token.match(/^repeat\(\s*(\d+)\s*,\s*(.+)\)$/)
    return repeat ? Array<string>(Number(repeat[1])).fill(repeat[2].trim()) : [token]
  })
}

type Track =
  | { kind: 'fixed'; px: number }
  | { kind: 'flex'; min: number; fr: number }

interface Verdict {
  problems: string[]
}

function toTrack(token: string, problems: string[], hasFlex: boolean): Track {
  if (token === 'auto') return { kind: 'fixed', px: AUTO_BUDGET }
  const fr = token.match(/^([\d.]+)fr$/)
  if (fr) return { kind: 'flex', min: 0, fr: Number(fr[1]) }
  const minmax = token.match(/^minmax\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/)
  if (minmax) {
    const [, low, high] = minmax
    const maxFr = high.match(/^([\d.]+)fr$/)
    if (maxFr) return { kind: 'flex', min: length(low) ?? 0, fr: Number(maxFr[1]) }
    const cap = length(high)
    if (cap !== null) {
      if (hasFlex) {
        problems.push(`${token}: a track with a fixed maximum sits next to a flexible track and takes its room`)
      }
      return { kind: 'fixed', px: cap }
    }
    return { kind: 'fixed', px: AUTO_BUDGET }
  }
  return { kind: 'fixed', px: length(token) ?? AUTO_BUDGET }
}

/** Every grid-template-columns of a stylesheet, checked at every viewport it applies to. */
function checkGrids(source: string): Verdict {
  const rules = parseRules(source)
  const problems: string[] = []

  for (const rule of rules) {
    const columns = rule.decls.get('grid-template-columns')
    if (!columns || columns === 'subgrid' || columns === 'none') continue

    // The gap may be set by the base rule of the same selector.
    const gapRule = [...rules, rule]
      .filter((r) => r.selector === rule.selector && (r.decls.has('column-gap') || r.decls.has('gap')))
      .at(-1)
    const gapValue = gapRule?.decls.get('column-gap') ?? gapRule?.decls.get('gap')?.split(/\s+(?![^(]*\))/).at(-1) ?? '0'
    const gap = space(gapValue)

    const tokens = topLevelTokens(columns)
    const hasFlex = tokens.some((t) => /fr\)?$/.test(t))
    const local: string[] = []
    const tracks = tokens.map((token) => toTrack(token, local, hasFlex))
    for (const message of new Set(local)) {
      problems.push(`${rule.selector} @${rule.min}-${rule.max}: ${message}`)
    }

    const floor = FLOORS[rule.selector] ?? DEFAULT_FLOOR
    const inset = INSETS[rule.selector] ?? 0
    for (const viewport of VIEWPORTS) {
      if (viewport < rule.min || viewport > rule.max) continue
      const content = Math.min(
        PAGE_MAX,
        viewport - (viewport > 900 ? SIDEBAR : 0) - 2 * (viewport > 900 ? 2 * REM : REM),
      )
      const free =
        content - inset - (tracks.length - 1) * gap -
        tracks.reduce((sum, t) => sum + (t.kind === 'fixed' ? t.px : 0), 0)
      const flex = tracks.filter((t): t is Extract<Track, { kind: 'flex' }> => t.kind === 'flex')
      const where = `${rule.selector} at ${viewport}px (content ${content}px)`
      if (flex.length === 0) {
        if (free < 0) problems.push(`${where}: fixed tracks need ${-free}px more than there is`)
        continue
      }
      const totalFr = flex.reduce((sum, t) => sum + t.fr, 0)
      for (const track of flex) {
        const width = Math.max(track.min, (free * track.fr) / totalFr)
        if (width < floor) {
          problems.push(
            `${where}: flexible track gets ${Math.round(width)}px, floor is ${floor}px`,
          )
        }
      }
    }
  }
  return { problems }
}

describe('grid contract', () => {
  it('rejects the event grid that starved the title column', () => {
    const bad = `
      .forecast-event { display: grid; column-gap: var(--space-md); }
      @media (min-width: 640px) {
        .forecast-event {
          grid-template-columns: 6.5rem minmax(0, 1fr) minmax(0, 18rem) 9.5rem 10.5rem;
        }
      }`
    const { problems } = checkGrids(bad)
    expect(problems.some((p) => p.includes('minmax(0, 18rem)'))).toBe(true)
    expect(problems.some((p) => p.includes('at 768px'))).toBe(true)
    expect(problems.some((p) => p.includes('at 1024px'))).toBe(true)
  })

  it('rejects a title track narrower than its floor even without a fixed maximum', () => {
    const bad = `
      .row { display: grid; column-gap: var(--space-md); grid-template-columns: minmax(0, 1fr) 12rem 12rem 12rem; }`
    expect(checkGrids(bad).problems.length).toBeGreaterThan(0)
  })

  it('accepts a title track that keeps its room', () => {
    const good = `
      .row { display: grid; column-gap: var(--space-md); grid-template-columns: minmax(0, 1fr) auto; }`
    expect(checkGrids(good).problems).toEqual([])
  })

  it('keeps a readable title column in every multi-column grid of /forecast', () => {
    expect(checkGrids(read('forecast.css')).problems).toEqual([])
  })

  it('keeps a readable title column in every multi-column grid of /accounts', () => {
    expect(checkGrids(read('..', 'accounts', 'accounts.css')).problems).toEqual([])
  })

  it('does cover the grids it is meant to guard', () => {
    const forecast = parseRules(read('forecast.css')).filter((r) => r.decls.has('grid-template-columns'))
    expect(forecast.map((r) => r.selector)).toEqual(
      expect.arrayContaining(['.forecast-event', '.forecast-hero']),
    )
    const accounts = parseRules(read('..', 'accounts', 'accounts.css')).filter((r) =>
      r.decls.has('grid-template-columns'),
    )
    expect(accounts.map((r) => r.selector)).toContain('.account-row')
  })
})
