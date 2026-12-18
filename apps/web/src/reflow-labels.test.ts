/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Reflow table cells print their column name through `content: attr(data-label)`. Screen
// readers read that generated text and then the column header too, so every site must also
// carry the CSS alt-text form (`... / ''`). The plain declaration goes first because Firefox
// below 128 and Safari below 17.4 drop the alt form and then keep the plain one.

const srcDir = dirname(fileURLToPath(import.meta.url))

// Files that still announce the label twice on purpose, keyed by path under src/.
const EXEMPT: Record<string, string> = {
  // Owned by running card t_3c2e1e45 (P4r-c). Remove this entry when that card merges.
  'features/legacy-conversions/legacy-conversions.css': 'owned by card t_3c2e1e45 (P4r-c)',
  // The cells of these tables expose no explicit table, row or cell roles (the markup leans on
  // display:grid/block on table elements, which can drop the header association), so the label
  // must stay announced there. Needs role markup like AnalysisPanel/ConflictComparison, as a
  // follow-up. Remove each entry when its markup is fixed.
  'index.css': 'cells have no explicit table roles; markup follow-up',
  'features/credit-cards/credit-cards.css': 'cells have no explicit table roles; markup follow-up',
  'features/forecast/forecast.css': 'cells have no explicit table roles; markup follow-up',
}

function cssFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...cssFiles(full))
    else if (entry.name.endsWith('.css')) found.push(full)
  }
  return found
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Plain `content: attr(data-label)...;` declarations that have no alt-text twin right after.
function unpairedPlainDeclarations(css: string): string[] {
  const unpaired: string[] = []
  const declaration = /content:\s*attr\(data-label\)([^;]*);/g
  for (const match of css.matchAll(declaration)) {
    const suffix = match[1].trim()
    if (/\/\s*(''|"")$/.test(suffix)) continue // alt-text form
    const rest = css.slice((match.index ?? 0) + match[0].length)
    const twin = new RegExp(
      `^\\s*content:\\s*attr\\(data-label\\)\\s*${suffix ? `${escapeRegExp(suffix)}\\s*` : ''}\\/\\s*(''|"")\\s*;`,
    )
    if (!twin.test(rest)) unpaired.push(match[0])
  }
  return unpaired
}

const files = cssFiles(srcDir).map((full) => ({
  path: relative(srcDir, full).split(sep).join('/'),
  css: readFileSync(full, 'utf8').replace(/\r\n/g, '\n'),
}))

describe('reflow table labels', () => {
  it('finds the stylesheets it is meant to scan', () => {
    expect(files.some((file) => file.path === 'features/wishlist/AnalysisPanel.css')).toBe(true)
  })

  it('gives every generated data-label an empty alt text after its plain fallback', () => {
    const offenders = files
      .filter((file) => !(file.path in EXEMPT))
      .flatMap((file) => unpairedPlainDeclarations(file.css).map((line) => `${file.path}: ${line}`))
    expect(offenders).toEqual([])
  })

  it('lists only exemptions that still hold an unpaired plain declaration', () => {
    const stale = Object.keys(EXEMPT).filter((path) => {
      const file = files.find((candidate) => candidate.path === path)
      return !file || unpairedPlainDeclarations(file.css).length === 0
    })
    expect(stale).toEqual([])
  })
})
