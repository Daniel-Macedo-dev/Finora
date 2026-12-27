/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { contrast } from '../test/color'
import { cssRules, declaredValue, splitTopLevel } from './cascadeForTests'
import Dialog from './Dialog'

// Vitest hands back an empty string for `.css?raw`, so the sources are read from disk.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')

const files: Array<[string, string]> = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(css|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path))
  .map((path): [string, string] => [path, readFileSync(join(srcDir, path), 'utf8')])

const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8')
const designMd = readFileSync(join(srcDir, '..', '..', '..', 'docs', 'design', 'DESIGN.md'), 'utf8').replace(/\r\n/g, '\n')

function themeBlock(theme: 'light' | 'dark'): string {
  const match = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(indexCss)
  if (!match) throw new Error(`index.css has no ${theme} theme block`)
  return match[1]
}

const REQUIRED_TOKENS = ['accent', 'border-subtle', 'danger-ink', 'surface-subtle', 'control-border']

describe('shared CSS foundation', () => {
  // The light theme is written in OKLCH and the dark one in hex; a role may also
  // be an alias of another role (`--surface-subtle: var(--bg-subtle)`).
  it.each(['light', 'dark'] as const)('defines the shared tokens with a colour value in the %s theme', (theme) => {
    const block = themeBlock(theme)
    for (const token of REQUIRED_TOKENS) {
      expect(block, `--${token} in ${theme}`).toMatch(
        new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{6}|oklch\\([^)]+\\)|var\\(--[a-z-]+\\))\\s*;`),
      )
    }
  })

  it('leaves no var(--token) without a declaration', () => {
    const declared = new Set<string>()
    for (const [, text] of files) {
      for (const match of text.matchAll(/(--[a-z0-9-]+)\s*:/gi)) declared.add(match[1])
    }
    const undefinedUses: string[] = []
    for (const [path, text] of files) {
      for (const match of text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)) {
        const [, name, fallback] = match
        // A var() that carries a fallback is deliberate; only bare uses count.
        if (!declared.has(name) && !fallback) undefinedUses.push(`${path}: ${name}`)
      }
    }
    expect(undefinedUses).toEqual([])
  })

  it('ships the reflow table primitive', () => {
    expect(indexCss).toContain('table.data.reflow')
    expect(indexCss).toContain('td[data-label]')
    expect(indexCss).toMatch(/td\.num/)
  })
})

// --- The design tokens (docs/design/DESIGN.md) --------------------------------------

const COLOUR_TOKEN = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6}|oklch\([^)]*\))\s*;/g

function colourTokensIn(block: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const match of block.matchAll(COLOUR_TOKEN)) tokens[match[1]] = normalize(match[2])
  return tokens
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function rootBlock(): string {
  const match = /^:root\s*\{([\s\S]*?)\n\}/m.exec(indexCss)
  if (!match) throw new Error('index.css has no :root block')
  return match[1]
}

/** The colour tokens a theme resolves to: the shared :root ones, then the theme's own. */
function tokensOf(theme: 'light' | 'dark'): Record<string, string> {
  return { ...colourTokensIn(rootBlock()), ...colourTokensIn(themeBlock(theme)) }
}

/** A map of `key: "value"` or `key: value` lines under one top-level key of the DESIGN.md front matter. */
function designSection(name: string): Record<string, string> {
  const front = /^---\n([\s\S]*?)\n---/.exec(designMd)
  if (!front) throw new Error('DESIGN.md has no front matter')
  const section = new RegExp(`^${name}:\\n((?:[ ]{2}.*\\n?)+)`, 'm').exec(front[1] + '\n')
  if (!section) throw new Error(`DESIGN.md has no "${name}" section`)
  const entries: Record<string, string> = {}
  for (const line of section[1].split('\n')) {
    const entry = /^ {2}([a-z0-9-]+):\s*"?([^"]*?)"?\s*$/.exec(line)
    if (entry) entries[entry[1]] = normalize(entry[2])
  }
  return entries
}

/** Each typography tier of DESIGN.md with its font size. */
function designTypography(): Record<string, string> {
  const front = /^---\n([\s\S]*?)\n---/.exec(designMd)![1]
  const block = /^typography:\n((?:[ ]{2}.*\n?)+)/m.exec(front + '\n')![1]
  const sizes: Record<string, string> = {}
  let tier = ''
  for (const line of block.split('\n')) {
    const head = /^ {2}([a-z0-9-]+):\s*$/.exec(line)
    if (head) tier = head[1]
    const size = /^ {4}fontSize:\s*(\S+)/.exec(line)
    if (size && tier) sizes[tier] = size[1]
  }
  return sizes
}

/** A colour value for a role, following an alias such as `--surface-subtle: var(--bg-subtle)`. */
function colourOf(theme: 'light' | 'dark', role: string): string {
  const tokens = tokensOf(theme)
  const value = tokens[`--${role}`]
  if (value) return value
  const alias = new RegExp(`--${role}:\\s*var\\((--[a-z0-9-]+)\\)`).exec(`${rootBlock()}\n${themeBlock(theme)}`)
  if (alias && tokens[alias[1]]) return tokens[alias[1]]
  throw new Error(`--${role} has no colour in the ${theme} theme`)
}

/** Source text with comments, the token blocks and every no-preference media block removed. */
function withoutTokensAndComments(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^:root(\[data-theme='(?:light|dark)'\])?\s*\{[\s\S]*?\n\}/gm, '')
}

function withoutNoPreferenceBlocks(css: string): string {
  const marker = '@media (prefers-reduced-motion: no-preference)'
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (let start = rest.indexOf(marker); start !== -1; start = rest.indexOf(marker)) {
    let depth = 0
    let end = rest.indexOf('{', start)
    for (; end < rest.length; end++) {
      if (rest[end] === '{') depth++
      if (rest[end] === '}' && --depth === 0) break
    }
    rest = rest.slice(0, start) + rest.slice(end + 1)
  }
  return rest
}

const SHARED_CSS = files.filter(
  ([path]) =>
    /\.css$/.test(path) &&
    (path === 'index.css' ||
      (/^components[\\/]/.test(path) && !/(AppShell|PageHeader)\.css$/.test(path))),
)

describe('design tokens', () => {
  // The doc and the sheet are one contract: every colour token the sheet sets is
  // listed in DESIGN.md with the same value, and the doc lists nothing the sheet
  // does not set.
  it.each([
    ['light', 'colors'],
    ['dark', 'colorsDark'],
  ] as const)('matches DESIGN.md exactly in the %s theme', (theme, section) => {
    const documented = designSection(section)
    const shipped = theme === 'light' ? tokensOf('light') : colourTokensIn(themeBlock('dark'))
    const asDoc = Object.fromEntries(Object.entries(shipped).map(([name, value]) => [name.slice(2), value]))
    expect(Object.keys(documented).length).toBeGreaterThan(30)
    expect(documented).toEqual(asDoc)
  })

  it('keeps the parchment, the brass and the graphite as the documented roles', () => {
    const light = tokensOf('light')
    expect(light['--brand']).toBe('oklch(0.755 0.145 82)')
    expect(light['--parchment']).toBeDefined()
    expect(light['--cta-bg']).toBe(light['--ink-primary'])
    // The brass is the same datum in both themes; the dark theme only moves the text brass.
    expect(tokensOf('dark')['--brand']).toBe(light['--brand'])
    expect(tokensOf('dark')['--brand-ink']).not.toBe(light['--brand-ink'])
  })

  it.each(['light', 'dark'] as const)('keeps the contrast pairs it introduces in the %s theme', (theme) => {
    const c = (role: string) => colourOf(theme, role)
    const fills = ['bg-surface', 'bg-page', 'bg-subtle', 'bg-inset']
    // Text: 4.5:1 on every fill it can sit on.
    for (const fill of fills) {
      for (const ink of ['ink-primary', 'ink-secondary', 'ink-muted']) {
        expect(contrast(c(ink), c(fill)), `${ink} on ${fill}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const ink of ['ink-primary', 'ink-secondary', 'ink-muted']) {
      expect(contrast(c(ink), c('parchment')), `${ink} on parchment`).toBeGreaterThanOrEqual(4.5)
    }
    for (const status of ['positive', 'negative', 'warning', 'info']) {
      expect(contrast(c(status), c(`${status}-soft`)), `${status} on its soft fill`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c(status), c('bg-surface')), `${status} on surface`).toBeGreaterThanOrEqual(4.5)
    }
    // The brass as text (brand-ink), and the text that sits on the brass fill.
    expect(contrast(c('brand-ink'), c('brand-soft'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c('brand-ink'), c('bg-surface'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c('brand-on'), c('brand'))).toBeGreaterThanOrEqual(4.5)
    // The graphite call to action, and ink on a solid negative fill. The danger
    // button is `negative` on `negative-soft`, covered with the status pairs above.
    expect(contrast(c('cta-ink'), c('cta-bg'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c('cta-ink'), c('cta-bg-hover'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c('ink-inverse'), c('negative'))).toBeGreaterThanOrEqual(4.5)
    // Controls, the focus ring and the series that carry data: 3:1.
    for (const fill of fills) {
      expect(contrast(c('control-border'), c(fill)), `control-border on ${fill}`).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(c('focus-ring'), c('bg-surface'))).toBeGreaterThanOrEqual(3)
    expect(contrast(c('focus-ring'), c('bg-page'))).toBeGreaterThanOrEqual(3)
    for (const series of ['chart-income', 'chart-expense', 'chart-2', 'chart-3', 'chart-4']) {
      expect(contrast(c(series), c('bg-surface')), series).toBeGreaterThanOrEqual(3)
    }
  })

  // The category marks are drawn beside a printed name or value, but they still
  // keep 3:1 against the card and the page: no mark is allowed to fade.
  it.each(['light', 'dark'] as const)('keeps every chart and category mark at 3:1 in the %s theme', (theme) => {
    const marks = [
      'chart-1',
      'chart-2',
      'chart-3',
      'chart-4',
      'chart-5',
      'chart-other',
      ...Array.from({ length: 12 }, (_, index) => `cat-${index + 1}`),
    ]
    for (const mark of marks) {
      for (const fill of ['bg-surface', 'bg-page']) {
        expect(contrast(colourOf(theme, mark), colourOf(theme, fill)), `${mark} on ${fill}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  // The brass chart-1 is a hue of its own; the greys after it fade one after another.
  it('keeps the grey chart marks in their order of dominance in the dark theme', () => {
    const onSurface = ['chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-other'].map((role) =>
      contrast(colourOf('dark', role), colourOf('dark', 'bg-surface')),
    )
    expect(onSurface).toEqual([...onSurface].sort((a, b) => b - a))
  })

  it.each(['light', 'dark'] as const)('keeps the new pairs of the refined tokens in the %s theme', (theme) => {
    const c = (role: string) => colourOf(theme, role)
    // Every pill tone on its soft fill, on the card and on the page: 4.5:1.
    for (const tone of ['positive', 'negative', 'warning', 'info']) {
      for (const ground of [`${tone}-soft`, 'bg-surface', 'bg-page']) {
        expect(contrast(c(tone), c(ground)), `${tone} on ${ground}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrast(c('ink-secondary'), c('bg-inset')), 'neutral pill').toBeGreaterThanOrEqual(4.5)
    // The tray of a moment holds the same inks.
    for (const ink of ['ink-primary', 'ink-secondary', 'ink-muted']) {
      expect(contrast(c(ink), c('surface-parchment')), `${ink} on the tray`).toBeGreaterThanOrEqual(4.5)
    }
    // The brass of a hero call to action's icon on the graphite button: 3:1.
    expect(contrast(c('cta-icon'), c('cta-bg'))).toBeGreaterThanOrEqual(3)
    // The invalid field's border is its focus indicator on the card and the page.
    expect(contrast(c('negative'), c('bg-surface'))).toBeGreaterThanOrEqual(3)
    expect(contrast(c('negative'), c('bg-page'))).toBeGreaterThanOrEqual(3)
  })

  it('declares the spacing, radius, elevation and motion tokens', () => {
    for (const token of [
      '--space-xs: 0.25rem',
      '--space-sm: 0.5rem',
      '--space-md: 1rem',
      '--space-lg: 1.5rem',
      '--space-xl: 2rem',
      '--space-xxl: 3rem',
      '--space-section: 4rem',
      '--radius-xs: 4px',
      '--radius-sm: 6px',
      '--radius-md: 10px',
      '--radius-lg: 14px',
      '--radius-xl: 14px',
      '--radius-full: 999px',
      '--ease: cubic-bezier(0.22, 1, 0.36, 1)',
      '--ease-settle: cubic-bezier(0.34, 1.32, 0.64, 1)',
      '--dur-tap: 90ms',
      '--dur-fast: 140ms',
      '--dur-enter: 240ms',
      '--dur-stroke: 420ms',
      '--control-height: 32px',
      '--row-height: 40px',
      '--page-max-width: 1600px',
      '--page-line: 1080px',
    ]) {
      expect(indexCss, token).toContain(token)
    }
    const flat = (theme: 'light' | 'dark') => themeBlock(theme).replace(/\s+/g, ' ')
    // Depth is one soft shadow on a floating layer in the light theme and none in the dark one.
    expect(flat('light')).toContain('--shadow-raised: 0 2px 8px oklch(0.2 0.01 80 / 0.06);')
    expect(flat('light')).toContain('--shadow-overlay: 0 16px 40px oklch(0.2 0.01 80 / 0.14);')
    expect(flat('dark')).toContain('--shadow-raised: none;')
    expect(flat('dark')).toContain('--shadow-overlay: 0 16px 40px rgba(0, 0, 0, 0.5);')
    expect(flat('light')).toContain('--backdrop: oklch(0.2 0.01 80 / 0.4)')
    expect(flat('dark')).toContain('--backdrop: rgba(0, 0, 0, 0.55)')
  })

  it('matches the radii and the spacing of DESIGN.md', () => {
    const radii = designSection('rounded')
    expect(Object.keys(radii).length).toBeGreaterThanOrEqual(5)
    for (const [name, value] of Object.entries(radii)) {
      expect(indexCss, `--radius-${name}`).toContain(`--radius-${name}: ${value};`)
    }
    const spacing = designSection('spacing')
    expect(Object.keys(spacing).length).toBeGreaterThanOrEqual(7)
    for (const [name, value] of Object.entries(spacing)) {
      const rem = parseFloat(value) / 16
      expect(indexCss, `--space-${name}`).toContain(`--space-${name}: ${rem}rem;`)
    }
  })
})

describe('type', () => {
  it('self-hosts DM Sans, with Inter as the fallback and no serif left', () => {
    expect(indexCss).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*'DM Sans'[^}]*DMSans\.ttf[^}]*font-weight:\s*100 1000[^}]*font-display:\s*swap/,
    )
    expect(existsSync(join(srcDir, 'assets', 'fonts', 'dm-sans', 'DMSans.ttf'))).toBe(true)
    expect(indexCss).toContain("--font-sans: 'DM Sans', 'Inter Variable'")
    // The serif role still resolves, to the sans, so older sheets keep working.
    expect(indexCss).toContain('--font-serif: var(--font-sans);')
    const html = readFileSync(join(srcDir, '..', 'index.html'), 'utf8')
    expect(html).not.toMatch(/rel="preload"[^>]*as="font"/)
    for (const [path, text] of files) {
      expect(text, path).not.toMatch(/Source Serif|Iowan Old Style/)
    }
  })

  it('defines the tiers, the weights and the wrapping rules', () => {
    for (const tier of ['display', 'headline', 'title', 'figure', 'body-lg', 'body-md', 'label', 'caption']) {
      expect(indexCss, tier).toContain(`.t-${tier}`)
      expect(indexCss, tier).toContain(`--fs-${tier}:`)
    }
    expect(indexCss).toMatch(/h1,\s*h2,\s*h3,\s*h4\s*\{[^}]*text-wrap:\s*balance/)
    expect(indexCss).toMatch(/\bp\s*\{[^}]*text-wrap:\s*pretty/)
    expect(indexCss).toMatch(/\.money\s*\{[^}]*lining-nums tabular-nums[^}]*white-space:\s*nowrap/)
    // The display tier is the one place the integer, the prefix and the cents take three sizes.
    expect(indexCss).toMatch(/\.money-hero\s*\{[^}]*font-size:\s*var\(--fs-hero\)/)
    expect(indexCss).toMatch(/\.money-hero \.money-prefix,[^{]*\{[^}]*font-size:\s*max\(var\(--fs-tick\),\s*0\.55em\)/)
    expect(indexCss).toMatch(/\.money-hero \.money-dec,[^{]*\{[^}]*font-size:\s*max\(var\(--fs-tick\),\s*0\.62em\)/)
  })

  it('sizes the inline tier of an amount with a 12px floor and keeps the tones on the integer by inheritance', () => {
    expect(indexCss).toMatch(/\.money-prefix\s*\{[^}]*font-size:\s*max\(var\(--fs-tick\),\s*0\.88em\)/)
    expect(indexCss).toMatch(/\.money-sym,\s*\.money-dec\s*\{[^}]*color:\s*var\(--ink-secondary\)/)
    expect(indexCss).toMatch(/\.money-dec\s*\{[^}]*font-size:\s*max\(var\(--fs-tick\),\s*0\.92em\)/)
    expect(indexCss).toContain('--fs-tick: 0.75rem')
    // The sign and the integer only inherit; the old per-tone sign and integer rules are gone.
    expect(indexCss).toMatch(/\.money-sign,\s*\.money-int\s*\{\s*color:\s*inherit;\s*\}/)
    expect(indexCss).not.toMatch(/\.money\[data-tone='(positive|negative)'\] \.money-(sign|int)/)
    expect(indexCss).toMatch(/color-mix\(in oklch,\s*currentcolor 78%,\s*var\(--ink-muted\)\)/)
  })

  it('has no font size under 12px in the shared sheets', () => {
    for (const [path, text] of SHARED_CSS) {
      const body = withoutTokensAndComments(text)
      for (const match of body.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)) {
        const px = Number(match[1]) * (match[2] === 'rem' ? 16 : 1)
        expect(px, `${path}: ${match[0]}`).toBeGreaterThanOrEqual(12)
      }
    }
    for (const token of ['fs-caption', 'fs-tick', 'fs-label']) {
      const match = new RegExp(`--${token}:\\s*([\\d.]+)rem`).exec(indexCss)!
      expect(Number(match[1]) * 16, token).toBeGreaterThanOrEqual(12)
    }
  })

  it('lists the same tiers and sizes as DESIGN.md', () => {
    const sizes = designTypography()
    expect(Object.keys(sizes).sort()).toEqual(
      ['body-lg', 'body-md', 'caption', 'display', 'figure', 'headline', 'hero', 'label', 'title'].sort(),
    )
    for (const [tier, size] of Object.entries(sizes)) {
      expect(indexCss, `--fs-${tier}`).toMatch(new RegExp(`:root\\s*\\{[\\s\\S]*?--fs-${tier}:\\s*${size.replace('.', '\\.')};`))
    }
  })

  it.each(SHARED_CSS)('%s never sets a 700 weight, italics or capitals', (_path, text) => {
    const body = withoutTokensAndComments(text)
    expect(body).not.toMatch(/font-weight:\s*(700|800|900|bold)/)
    expect(body).not.toMatch(/font-style:\s*italic/)
    expect(body).not.toMatch(/text-transform:\s*uppercase/)
  })
})

