/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { contrast } from '../test/color'
import { cssRules, declaredValue, splitTopLevel } from './cascadeForTests'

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
    // The graphite call to action and the danger button.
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
      '--radius-xl: 18px',
      '--radius-full: 999px',
      '--ease: cubic-bezier(0.22, 1, 0.36, 1)',
      '--ease-settle: cubic-bezier(0.34, 1.32, 0.64, 1)',
      '--dur-tap: 90ms',
      '--dur-fast: 140ms',
      '--dur-enter: 240ms',
      '--dur-stroke: 420ms',
      '--control-height: 44px',
      '--row-height: 44px',
      '--sidebar-width: 220px',
      '--page-max-width: 1180px',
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

  it('makes controls 44px with one 2px focus ring and 44px targets', () => {
    expect(indexCss).toMatch(/\.btn\s*\{[^}]*white-space:\s*nowrap[^}]*min-height:\s*var\(--control-height\)/)
    expect(indexCss).toMatch(/\.input,\s*\.select,\s*\.textarea\s*\{[^}]*min-height:\s*var\(--control-height\)/)
    expect(indexCss).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus-ring\);\s*outline-offset:\s*2px/)
    expect(indexCss).toMatch(/--check-hit:\s*calc\(\(var\(--target-min\) - var\(--check-box\)\) \/ 2\)/)
    expect(indexCss).toContain('--check-box: 24px')
    expect(indexCss).toContain('--target-min: 44px')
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
    // A bottom sheet below 640px, flush with the screen edge and rounded on top.
    expect(dialog).toMatch(/@media \(max-width: 639\.98px\)[\s\S]*margin:\s*auto 0 0/)
    expect(dialog).toMatch(/border-radius:\s*var\(--radius-xl\) var\(--radius-xl\) 0 0/)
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

  it('gives the dialog a 44px borderless close button, a scroll lock and a divided footer', () => {
    const close = rule(dialogCss, '.dialog-close')
    expect(close).toContain('width: var(--target-min)')
    expect(close).toContain('height: var(--target-min)')
    expect(close).toContain('border: 0')
    expect(dialogCss).toMatch(/\.dialog-close:hover\s*\{[^}]*background:\s*var\(--surface-subtle\)/)
    expect(rule(dialogCss, 'body:has(dialog.dialog[open])')).toContain('overflow: hidden')
    expect(rule(dialogCss, '.dialog .form-footer')).toContain('border-top: 1px solid var(--border)')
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

    it('raises the chosen option without a coloured bottom border or a brass inset', () => {
      const active = rule(segmentedCss, ".segmented-option[aria-pressed='true']")
      expect(active).toContain('background: var(--bg-surface)')
      expect(active).not.toMatch(/border-bottom|inset|--brand/)
      expect(rule(segmentedCss, '.segmented[data-datum]')).toContain('background: var(--bg-subtle)')
      expect(rule(segmentedCss, '.segmented-option')).toContain('min-height: var(--target-min)')
      expect(segmentedCss).not.toMatch(/border-bottom/)
    })

    it('keeps the shared focus ring: nothing removes or replaces the outline', () => {
      expect(segmentedCss).not.toMatch(/outline/)
    })

    it('scopes every rule to the component, apart from a page sheet with the same class names', () => {
      const bare = segmentedCss.replace(/\/\*[\s\S]*?\*\//g, '')
      const selectors = [...bare.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((match) => match[1].trim().split(','))
      expect(selectors.length).toBeGreaterThan(8)
      for (const selector of selectors) {
        expect(selector.trim()).toMatch(/^\.segmented\[data-datum\]/)
      }
    })

    it('draws a calibrated 1px rule and an 8px solid-core brass datum under the options', () => {
      expect(rule(segmentedCss, '.segmented-rule')).toMatch(/height: 1px;[\s\S]*background: var\(--border-rule\)/)
      const core = rule(segmentedCss, '.segmented-datum-core')
      expect(core).toMatch(/width: 8px;\s*height: 8px/)
      expect(core).toContain('background: var(--brand)')
      expect(rule(segmentedCss, '.segmented-datum')).toContain('translateX(calc(var(--segmented-index, 0) * 100%))')
    })

    it('slides the datum only inside the no-preference motion block', () => {
      const block = segmentedCss.slice(segmentedCss.indexOf('@media (prefers-reduced-motion: no-preference)'))
      expect(block).toMatch(/\.segmented-datum\s*\{[^}]*transition:\s*transform/)
      const outside = withoutNoPreferenceBlocks(segmentedCss)
      expect(outside).not.toMatch(/transition/)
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
        'the transaction form',
        '<form class="tx-form">@</form>',
        'features/transactions/transactions.css',
        { padding: 'var(--space-3)', border: DIVIDER },
      ],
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
  })

  it('declares twelve category tokens in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const tokens = tokensOf(theme)
      for (let n = 1; n <= 12; n++) expect(tokens[`--cat-${n}`], `--cat-${n} in ${theme}`).toBeDefined()
      expect(new Set(Array.from({ length: 12 }, (_, i) => tokens[`--cat-${i + 1}`])).size).toBe(12)
    }
  })
})
