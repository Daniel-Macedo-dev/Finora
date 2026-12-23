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
 * starve the title once the content area gets narrow (a phone or a 768px
 * viewport). Titles then collapse to a few pixels, break in the middle of a word
 * and run under the next column.
 *
 * The model is deliberately plain:
 *  - content width = viewport − the two page gutters, capped at the page's
 *    maximum width (the frame is a top bar, so it takes no width);
 *  - a content-sized track (`auto`) is budgeted at AUTO_BUDGET, a track with a
 *    fixed maximum at that maximum: the worst case for the flexible tracks;
 *  - for each selector and viewport only the rules whose @media matches count,
 *    and the last declaration of each property wins (the cascade);
 *  - the tracks must fit: fixed tracks + the SUM of the flexible minimums + gaps
 *    may not exceed the content width (else the row overflows sideways);
 *  - every flexible track must keep at least a per-selector floor, after the
 *    tracks held at their minimum have taken their room.
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (...path: string[]) => readFileSync(join(here, ...path), 'utf8')

const REM = 16
const AUTO_BUDGET = 9 * REM
// The frame's own numbers (index.css: --page-max-width and --page-gutter).
const PAGE_MAX = 1080
const gutterAt = (viewport: number) => (viewport >= 1100 ? 2 * REM : viewport >= 640 ? 1.5 * REM : REM)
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
    // `minmax(<min>, auto)`: starts at its minimum and may grow with its content.
    return { kind: 'fixed', px: Math.max(length(low) ?? 0, AUTO_BUDGET) }
  }
  return { kind: 'fixed', px: length(token) ?? AUTO_BUDGET }
}

/** The rule applies at this viewport width (min-width and max-width are inclusive). */
function appliesAt(rule: Rule, viewport: number): boolean {
  return viewport >= rule.min && viewport <= rule.max
}

interface Cascaded {
  columns: string | null
  /** Column gap in px. */
  gap: number
  display: string | null
}

/**
 * What the cascade leaves for a selector at a viewport: of the rules whose @media
 * matches, the last declaration of each property wins. Rules arrive in source
 * order, which is the order that decides between equal selectors.
 */
function cascade(rules: Rule[], selector: string, viewport: number): Cascaded {
  const result: Cascaded = { columns: null, gap: 0, display: null }
  for (const rule of rules) {
    if (rule.selector !== selector || !appliesAt(rule, viewport)) continue
    const columns = rule.decls.get('grid-template-columns')
    if (columns !== undefined) result.columns = columns
    const display = rule.decls.get('display')
    if (display !== undefined) result.display = display
    // `gap: <row> <column>`: the column gap is the last value.
    const shorthand = rule.decls.get('gap')
    if (shorthand !== undefined) result.gap = space(shorthand.split(/\s+(?![^(]*\))/).at(-1) ?? '0')
    const columnGap = rule.decls.get('column-gap')
    if (columnGap !== undefined) result.gap = space(columnGap)
  }
  return result
}

/**
 * Widths of the flexible tracks: the free space is shared by `fr`, and a track
 * whose share would be under its minimum is frozen at that minimum, which takes
 * its room out of the share of the others.
 */
function flexWidths(free: number, flex: Array<Extract<Track, { kind: 'flex' }>>): number[] {
  const widths = flex.map((track) => track.min)
  const frozen = flex.map(() => false)
  for (let round = 0; round <= flex.length; round++) {
    const open = flex.map((_, i) => i).filter((i) => !frozen[i])
    const room = free - flex.reduce((sum, track, i) => sum + (frozen[i] ? track.min : 0), 0)
    const totalFr = open.reduce((sum, i) => sum + flex[i].fr, 0)
    let changed = false
    for (const i of open) {
      const share = (Math.max(room, 0) * flex[i].fr) / totalFr
      widths[i] = share
      if (share < flex[i].min) {
        widths[i] = flex[i].min
        frozen[i] = true
        changed = true
      }
    }
    if (!changed) break
  }
  return widths
}