describe('discipline in the shared CSS', () => {
  // The few raw sizes there are, each with its reason: a 16px field keeps a phone
  // from zooming in on focus, and the wordmark is set by hand, not by a tier.
  const RAW_FONT_SIZES: Record<string, string[]> = {
    'index.css': ['font-size: 1rem;'],
    'components/signature.css': ['font-size: 1.125rem;', 'font-size: 1.0625rem;'],
  }

  it.each(SHARED_CSS)('%s uses tokens, not raw colours, radii, shadows or font sizes', (path, text) => {
    let body = withoutTokensAndComments(text)
    for (const allowed of RAW_FONT_SIZES[path.replace(/\\/g, '/')] ?? []) {
      expect(body, `${allowed} is expected in ${path}`).toContain(allowed)
      body = body.replace(allowed, '')
    }
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(body).not.toMatch(/rgba?\(/)
    expect(body).not.toMatch(/border-radius:\s*[\d.]+px/)
    expect(body).not.toMatch(/font-size:\s*[\d.]+(px|rem)/)
    expect(body).not.toMatch(/box-shadow:[^;]*\d(px)?\s+[^;]*rgba/)
  })

  it.each(SHARED_CSS)('%s keeps every transition and animation inside prefers-reduced-motion: no-preference', (_path, text) => {
    const outside = withoutNoPreferenceBlocks(text)
    expect(outside).not.toMatch(/(^|[\s;{])transition\s*:/)
    expect(outside).not.toMatch(/(^|[\s;{])animation\s*:/)
  })

  it('keeps the global reduced-motion rule', () => {
    expect(indexCss).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.01ms !important/)
    expect(indexCss).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition-duration:\s*0\.01ms !important/)
  })

  it('makes controls 32px with one 2px focus ring and 32px targets', () => {
    expect(indexCss).toMatch(/\.btn\s*\{[^}]*white-space:\s*nowrap[^}]*min-height:\s*var\(--control-height\)/)
    expect(indexCss).toMatch(/\.input,\s*\.select,\s*\.textarea\s*\{[^}]*min-height:\s*var\(--control-height\)/)
    expect(indexCss).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus-ring\);\s*outline-offset:\s*2px/)
    expect(indexCss).toMatch(/--check-hit:\s*calc\(\(var\(--target-min\) - var\(--check-box\)\) \/ 2\)/)
    expect(indexCss).toContain('--check-box: 16px')
    expect(indexCss).toContain('--target-min: 32px')
    // The radio dot shrinks with the 16px box.
    expect(indexCss).toContain('radial-gradient(circle at center, var(--brand-on) 0 3px, transparent 3.5px)')
  })

  it('keeps cards flat unless they opt in to elevation', () => {
    expect(indexCss).toMatch(/\.card\s*\{[^}]*box-shadow:\s*var\(--shadow-card\)/)
    expect(themeBlock('light')).toContain('--shadow-card: none')
    expect(themeBlock('dark')).toContain('--shadow-card: none')
    expect(indexCss).toMatch(/\.card-raised\s*\{[^}]*box-shadow:\s*var\(--shadow-raised\)/)
  })

  it('reflows tables into a two-column grid whose value column never clips', () => {
    const reflow = indexCss.slice(indexCss.indexOf('@media (max-width: 639.98px)'))
    expect(reflow).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/)
    expect(reflow).toMatch(/td\.num,\s*table\.data\.reflow tbody tr td\[data-numeric\]\s*\{[^}]*white-space:\s*nowrap/)
    expect(indexCss).toMatch(/table\.data th\s*\{[^}]*position:\s*sticky/)
    expect(indexCss).toMatch(/table\.data tbody tr\s*\{[^}]*height:\s*var\(--row-height\)/)
  })

  it('leaves display off the table.data td rule so pages can hide optional columns', () => {
    const rule = indexCss.match(/table\.data td\s*\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    expect(rule![1]).not.toMatch(/display\s*:/)
  })

  it('lets a long sheet scroll on its own instead of clipping its last item', () => {
    const dialog = readFileSync(join(srcDir, 'components', 'Dialog.css'), 'utf8')
    expect(dialog).toMatch(/overflow-y:\s*auto/)
    expect(dialog).toMatch(/overscroll-behavior:\s*contain/)
    expect(dialog).toMatch(/max-height:\s*calc\(100dvh/)
    // The kit's frame is centred at every width.
    expect(dialog).toMatch(/\.dialog \{[^}]*margin:\s*auto;/)
  })
})

