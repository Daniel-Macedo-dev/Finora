/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Vitest hands back an empty string for `.css?raw`, so the sources are read from disk.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')

const files: Array<[string, string]> = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(css|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path))
  .map((path): [string, string] => [path, readFileSync(join(srcDir, path), 'utf8')])

const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8')

function themeBlock(theme: 'light' | 'dark'): string {
  const match = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(indexCss)
  if (!match) throw new Error(`index.css has no ${theme} theme block`)
  return match[1]
}

const REQUIRED_TOKENS = ['accent', 'border-subtle', 'danger-ink', 'surface-subtle', 'control-border']

describe('shared CSS foundation', () => {
  it.each(['light', 'dark'] as const)('defines the shared tokens as hex literals in the %s theme', (theme) => {
    const block = themeBlock(theme)
    for (const token of REQUIRED_TOKENS) {
      expect(block, `--${token} in ${theme}`).toMatch(new RegExp(`--${token}:\\s*#[0-9a-fA-F]{6}\\b`))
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

// --- Direction A, "Caderno" (docs/design/DESIGN.md) ---------------------------------

function tokensOf(theme: 'light' | 'dark'): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const match of themeBlock(theme).matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[match[1]] = match[2].toLowerCase()
  }
  return tokens
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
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

describe('Caderno tokens', () => {
  const expected = {
    light: {
      '--bg-page': '#f1f4f2',
      '--bg-surface': '#ffffff',
      '--bg-subtle': '#e8eeea',
      '--bg-inset': '#dfe7e2',
      '--ink-primary': '#0f1b15',
      '--ink-secondary': '#3c4a42',
      '--ink-muted': '#4f5e55',
      '--border': '#d3dcd6',
      '--control-border': '#76867d',
      '--brand': '#0b5d49',
      '--brand-soft': '#d9eee6',
      '--brand-ink': '#0b5d49',
      '--positive': '#09663a',
      '--negative': '#b3261e',
      '--warning': '#855000',
      '--info': '#1d5c88',
      '--focus-ring': '#0b5d49',
      '--chart-income': '#0b7a5b',
      '--chart-expense': '#c2410c',
      '--chart-grid': '#dfe7e2',
    },
    dark: {
      '--bg-page': '#0d1411',
      '--bg-surface': '#141d19',
      '--bg-subtle': '#1b2621',
      '--bg-inset': '#243029',
      '--ink-primary': '#eaf1ed',
      '--ink-secondary': '#b4c1b9',
      '--ink-muted': '#97a69d',
      '--border': '#26332d',
      '--control-border': '#70827a',
      '--brand': '#5ad3a9',
      '--brand-soft': '#173a2e',
      '--brand-ink': '#7fe0be',
      '--positive': '#62d68c',
      '--negative': '#ff8f86',
      '--warning': '#f0b44d',
      '--info': '#80bde8',
      '--focus-ring': '#7fe0be',
      '--chart-income': '#4cc79c',
      '--chart-expense': '#ff9a6b',
      '--chart-grid': '#26332d',
    },
  } as const

  it.each(['light', 'dark'] as const)('matches DESIGN.md exactly in the %s theme', (theme) => {
    expect(tokensOf(theme)).toMatchObject(expected[theme])
  })

  it.each(['light', 'dark'] as const)('keeps the contrast pairs it introduces in the %s theme', (theme) => {
    const t = tokensOf(theme)
    // Text: 4.5:1 on every fill it can sit on.
    for (const fill of ['--bg-surface', '--bg-page', '--bg-subtle', '--bg-inset']) {
      expect(contrast(t['--ink-muted'], t[fill]), `ink-muted on ${fill}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t['--ink-primary'], t[fill]), `ink-primary on ${fill}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const status of ['positive', 'negative', 'warning', 'info']) {
      expect(contrast(t[`--${status}`], t[`--${status}-soft`]), `${status} on its soft fill`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t[`--${status}`], t['--bg-surface']), `${status} on surface`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(t['--brand-ink'], t['--brand-soft'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--ink-inverse'], t['--brand'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--ink-inverse'], t['--brand-strong'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--ink-inverse'], t['--negative'])).toBeGreaterThanOrEqual(4.5)
    // Controls, focus ring and chart series: 3:1.
    for (const fill of ['--bg-surface', '--bg-page', '--bg-subtle', '--bg-inset']) {
      expect(contrast(t['--control-border'], t[fill]), `control-border on ${fill}`).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(t['--focus-ring'], t['--bg-surface'])).toBeGreaterThanOrEqual(3)
    for (const series of ['chart-income', 'chart-expense', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-other']) {
      expect(contrast(t[`--${series}`], t['--bg-surface']), series).toBeGreaterThanOrEqual(3)
    }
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
      '--radius-sm: 8px',
      '--radius-md: 12px',
      '--radius-lg: 20px',
      '--radius-full: 999px',
      '--ease: cubic-bezier(0.22, 0.8, 0.26, 1)',
      '--dur-hover: 160ms',
      '--dur-press: 120ms',
      '--dur-sheet: 240ms',
      '--dur-enter: 600ms',
    ]) {
      expect(indexCss, token).toContain(token)
    }
    const flat = (theme: 'light' | 'dark') => themeBlock(theme).replace(/\s+/g, ' ')
    expect(flat('light')).toContain(
      '--shadow-raised: 0 1px 1px rgba(15, 27, 21, 0.04), 0 2px 6px rgba(15, 27, 21, 0.05), 0 12px 28px -8px rgba(15, 27, 21, 0.1);',
    )
    expect(flat('dark')).toContain(
      '--shadow-raised: 0 1px 0 rgba(255, 255, 255, 0.03) inset, 0 10px 30px -10px rgba(0, 0, 0, 0.6);',
    )
    expect(flat('light')).toContain('--backdrop: rgba(10, 18, 14, 0.5)')
  })
})

describe('Caderno type', () => {
  it('self-hosts the display serif and preloads it', () => {
    expect(indexCss).toMatch(/@font-face\s*\{[^}]*Source Serif 4[^}]*SourceSerif4Variable-Roman\.woff2[^}]*font-weight:\s*200 900[^}]*font-display:\s*swap/)
    expect(indexCss).toContain("'Source Serif 4', 'Iowan Old Style', Georgia, serif")
    const html = readFileSync(join(srcDir, '..', 'index.html'), 'utf8')
    expect(html).toMatch(/<link[^>]*rel="preload"[^>]*as="font"[^>]*type="font\/woff2"[^>]*crossorigin/s)
    expect(html).toContain('/fonts/SourceSerif4Variable-Roman.woff2')
  })

  it('defines the tiers with fluid display and wrapping rules', () => {
    expect(indexCss).toContain('--fs-display: clamp(2.75rem,')
    expect(indexCss).toContain('5.25rem)')
    for (const tier of ['display', 'headline', 'title', 'figure', 'body-lg', 'body-md', 'label', 'caption']) {
      expect(indexCss, tier).toContain(`.t-${tier}`)
    }
    expect(indexCss).toMatch(/h1,\s*h2,\s*h3,\s*h4\s*\{[^}]*text-wrap:\s*balance/)
    expect(indexCss).toMatch(/\bp\s*\{[^}]*text-wrap:\s*pretty/)
    expect(indexCss).toMatch(/\.money\s*\{[^}]*lining-nums tabular-nums[^}]*white-space:\s*nowrap/)
  })
})

describe('Caderno discipline in the shared CSS', () => {
  it.each(SHARED_CSS)('%s uses tokens, not raw colours, radii, shadows or font sizes', (_path, text) => {
    const body = withoutTokensAndComments(text)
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

  it('makes controls 48px with one 2px focus ring and 44px targets', () => {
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

  it('lets a long sheet scroll with a cue instead of clipping its last item', () => {
    const dialog = readFileSync(join(srcDir, 'components', 'Dialog.css'), 'utf8')
    expect(dialog).toMatch(/overscroll-behavior:\s*contain/)
    expect(dialog).toMatch(/max-height:\s*calc\(100dvh/)
    expect(dialog).toContain('var(--scroll-cue)')
  })
})
