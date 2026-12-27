/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

// Vitest hands back an empty string for `.css?raw`, so the sources are read from disk.
const here = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const statementCss = read(join(here, 'statement-imports.css'))
const indexCss = read(join(here, '..', '..', 'index.css'))

function ruleBody(css: string, selector: string): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const hit = rules.find(([, selectors]) =>
    selectors.split(',').some((s) => s.trim() === selector),
  )
  if (!hit) throw new Error(`no rule for ${selector}`)
  return hit[2]
}

/** The text inside the braces of an at-rule, and where the at-rule starts. */
function atRule(css: string, prelude: string): { body: string; start: number } {
  const start = css.indexOf(`${prelude} {`)
  if (start < 0) throw new Error(`no ${prelude}`)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return { body: css.slice(open + 1, i), start }
  }
  throw new Error(`unclosed ${prelude}`)
}

describe('import rows on a card too narrow for two columns', () => {
  const narrow = () => atRule(statementCss, '@container si-card (max-width: 16rem)')

  it('makes both row cards the queried container', () => {
    expect(statementCss).toMatch(
      /\.si-items,\s*\.si-ledger:has\(> \.si-history\) \{\s*container:\s*si-card \/ inline-size;/,
    )
  })

  it('comes after the row layouts it has to win over', () => {
    // The history switches by the window's width, the items by their box's.
    for (const layout of ['@media (max-width: 1399.98px)', '@container si-items (width < 56rem)']) {
      expect(statementCss).toContain(`${layout} {`)
      expect(narrow().start).toBeGreaterThan(statementCss.lastIndexOf(`${layout} {`))
    }
  })

  it('picks one row or one card per transaction by the width of the box', () => {
    expect(ruleBody(statementCss, '.si-items-box')).toMatch(
      /container:\s*si-items \/ inline-size\s*;/,
    )
    const card = atRule(statementCss, '@container si-items (width < 56rem)').body
    expect(ruleBody(card, '.si-items table.data.reflow tbody tr')).toMatch(/display:\s*grid\s*;/)
    // Wide enough, the page is the only scroll box.
    expect(ruleBody(statementCss, '.table-wrap.sticky.si-items')).toMatch(/max-height:\s*none\s*;/)
    expect(ruleBody(statementCss, '.table-wrap.sticky.si-items')).toMatch(/overflow:\s*visible\s*;/)
  })

  it('stacks the preview row and lets its status badge wrap', () => {
    const { body } = narrow()
    expect(ruleBody(body, '.si-items table.data.reflow tbody tr')).toMatch(
      /flex-direction:\s*column\s*;/,
    )
    expect(ruleBody(body, '.si-ledger .si-status-cell .badge')).toMatch(
      /white-space:\s*normal\s*;/,
    )
  })

  it('gives the history row one column and whole names', () => {
    const { body } = narrow()
    expect(ruleBody(body, '.si-ledger table.data.reflow.si-history tbody tr')).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)\s*;/,
    )
    expect(ruleBody(body, '.si-history-file')).toMatch(/white-space:\s*normal\s*;/)
    expect(ruleBody(body, '.si-history-account')).toMatch(/white-space:\s*normal\s*;/)
  })

  it('gives the history badge inline padding and gap back to the status words', () => {
    const { body } = narrow()
    // A second rule for the selector (the first one only wraps), so match it by content.
    const rule = /\.si-h-status \.badge\s*\{[^}]*/.source
    expect(body).toMatch(new RegExp(`${rule}padding-inline:\\s*var\\(--space-xs\\)\\s*;`))
    expect(body).toMatch(new RegExp(`${rule}gap:\\s*var\\(--space-xs\\)\\s*;`))
    expect(body).toMatch(new RegExp(`${rule}border-radius:\\s*var\\(--radius-md\\)\\s*;`))
  })

  it('keeps room for the chosen category, with the chevron clear of the text', () => {
    const { body, start } = narrow()
    const rule = ruleBody(body, '.select.si-category-select')
    // The end padding holds the 16px chevron and the same space on both its sides.
    expect(rule).toMatch(
      /padding-inline:\s*var\(--space-xs\) calc\(16px \+ 2 \* var\(--space-xs\)\)\s*;/,
    )
    expect(rule).toMatch(/background-position:\s*right var\(--space-xs\) center\s*;/)
    // Same specificity as `.select.si-select`: only the later rule wins.
    expect(start).toBeGreaterThan(statementCss.indexOf('.select.si-select {'))
  })
})