describe('the refined shared components', () => {
  const dialogCss = readFileSync(join(srcDir, 'components', 'Dialog.css'), 'utf8')
  const signatureCss = readFileSync(join(srcDir, 'components', 'signature.css'), 'utf8')
  const rule = (css: string, selector: string) => {
    const start = css.indexOf(`${selector} {`)
    if (start === -1) throw new Error(`no rule for ${selector}`)
    return css.slice(start, css.indexOf('}', start))
  }

  it('draws the crest of a moment as a flush bar inside a clipped box, never as a border', () => {
    const moment = rule(indexCss, '[data-moment]')
    expect(moment).toContain('overflow: hidden')
    expect(moment).toContain('background: var(--surface-parchment)')
    expect(moment).not.toMatch(/border/)
    const crest = rule(indexCss, '[data-moment]::before')
    expect(crest).toContain('height: 3px')
    expect(crest).toContain('background: var(--brand)')
    expect(crest).not.toMatch(/border/)
    // The base card carries no stub and no ruler.
    expect(indexCss).not.toMatch(/\.card[^{]*::(before|after)/)
  })

  it('keeps the parchment surface the same colour as the tray token in both themes', () => {
    expect(tokensOf('light')['--surface-parchment']).toBe(tokensOf('light')['--parchment'])
    expect(tokensOf('dark')['--surface-parchment']).toBe(tokensOf('dark')['--parchment'])
  })

  it('makes a pill borderless, round, soft and padded 3px 10px, one tone at a time', () => {
    const badge = rule(indexCss, '.badge')
    expect(badge).toContain('border: 0')
    expect(badge).toContain('border-radius: var(--radius-full)')
    expect(badge).toContain('padding: 3px 10px')
    expect(rule(indexCss, '.badge::before')).toMatch(/width: 6px;\s*height: 6px/)
    for (const tone of ['positive', 'negative', 'warning', 'info']) {
      const text = rule(indexCss, `.badge-${tone}`)
      expect(text).toContain(`background: var(--${tone}-soft)`)
      expect(text).toContain(`color: var(--${tone})`)
    }
  })

  it('gives the dialog a target-sized borderless close button, a scroll lock and a divided footer', () => {
    // The kit's 32px ghost icon button: as large as the app's least target.
    const source = readFileSync(join(srcDir, 'components', 'Dialog.tsx'), 'utf8')
    expect(source).toMatch(/variant="ghost"\s+size="icon"\s+className="absolute top-2 right-2"/)
    expect(indexCss).toMatch(/--target-min:\s*32px/)
    expect(rule(dialogCss, 'body:has(dialog.dialog[open])')).toContain('overflow: hidden')
    expect(rule(dialogCss, '.dialog .form-footer')).toContain('border-top: 1px solid var(--border)')
  })

  // A dialog names records: a long name with no spaces has to break, not push
  // the dialog sideways. jsdom lays nothing out, so the classes are read.
  describe('a long name in a dialog', () => {
    const partOf = (selector: string, frame: { narrow?: boolean; wide?: boolean } = {}) => {
      const props = { open: true, title: 'Excluir', onClose: () => {}, children: 'Excluir?', ...frame }
      const view = render(createElement(Dialog, props))
      const part = view.container.querySelector(selector)!
      view.unmount()
      return part
    }

    // `anywhere`, not `break-word`: only it lets a grid or flex child shrink.
    it.each([{}, { wide: true }, { narrow: true }])('wraps in the body of the dialog %o', (frame) => {
      expect(partOf('.dialog-body', frame)).toHaveClass('wrap-anywhere')
    })

    it('leaves the words of buttons, labels and table columns whole while they fit', () => {
      expect(partOf('.dialog-body')).toHaveClass('[&_:is(button,label,legend,table)]:wrap-break-word')
    })

    it('wraps in the title, on lines apart, and keeps a title of one line where it was', () => {
      // 1.375 of 16px is 22px; the two empty boxes give the 6px back.
      expect(partOf('h2')).toHaveClass(
        'wrap-break-word',
        'leading-snug',
        'before:block',
        'before:-mb-[3px]',
        'after:block',
        'after:-mt-[3px]',
      )
      expect(partOf('h2')).not.toHaveClass('leading-none')
    })
  })

  it('focuses an invalid field with one border and one soft halo, not two outlines', () => {
    const invalid = rule(indexCss, ".textarea[aria-invalid='true']")
    expect(invalid).toContain('border: 1.5px solid var(--negative)')
    const focus = indexCss.slice(indexCss.indexOf(".input[aria-invalid='true']:focus-visible"))
    const focusRule = focus.slice(0, focus.indexOf('}'))
    expect(focusRule).toContain('box-shadow: 0 0 0 3px var(--negative-halo)')
    expect(focusRule).toContain('outline: 2px solid transparent')
    expect(tokensOf('light')['--negative-halo']).toBe('oklch(0.495 0.175 26 / 0.18)')
  })

  it('lights the graphite button from the top instead of pinching a coloured border', () => {
    expect(rule(indexCss, '.btn-primary')).toContain('box-shadow: inset 0 1px 0 var(--cta-highlight)')
    expect(tokensOf('light')['--cta-highlight']).toBe('oklch(0.996 0.002 82 / 0.14)')
    expect(indexCss).toMatch(/\[data-moment\] \.btn-primary > svg,\s*\.btn-primary\[data-hero\] > svg\s*\{\s*color:\s*var\(--cta-icon\)/)
  })

  it('defines the two solid-core sizes of the datum', () => {
    expect(rule(signatureCss, '.marco.marco-core')).toMatch(/width: 26px;\s*height: 26px/)
    expect(rule(signatureCss, '.marco.marco-core .marco-ring')).toMatch(/width: 16px;\s*height: 16px;\s*border: 1\.5px solid var\(--ink-primary\)/)
    expect(rule(signatureCss, '.marco.marco-core .marco-ring::after')).toMatch(/width: 8px;\s*height: 8px/)
    expect(rule(signatureCss, '.marco.marco-core.marco-sm')).toMatch(/width: 16px;\s*height: 16px/)
    expect(rule(signatureCss, '.marco.marco-core.marco-sm .marco-ring')).toMatch(/width: 10px;\s*height: 10px;\s*border-width: 1\.25px/)
    expect(rule(signatureCss, '.marco.marco-core.marco-sm .marco-ring::after')).toMatch(/width: 5px;\s*height: 5px/)
  })

  describe('the alert item', () => {
    const alertCss = readFileSync(join(srcDir, 'components', 'AlertItem.css'), 'utf8')
    const TONE_RULES = [
      ['negative', 'negative'],
      ['warning', 'warning'],
      ['positive', 'positive'],
      ['info', 'info'],
      ['neutral', 'border-strong'],
    ] as const

    it.each(TONE_RULES)('draws the %s rule in var(--%s)', (tone, token) => {
      expect(rule(alertCss, `.alert-item[data-tone='${tone}']`)).toContain(`--alert-tone: var(--${token})`)
    })

    it('is the plain surface with a 2px flush bar, no tinted fill and no brass', () => {
      const item = rule(alertCss, '.alert-item')
      expect(item).toContain('background: var(--bg-surface)')
      expect(item).toContain('overflow: hidden')
      expect(item).not.toMatch(/border-(top|left)/)
      const bar = rule(alertCss, '.alert-item::before')
      expect(bar).toContain('width: 2px')
      expect(bar).toContain('background: var(--alert-tone)')
      expect(alertCss).not.toMatch(/--brand|gradient|-soft/)
      // The tone colours the rule only, never the text or the fill.
      expect(alertCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/(^|[;{\s])(color|background):\s*var\(--(negative|warning|positive|info)/)
    })

    it.each(['light', 'dark'] as const)('keeps its text and its rules readable on the surface in the %s theme', (theme) => {
      const surface = colourOf(theme, 'bg-surface')
      for (const ink of ['ink-primary', 'ink-secondary']) {
        expect(contrast(colourOf(theme, ink), surface), `${ink} on the surface`).toBeGreaterThanOrEqual(4.5)
      }
      for (const [, token] of TONE_RULES) {
        expect(contrast(colourOf(theme, token), surface), `${token} rule on the surface`).toBeGreaterThanOrEqual(3)
      }
    })
  })

  describe('the segmented control', () => {
    const segmentedCss = readFileSync(join(srcDir, 'components', 'Segmented.css'), 'utf8')

    it('takes the chosen option look from the kit: no coloured bottom border, brass or rule of its own', () => {
      // Clearing a shadow is the one thing said about it: the kit's ring, in high contrast.
      const cleared = /box-shadow:\s*none(\s*!important)?\s*;/g
      expect(segmentedCss.replace(cleared, '')).not.toMatch(/border-bottom|inset|--brand|box-shadow|transition/)
    })

    it('keeps the shared focus ring: nothing removes or replaces the outline', () => {
      expect(segmentedCss).not.toMatch(/outline/)
    })

    it('scopes every rule to the component, apart from a page sheet with the same class names', () => {
      const bare = segmentedCss.replace(/\/\*[\s\S]*?\*\//g, '')
      const selectors = [...bare.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((match) => match[1].trim().split(','))
      expect(selectors.length).toBeGreaterThanOrEqual(2)
      for (const selector of selectors) {
        expect(selector.replace(/^[^{]*@media[^{]*\{/, '').trim()).toMatch(/^\.kit-segmented\b/)
      }
    })
  })

  // A shadow token may be `none` in one theme, and `none` inside a list drops the
  // whole declaration: such a token is only ever used alone.
  it('never lists a shadow token that can be none beside another shadow', () => {
    const sheets = files.filter(([path]) => path === 'index.css' || /^components[\\/].*\.css$/.test(path))
    const declarations = sheets.flatMap(([path]) =>
      cssRules(path, []).concat(cssRules(path, ['(forced-colors: active)'])).flatMap((r) =>
        r.declarations.map(([name, value]) => ({ path, name, value })),
      ),
    )
    const canBeNone = new Set<string>()
    let before = -1
    while (before !== canBeNone.size) {
      before = canBeNone.size
      for (const { name, value } of declarations) {
        const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value)
        if (name.startsWith('--') && (value === 'none' || (alias && canBeNone.has(alias[1])))) canBeNone.add(name)
      }
    }
    expect([...canBeNone]).toEqual(expect.arrayContaining(['--shadow-raised', '--elev-raised', '--shadow-card']))
    const broken = declarations.filter(({ name, value }) => {
      if (!/^(box-shadow|text-shadow|--.*(shadow|elev).*)$/.test(name)) return false
      const layers = splitTopLevel(value, ',')
      return layers.length > 1 && layers.some((layer) => [...canBeNone].some((token) => layer.includes(`var(${token})`)))
    })
    expect(broken).toEqual([])
  })

  // The display tier recedes its prefix and cents, but never under the 12px floor.
  it('keeps the 12px floor on every size given to a prefix or to the cents', () => {
    const sized = cssRules('index.css').flatMap((r) =>
      r.selectors
        .filter((selector) => /\.money-(prefix|dec)$/.test(selector))
        .flatMap((selector) =>
          r.declarations.filter(([name]) => name === 'font-size').map(([, value]) => ({ selector, value })),
        ),
    )
    expect(sized.length).toBeGreaterThanOrEqual(6)
    for (const { selector, value } of sized) {
      expect(value, selector).toMatch(/^max\(var\(--fs-tick\), 0\.\d+em\)$/)
    }
  })

  // The sign only inherits and the symbol has an ink of its own, so neither the
  // doc nor the sheet may say the prefix is one colour.
  it('does not claim in DESIGN.md or index.css that the sign and the symbol share a colour', () => {
    const money = designMd.slice(designMd.indexOf('### Valor monetário'), designMd.indexOf('## Layout'))
    expect(money).toContain('o sinal herda a cor do valor e o símbolo recua')
    expect(money).not.toMatch(/partilham tamanho, cor/)
    expect(indexCss).not.toMatch(/share a size, a colour/)
  })

  it('states in DESIGN.md that a muted line keeps the symbol and cents in its own ink', () => {
    const money = designMd.slice(designMd.indexOf('### Valor monetário'), designMd.indexOf('## Layout'))
    expect(money).toContain('Numa linha apagada')
  })

  describe('the footer of a form in a dialog', () => {
    const DIVIDER = '1px solid var(--border)'
    const SHARED = { margin: 'var(--space-md)', padding: 'var(--space-md)', border: DIVIDER }
    // One row per page sheet that styles `.form-footer`: its wrapper in the sheet, then what must win.
    const CASES: Array<[string, string, string, Partial<typeof SHARED>]> = [
      ['a plain footer', '<form>@</form>', 'index.css', SHARED],
      [
        'the commitment sheet',
        '<div class="commitment-sheet"><form>@</form></div>',
        'features/commitments/commitments.css',
        { padding: 'var(--space-md)', border: DIVIDER },
      ],
      [
        'the exchange rate import',
        '<div class="fx-import">@</div>',
        'features/exchange-rates/exchange-rates.css',
        // Its divider is the page's shadow, so no second line from the shared rule.
        { padding: 'var(--space-sm)', border: '0' },
      ],
      [
        'the wishlist foot',
        '<form class="wishlist-form"><div class="wishlist-form-foot">@</div></form>',
        'features/wishlist/wishlist.css',
        { border: '0' },
      ],
      ['the card forms', '<form class="cc-form">@</form>', 'features/credit-cards/credit-cards.css', SHARED],
      [
        'the offline edit dialog',
        '<p class="sync-note"></p><form>@</form>',
        'features/offline-sync/offline-sync.css',
        SHARED,
      ],
      ['the vault deletion', '<div>@</div>', 'offline/vault-deletion.css', SHARED],
    ]

    it.each(CASES)('leaves %s as intended in both stylesheet orders', (_name, wrapper, sheet, expected) => {
      const host = document.createElement('div')
      host.innerHTML = `<dialog class="dialog" open><div class="dialog-body">${wrapper.replace(
        '@',
        '<div class="form-footer vault-risk-footer"></div>',
      )}</div></dialog>`
      const footer = host.querySelector('.form-footer')!
      for (const order of [
        ['components/Dialog.css', sheet],
        [sheet, 'components/Dialog.css'],
      ]) {
        const rules = ['index.css', ...order].flatMap((path) => cssRules(path))
        expect(
          {
            margin: declaredValue(footer, 'margin-top', rules),
            padding: declaredValue(footer, 'padding-top', rules),
            border: declaredValue(footer, 'border-top', rules),
          },
          order.join(' then '),
        ).toEqual({ margin: undefined, padding: undefined, border: undefined, ...expected })
      }
    })

    // The legacy conversion wizards name their footer themselves.
    it('divides and pads the legacy conversion footer in both stylesheet orders, under its own margin', () => {
      const host = document.createElement('div')
      host.innerHTML = '<dialog class="dialog" open><div class="dialog-body"><div class="lc-wizard-footer"></div></div></dialog>'
      const footer = host.querySelector('.lc-wizard-footer')!
      const sheet = 'features/legacy-conversions/legacy-conversions.css'
      const rulesOf = (order: string[]) => ['index.css', ...order].flatMap((path) => cssRules(path))
      const appOrder = ['components/Dialog.css', sheet]
      for (const order of [appOrder, [sheet, 'components/Dialog.css']]) {
        const rules = rulesOf(order)
        expect(
          { padding: declaredValue(footer, 'padding-top', rules), border: declaredValue(footer, 'border-top', rules) },
          order.join(' then '),
        ).toEqual({ padding: 'var(--space-md)', border: DIVIDER })
      }
      // The page's 24px and the shared 16px weigh the same, so the later sheet
      // wins: the page's comes with its lazy chunk, after Dialog.css.
      expect(declaredValue(footer, 'margin-top', rulesOf(appOrder))).toBe('var(--space-lg)')
    })
  })

  describe('the sizes of the kit', () => {
    const rules = cssRules('index.css')
    const element = (html: string) => {
      const host = document.createElement('div')
      host.innerHTML = html
      return host.firstElementChild!
    }
    const value = (html: string, property: string) => declaredValue(element(html), property, rules)

    it('pads a button 10px with a 6px gap and 14/20 medium text', () => {
      const button = rule(indexCss, '\n.btn')
      expect(button).toContain('padding: 0 0.625rem;')
      expect(button).toContain('gap: 0.375rem;')
      expect(button).toContain('font-size: var(--fs-body-md);')
      expect(button).toContain('line-height: 1.25rem;')
      expect(button).toContain('font-weight: 500;')
    })

    it('draws a secondary button with the card hairline', () => {
      expect(value('<button class="btn btn-secondary"></button>', 'border-color')).toBe('var(--border)')
    })

    it('gives a ghost button no border, and a subtle fill while its menu is open', () => {
      const ghost = '<button class="btn btn-ghost"></button>'
      expect(value(ghost, 'border-color')).toBe('transparent')
      expect(value(ghost, 'background')).toBe('transparent')
      expect(value('<button class="btn btn-ghost" data-state="open"></button>', 'background')).toBe('var(--bg-subtle)')
      expect(indexCss).toMatch(/\.btn-ghost:hover[^{]*\{\s*background:\s*var\(--bg-subtle\)/)
    })

    it('writes the danger button in the error ink on its soft fill', () => {
      const danger = '<button class="btn btn-danger"></button>'
      expect(value(danger, 'color')).toBe('var(--negative)')
      expect(value(danger, 'background')).toBe('var(--negative-soft)')
      expect(value(danger, 'border-color')).toBe('transparent')
    })

    it('pads fields 10px and lets a textarea be 64px', () => {
      expect(rule(indexCss, '.textarea')).toContain('padding: 0 0.625rem;')
      // The last one: the first belongs to the rule shared with .input and .select.
      const textarea = indexCss.slice(indexCss.lastIndexOf('\n.textarea {'))
      const own = textarea.slice(0, textarea.indexOf('}'))
      expect(own).toContain('min-height: 4rem;')
      expect(own).toContain('padding-block: var(--space-sm);')
    })

    it('leaves 8px under a label and 20px between fields', () => {
      expect(value('<div class="field"></div>', 'gap')).toBe('var(--space-sm)')
      expect(value('<div class="form-grid"></div>', 'gap')).toBe('var(--space-20)')
      expect(value('<div class="form-columns"></div>', 'gap')).toBe('var(--space-20)')
    })

    it('keeps the field border that carries 3:1', () => {
      expect(rule(indexCss, '.textarea')).toContain('border: 1px solid var(--control-border);')
    })

    it('has no control or row literal left in the page sheets', () => {
      const sheets = files.filter(
        ([path]) => path.endsWith('.css') && !/features[\\/]transactions[\\/]|components[\\/]Dialog/.test(path),
      )
      expect(sheets.length).toBeGreaterThan(20)
      for (const [path, text] of sheets) {
        // A figure of 2.75rem is type, and a column of that width is not a control.
        const body = text
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(font-size|grid-template-columns):[^;}]*/g, '')
        expect(body.match(/\b(44px|48px)\b|(?<![\d.])2\.75rem/g), path).toBeNull()
      }
    })

    it('gives the fields and the button of the home entry line the control height', () => {
      const home = readFileSync(join(srcDir, 'features', 'home', 'home.css'), 'utf8')
      expect(home).not.toMatch(/min-height:\s*3rem/)
    })

    const sheet = (...path: string[]) =>
      readFileSync(join(srcDir, ...path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

    it('keeps a table row with a button at the row height', () => {
      expect(rule(indexCss, 'table.data td:has(.btn)')).toContain('padding-block: var(--space-xs);')
    })

    it('leaves the legacy row buttons at the control height', () => {
      expect(rule(sheet('features', 'legacy-conversions', 'legacy-conversions.css'), '.btn.lc-row-action'))
        .not.toContain('min-height')
    })

    it('makes the password toggle a whole control', () => {
      const toggle = rule(sheet('features', 'auth', 'password-input.css'), '.password-toggle')
      expect(toggle).toContain('width: var(--control-height);')
      expect(toggle).toContain('height: var(--control-height);')
      expect(toggle).toContain('background-clip: padding-box;')
    })

    it('lets the payment note start as tall as any textarea', () => {
      expect(sheet('features', 'credit-cards', 'credit-cards.css')).not.toMatch(/\.textarea[^{}]*\{[^}]*min-height/)
    })
  })

  describe('one frame shared with the header', () => {
    const shellCss = readFileSync(join(srcDir, 'components', 'AppShell.css'), 'utf8')
    const WIDE = 'calc(var(--page-max-width) + var(--page-gutter) * 2)'
    const element = (html: string, selector: string) => {
      const host = document.createElement('div')
      host.innerHTML = html
      return host.querySelector(selector)!
    }
    const sheets = (page?: string, media: string[] = []) =>
      ['index.css', 'components/AppShell.css', ...(page ? [page] : [])].flatMap((path) => cssRules(path, media))

    it('gives the header, the banners and the page one width', () => {
      expect(rule(shellCss, '.shell-bar')).toContain(`max-width: ${WIDE};`)
      expect(rule(shellCss, '.app-main')).toContain(`max-width: ${WIDE};`)
      expect(rule(shellCss, '.update-banner')).toContain(
        'max(var(--page-gutter), (100% - var(--page-max-width)) / 2)',
      )
    })

    it('holds a direct child of the page to the reading line, at the left edge, and leaves a dialog alone', () => {
      const html = '<main class="app-main"><header class="page-header"></header><dialog class="dialog"></dialog></main>'
      const rules = sheets()
      expect(declaredValue(element(html, '.page-header'), 'max-width', rules)).toBe('var(--page-line)')
      expect(declaredValue(element(html, '.page-header'), 'margin-inline', rules)).toBeUndefined()
      expect(declaredValue(element(html, 'dialog'), 'max-width', rules)).toBeUndefined()
    })

    const BUDGETS = 'features/budgets/budgets.css'
    const CARDS = 'features/credit-cards/cards-list/cards-list.css'
    const GOALS = 'features/goals/goals.css'
    const WISHLIST = 'features/wishlist/list/chart.css'
    const inMain = (content: string) => `<main class="app-main">${content}</main>`
    const HEADER = '<header class="page-header"></header>'
    const NOTICE = '<div class="offline-context"></div>'
    const widthOf = (html: string, selector: string, sheet: string) =>
      declaredValue(element(html, selector), 'max-width', sheets(sheet))

    it.each([
      ['the budget board', BUDGETS, 'budget-board'],
      ['the card list', CARDS, 'cl-board'],
      ['the goal wall', GOALS, 'goal-wall'],
    ])('spans %s and its header over the whole frame', (_name, sheet, board) => {
      const html = inMain(`${HEADER}<div class="${board}"></div>`)
      expect(widthOf(html, `.${board}`, sheet)).toBe('none')
      // The same width as the board, so the actions end on its right edge.
      expect(widthOf(html, '.page-header', sheet)).toBe('none')
      expect(declaredValue(element(html, '.page-header'), 'margin-inline', sheets(sheet))).toBeUndefined()
    })

    it('spans the wishlist chart and its header over the whole frame', () => {
      const html = inMain(`<div class="wishlist-page">${HEADER}<div class="wishlist-board"></div></div>`)
      expect(widthOf(html, '.wishlist-page', WISHLIST)).toBe('none')
      expect(widthOf(html, '.page-header', WISHLIST)).toBe('none')
    })

    it('keeps one card alone, its header and the offline notice on the reading line', () => {
      const html = inMain(`${NOTICE}${HEADER}<div class="cl-board" data-narrow></div>`)
      for (const selector of ['.cl-board', '.page-header', '.offline-context']) {
        expect(widthOf(html, selector, CARDS), selector).toBe('var(--page-line)')
      }
    })

    it('keeps the header on the line while a page has no wide board', () => {
      const empty = '<div class="state-empty"></div>'
      expect(widthOf(inMain(`${HEADER}${empty}`), '.page-header', BUDGETS)).toBe('var(--page-line)')
      expect(widthOf(inMain(`${HEADER}${empty}`), '.page-header', CARDS)).toBe('var(--page-line)')
      expect(
        widthOf(inMain(`<div class="wishlist-page">${HEADER}${empty}</div>`), '.page-header', WISHLIST),
      ).toBe('var(--page-line)')
    })

    // These two pages were widened whole before, so the notice sat on the
    // board's edges. Budgets and the wishlist held theirs to the column.
    it.each([
      ['the card list', CARDS, 'cl-board'],
      ['the goal wall', GOALS, 'goal-wall'],
    ])('spans the offline notice above %s too', (_name, sheet, board) => {
      expect(widthOf(inMain(`${NOTICE}${HEADER}<div class="${board}"></div>`), '.offline-context', sheet)).toBe('none')
    })

    it('leaves the notes above the budget board on the line', () => {
      const html = inMain(`${NOTICE}${HEADER}<p class="note"></p><div class="budget-board"></div>`)
      expect(widthOf(html, '.offline-context', BUDGETS)).toBe('var(--page-line)')
      expect(widthOf(html, '.note', BUDGETS)).toBe('var(--page-line)')
    })

    it('keeps the rest of the wishlist page on the line', () => {
      const html = '<main class="app-main"><div class="wishlist-page"><div class="wl-toolbar"></div><div class="wishlist-board"></div></div></main>'
      const rules = sheets('features/wishlist/list/chart.css')
      expect(declaredValue(element(html, '.wl-toolbar'), 'max-width', rules)).toBe('var(--page-line)')
      expect(declaredValue(element(html, '.wishlist-board'), 'max-width', rules)).toBeUndefined()
    })

    it.each([
      ['the home', 'features/home/home.css', 'home', 'var(--page-line)'],
      ['the profile', 'features/profile/profile.css', 'profile-page', '46rem'],
    ])('starts %s at the left edge, never centred', (_name, sheet, page, width) => {
      const node = element(`<main class="app-main"><div class="${page}"></div></main>`, `.${page}`)
      const rules = sheets(sheet)
      expect(declaredValue(node, 'max-width', rules)).toBe(width)
      expect(declaredValue(node, 'margin-inline', rules)).toBeUndefined()
    })

    it('lets no page sheet widen the page itself', () => {
      for (const [path] of files.filter(([p]) => p.endsWith('.css') && /^features[\\/]/.test(p))) {
        const widening = cssRules(path.replace(/\\/g, '/'), ['(min-width: 1440px)', '(min-width: 900px)']).filter(
          (r) =>
            r.selectors.some((selector) => /^\.app-main(:has\([^)]*(\([^)]*\))?\))?$/.test(selector)) &&
            r.declarations.some(([name]) => name === 'max-width'),
        )
        expect(widening, path).toEqual([])
      }
    })

    it.each([
      ['legacy conversions', 'features/legacy-conversions/legacy-conversions.css', 'lc-bar', []],
      ['statement import', 'features/statement-imports/statement-imports.css', 'si-bar', ['(min-width: 640px)']],
    ])('holds the foot bar of %s to the left edge and the line of its page', (_name, sheet, bar, media) => {
      const node = element(`<div class="${bar}"><div class="${bar}-inner"></div></div>`, `.${bar}-inner`)
      const rules = sheets(sheet, media)
      expect(declaredValue(node, 'max-width', rules)).toBe('calc(var(--page-line) + var(--page-gutter) * 2)')
      expect(declaredValue(node, 'margin-inline', rules)).toBe(
        'max(0px, (100% - var(--page-max-width)) / 2 - var(--page-gutter)) auto',
      )
    })
  })

  it('declares twelve category tokens in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const tokens = tokensOf(theme)
      for (let n = 1; n <= 12; n++) expect(tokens[`--cat-${n}`], `--cat-${n} in ${theme}`).toBeDefined()
      expect(new Set(Array.from({ length: 12 }, (_, i) => tokens[`--cat-${i + 1}`])).size).toBe(12)
    }
  })
})