/**
 * Every grid of a stylesheet, resolved through the cascade at every viewport and
 * checked for two things: the tracks fit the container (fixed tracks + the sum
 * of the flexible minimums + gaps), and each flexible track keeps its floor
 * once the minimum-clamped tracks have taken their room.
 */
function checkGrids(source: string): Verdict {
  const rules = parseRules(source)
  const problems: string[] = []
  const selectors = [
    ...new Set(rules.filter((r) => r.decls.has('grid-template-columns')).map((r) => r.selector)),
  ]

  for (const selector of selectors) {
    const floor = FLOORS[selector] ?? DEFAULT_FLOOR
    const inset = INSETS[selector] ?? 0
    for (const viewport of VIEWPORTS) {
      const { columns, gap, display } = cascade(rules, selector, viewport)
      if (!columns || columns === 'subgrid' || columns === 'none') continue
      // A template means nothing once the element is flex or block.
      if (display !== null && !/^(inline-)?grid$/.test(display)) continue

      const tokens = topLevelTokens(columns)
      const hasFlex = tokens.some((t) => /fr\)?$/.test(t))
      const local: string[] = []
      const tracks = tokens.map((token) => toTrack(token, local, hasFlex))
      for (const message of new Set(local)) {
        problems.push(`${selector} at ${viewport}px: ${message}`)
      }

      const content = Math.min(PAGE_MAX, viewport - 2 * gutterAt(viewport))
      const where = `${selector} at ${viewport}px (content ${content}px)`
      const flex = tracks.filter((t): t is Extract<Track, { kind: 'flex' }> => t.kind === 'flex')
      const fixed = tracks.reduce((sum, t) => sum + (t.kind === 'fixed' ? t.px : 0), 0)
      const minimums = flex.reduce((sum, t) => sum + t.min, 0)
      const needed = inset + (tracks.length - 1) * gap + fixed + minimums
      if (needed > content) {
        problems.push(`${where}: overflow, the tracks need at least ${Math.round(needed)}px`)
      }
      if (flex.length === 0) continue

      const free = content - inset - (tracks.length - 1) * gap - fixed
      flexWidths(free, flex).forEach((width) => {
        if (width < floor) {
          problems.push(`${where}: flexible track gets ${Math.round(width)}px, floor is ${floor}px`)
        }
      })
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

  describe('horizontal overflow (sum of minimums)', () => {
    const FIVE_COLUMNS =
      '6.5rem minmax(10rem, 1.5fr) minmax(8rem, 1fr) 9.5rem 10.5rem'

    it('rejects five columns whose minimums do not fit the content width', () => {
      const bad = `
        .forecast-event { display: grid; column-gap: var(--space-md); }
        @media (min-width: 640px) {
          .forecast-event { grid-template-columns: ${FIVE_COLUMNS}; }
        }`
      const { problems } = checkGrids(bad)
      expect(problems.some((p) => p.includes('at 640px') && p.includes('overflow'))).toBe(true)
      expect(problems.some((p) => p.includes('at 768px') && p.includes('overflow'))).toBe(true)
    })

    // Three columns: the date and the amounts are fixed, so a phone is what starves the name.
    it('rejects the real ledger when its columns reach a phone', () => {
      const css = read('forecast.css')
      const at = css.lastIndexOf('@media (min-width: 900px)')
      expect(at).toBeGreaterThan(-1)
      const regressed = css.slice(0, at) + '@media (min-width: 390px)' + css.slice(at + '@media (min-width: 900px)'.length)
      const { problems } = checkGrids(regressed)
      expect(problems.some((p) => p.includes('.forecast-event') && p.includes('at 390px'))).toBe(true)
    })

    it('accepts the same five columns from 1280px, with a two-line row below it', () => {
      const good = `
        .forecast-event { display: grid; column-gap: var(--space-md); grid-template-columns: minmax(0, 1fr) auto; }
        @media (min-width: 1280px) {
          .forecast-event { grid-template-columns: ${FIVE_COLUMNS}; }
        }`
      expect(checkGrids(good).problems).toEqual([])
    })

    it('still rejects those five columns at 1280px when the gap is wide', () => {
      const bad = `
        .forecast-event { display: grid; column-gap: 8rem; }
        @media (min-width: 1280px) {
          .forecast-event { grid-template-columns: ${FIVE_COLUMNS}; }
        }`
      expect(checkGrids(bad).problems.some((p) => p.includes('at 1280px'))).toBe(true)
    })
  })

  describe('cascade by viewport', () => {
    const FIVE_COLUMNS = '6.5rem minmax(10rem, 1fr) minmax(8rem, 1fr) 9.5rem 10.5rem'

    it('takes the gap from the rules that match the viewport, not from the last @media', () => {
      const bad = `
        .row { display: grid; column-gap: 4rem; grid-template-columns: ${FIVE_COLUMNS}; }
        @media (min-width: 1280px) { .row { column-gap: 0; } }`
      const { problems } = checkGrids(bad)
      expect(problems.some((p) => p.includes('at 768px'))).toBe(true)
      expect(problems.some((p) => p.includes('at 1280px'))).toBe(false)
    })

    it('uses the later matching rule for the columns', () => {
      const good = `
        .row { display: grid; column-gap: var(--space-md); grid-template-columns: ${FIVE_COLUMNS}; }
        @media (max-width: 1279.98px) { .row { grid-template-columns: minmax(0, 1fr) auto; } }`
      expect(checkGrids(good).problems).toEqual([])
    })

    it('does not check a grid template where the element is no longer a grid', () => {
      const good = `
        .bar { display: grid; column-gap: var(--space-xs); grid-template-columns: minmax(0, 1fr) auto; }
        @media (min-width: 640px) {
          .bar { display: flex; grid-template-columns: 20rem 20rem minmax(0, 1fr); }
        }`
      expect(checkGrids(good).problems).toEqual([])
    })

    it('keeps the title floor after a wide minimum has taken its room', () => {
      const bad = `
        .row { display: grid; column-gap: var(--space-md); grid-template-columns: minmax(0, 1fr) minmax(56rem, 1fr); }`
      const { problems } = checkGrids(bad)
      expect(problems.some((p) => p.includes('at 1024px') && p.includes('floor'))).toBe(true)
    })
  })

  it('keeps a readable title column in every multi-column grid of /forecast', () => {
    expect(checkGrids(read('forecast.css')).problems).toEqual([])
  })

  // At a large root font the month's name and figures must go to more lines,
  // never be cut or drawn over each other: no columns, no single line, no clip.
  it('lets a month heading reflow as the text grows, at every width', () => {
    const rules = parseRules(read('forecast.css'))
    const heading = rules.filter((r) => /\.forecast-month-(heading|name|figure|count)\b/.test(r.selector))
    for (const { selector, decls } of heading) {
      for (const property of ['grid-template-columns', 'grid-column', 'width', 'height', 'max-height']) {
        expect(decls.has(property), `${selector} ${property}`).toBe(false)
      }
      expect(decls.get('white-space') ?? '', selector).not.toBe('nowrap')
      expect(decls.get('flex-wrap') ?? '', selector).not.toBe('nowrap')
      expect(decls.get('overflow') ?? '', selector).not.toBe('hidden')
    }
    for (const selector of ['.forecast-month-heading', '.forecast-month-figure']) {
      for (const viewport of VIEWPORTS) {
        expect(cascade(rules, selector, viewport).display, `${selector} at ${viewport}px`).toBe('flex')
      }
      const base = heading.find((r) => r.selector === selector)
      expect(base?.decls.get('flex-wrap'), selector).toBe('wrap')
    }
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