describe('history row waiting for its columns on a phone', () => {
  // The first block of this query is the history one.
  const phone = () => atRule(statementCss, '@media (max-width: 639.98px)').body
  const row = '.si-ledger table.data.reflow.si-history tbody tr:has(> .si-h-progress.is-waiting)'

  it('stacks the badge above the button when they do not fit side by side', () => {
    const body = ruleBody(phone(), row)
    expect(body).toMatch(/display:\s*flex\s*;/)
    expect(body).toMatch(/flex-wrap:\s*wrap\s*;/)
    // Status stays at the start and the button at the end while they share a line.
    expect(body).toMatch(/justify-content:\s*space-between\s*;/)
    expect(body).toMatch(/align-items:\s*flex-end\s*;/)
    // The smallest step: at 400px the two still share the line, as before.
    expect(body).toMatch(/column-gap:\s*var\(--space-xs\)\s*;/)
  })

  it('keeps the file and the account on lines of their own', () => {
    for (const cell of ['td.si-h-file', 'td.si-h-account']) {
      expect(ruleBody(phone(), `${row} ${cell}`)).toMatch(/flex:\s*0 0 100%\s*;/)
    }
  })
})

describe('words and dates at large text', () => {
  const narrow = () => atRule(statementCss, '@container si-block (max-width: 16rem)').body

  it('queries the width of the batch header and of the confirmation', () => {
    expect(statementCss).toMatch(
      /\.si-batch-header,\s*\.si-confirm \{\s*container:\s*si-block \/ inline-size;/,
    )
  })

  it('gives each batch fact the whole line', () => {
    expect(ruleBody(narrow(), '.si-batch-meta')).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)\s*;/,
    )
  })

  it('moves a confirmation value under its term when the two do not fit', () => {
    expect(ruleBody(narrow(), '.si-confirm-summary > div')).toMatch(/flex-wrap:\s*wrap\s*;/)
    // The term wraps first, down to its longest word, so a short value stays beside it.
    const term = ruleBody(narrow(), '.si-confirm-summary dt')
    expect(term).toMatch(/flex:\s*1 1 0%\s*;/)
    expect(term).toMatch(/min-width:\s*min-content\s*;/)
    // Still against the end edge, as when it shares the line.
    expect(ruleBody(narrow(), '.si-confirm-summary dd')).toMatch(/margin-inline-start:\s*auto\s*;/)
  })

  it('gives a raw file row no empty second track', () => {
    const phone = statementCss.slice(statementCss.indexOf('/* ── Phone: every row'))
    expect(ruleBody(phone, '.si-raw-preview table.data.reflow tbody tr')).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)\s*;/,
    )
  })
})

describe('.si-check against the shared .field > label rule', () => {
  afterEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('carries the checkbox label contract under .field > .si-check', () => {
    const body = ruleBody(statementCss, '.field > .si-check')
    expect(body).toMatch(/font-weight:\s*400\s*;/)
    expect(body).toMatch(/min-height:\s*var\(--target-min\)\s*;/)
    expect(body).toMatch(/color:\s*var\(--ink-primary\)\s*;/)
  })

  it('keeps weight and colour on a label that is a direct child of .field', () => {
    const style = document.createElement('style')
    // Both rules verbatim. The feature rule comes first, so only specificity can let it win.
    style.textContent = [
      `.si-check, .field > .si-check {${ruleBody(statementCss, '.field > .si-check')}}`,
      `.field > label {${ruleBody(indexCss, '.field > label')}}`,
    ].join('\n')
    document.head.appendChild(style)
    document.body.innerHTML =
      '<div class="field"><label class="si-check" for="x">Texto</label><input id="x" type="checkbox"></div>'

    const label = document.querySelector('label') as HTMLElement
    expect(getComputedStyle(label).fontWeight).toBe('400')
  })
})
