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
