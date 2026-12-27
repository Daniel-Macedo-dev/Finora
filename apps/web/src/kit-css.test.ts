/// <reference types="node" />
// @vitest-environment node
// The kit sheet is compiled here as the build compiles it: the same compiler and
// the same scanner, over the files its own @source lines name.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Scanner } from '@tailwindcss/oxide'
import { compile } from 'tailwindcss'
import { beforeAll, describe, expect, it } from 'vitest'
import { inLegacyLayer, LAYER_ORDER } from '../vite.layer.ts'

const src = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(src, '..', 'package.json'))
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const sheet = () => read(join(src, 'kit.css'))

const PACKAGE_SHEETS: Record<string, () => string> = {
  'tailwindcss/theme.css': () => require.resolve('tailwindcss/theme.css'),
  'tailwindcss/utilities.css': () => require.resolve('tailwindcss/utilities.css'),
  'tw-animate-css': () => join(src, '..', 'node_modules', 'tw-animate-css', 'dist', 'tw-animate.css'),
}

async function compileKit() {
  const compiler = await compile(sheet(), {
    base: src,
    loadStylesheet: async (id, base) => {
      const path = PACKAGE_SHEETS[id]?.() ?? join(base, id)
      return { path, base: dirname(path), content: read(path) }
    },
  })
  const scanner = new Scanner({ sources: compiler.sources })
  const candidates = scanner.scan()
  return {
    root: compiler.root,
    files: scanner.files.map((file) => relative(src, file).replace(/\\/g, '/')),
    css: compiler.build([...candidates, 'dark:hidden']),
  }
}

/** The body of the rule whose head is exactly `.name`, braces balanced. */
function utility(css: string, name: string): string {
  const escaped = name.replace(/[^\w-]/g, (char) => `\\${char}`)
  const start = css.indexOf(`.${escaped} {`)
  if (start === -1) throw new Error(`no utility .${name}`)
  let depth = 0
  for (let index = css.indexOf('{', start); index < css.length; index++) {
    if (css[index] === '{') depth++
    if (css[index] === '}' && --depth === 0) return css.slice(start, index + 1)
  }
  throw new Error(`.${name} does not close`)
}

/** Every class a selector of the compiled sheet names. */
function selectorClasses(css: string): Set<string> {
  const found = new Set<string>()
  for (const [, head] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
    if (head.trim().startsWith('@')) continue
    for (const [, name] of head.matchAll(/\.((?:\\.|[A-Za-z_-])(?:\\.|[\w-])*)/g)) {
      found.add(name.replace(/\\(.)/g, '$1'))
    }
  }
  return found
}

