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