/** The class names a component's `className` attributes can carry. */
function classNamesIn(source: string): string[] {
  const names: string[] = []
  for (const match of source.matchAll(/className=(["{])/g)) {
    const start = match.index + match[0].length
    if (match[1] === '"') {
      names.push(...source.slice(start, source.indexOf('"', start)).split(/\s+/))
      continue
    }
    let depth = 1
    let end = start
    for (; end < source.length && depth > 0; end++) {
      if (source[end] === '{') depth++
      if (source[end] === '}') depth--
    }
    for (const [, , text] of source.slice(start, end - 1).matchAll(/(['"`])((?:(?!\1).)*)\1/g)) {
      names.push(...text.split(/\s+/))
    }
  }
  return names.filter(Boolean)
}

describe('the kit sheet', () => {
  let kit: Awaited<ReturnType<typeof compileKit>>

  beforeAll(async () => {
    kit = await compileKit()
  })

  it('never imports preflight nor the whole of Tailwind', () => {
    const imports = [...sheet().matchAll(/@import\s+['"]([^'"]+)['"]/g)].map((match) => match[1])
    expect(imports).toContain('tailwindcss/utilities.css')
    for (const path of imports) {
      expect(path).not.toMatch(/preflight/)
      expect(path).not.toMatch(/^tailwindcss(\/index(\.css)?)?$/)
    }
  })

  it('keeps the layer order, the app sheets below the components and the utilities', () => {
    expect(LAYER_ORDER).toBe('@layer theme, base, legacy, components, utilities;')
    expect(sheet()).toContain(LAYER_ORDER)
    expect(sheet().indexOf(LAYER_ORDER)).toBeLessThan(sheet().indexOf('@import'))
  })

  it('generates utilities only from the files of the Extrato, never from every source file', () => {
    expect(kit.root).toBe('none')
    expect(kit.files.length).toBeGreaterThan(5)
    for (const file of kit.files) {
      expect(file).toMatch(/^(components\/ui\/|features\/transactions\/)/)
      expect(file).not.toMatch(/\.test\.|TransactionForm|TransactionDialog/)
    }
  })

  it('has no utility that a class of another page would match', () => {
    const utilities = selectorClasses(kit.css)
    expect(utilities.has('text-sm')).toBe(true)
    const others = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map((path) => path.replace(/\\/g, '/'))
      .filter((path) => path.endsWith('.tsx') && !/\.test\./.test(path) && !kit.files.includes(path))
    expect(others.length).toBeGreaterThan(50)
    const clashes = others.flatMap((path) =>
      classNamesIn(read(join(src, path)))
        .filter((name) => utilities.has(name))
        .map((name) => `${path}: ${name}`),
    )
    expect(clashes).toEqual([])
  })

  it('gives the kit its own type and corners, whatever Finora names the same way', () => {
    expect(utility(kit.css, 'text-sm')).toMatch(/font-size:\s*0\.875rem/)
    expect(utility(kit.css, 'text-xs')).toMatch(/font-size:\s*0\.75rem/)
    expect(utility(kit.css, 'rounded-lg')).toMatch(/border-radius:\s*0\.625rem/)
    expect(utility(kit.css, 'rounded-md')).toMatch(/border-radius:\s*0\.5rem/)
    expect(utility(kit.css, 'rounded-xl')).toMatch(/border-radius:\s*0\.875rem/)
    // Nothing of Finora's is declared again, for this page or another.
    expect(kit.css).not.toMatch(/(^|[\s;{])--(accent|border|chart-[\w-]+|text-(xs|sm|lg|xl)|radius-(xs|sm|md|lg|xl))\s*:/)
  })

  // Every kit colour is a var() of a token both themes set, so it follows the
  // theme while the page is open; `dark:` follows the same attribute.
  it('follows a theme switched with the page open', () => {
    const index = read(join(src, 'index.css'))
    const colours = [...sheet().matchAll(/--color-[\w-]+:\s*([^;]+);/g)].map((match) => match[1].trim())
    expect(colours.length).toBeGreaterThan(12)
    for (const value of colours) {
      const token = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
      expect(token, value).toBeDefined()
      for (const theme of ['light', 'dark']) {
        const block = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(index)![1]
        expect(block, `${token} in ${theme}`).toContain(`${token}:`)
      }
    }
    expect(utility(kit.css, 'bg-primary')).toContain('var(--cta-bg)')
    expect(utility(kit.css, 'text-primary-foreground')).toContain('var(--cta-ink)')
    expect(utility(kit.css, 'border-input')).toContain('var(--control-border)')
    expect(kit.css).toContain(".dark\\:hidden:where(:root[data-theme='dark'], :root[data-theme='dark'] *)")
    // No rule waits for the system's scheme nor for a `.dark` class of the kit.
    expect(kit.css).not.toMatch(/prefers-color-scheme|\.dark(?![\w\\-])/)
  })
})

describe('the step that layers the app sheets', () => {
  it('puts an app sheet in the legacy layer, after the order', () => {
    const wrapped = inLegacyLayer('h1 { margin: 0; }', 'C:\\app\\src\\index.css')!
    expect(wrapped.startsWith(`${LAYER_ORDER}\n@layer legacy {`)).toBe(true)
    expect(wrapped).toContain('h1 { margin: 0; }')
    expect(inLegacyLayer('a {}', '/app/src/features/goals/goals.css?used')).not.toBeNull()
  })

  it('leaves the kit sheets, scripts and raw reads alone', () => {
    for (const id of [
      '/app/src/kit.css',
      '/app/src/kit-shared.css',
      '/app/src/main.tsx',
      '/app/src/index.css?raw',
      '/app/src/index.css?url',
    ]) {
      expect(inLegacyLayer('x', id), id).toBeNull()
    }
  })

  it('is part of the build', () => {
    expect(read(join(src, '..', 'vite.config.ts'))).toContain('legacyCssLayer()')
  })
})
