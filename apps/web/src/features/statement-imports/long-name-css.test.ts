/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { longWordClass } from './long-word'

/**
 * jsdom has no layout, so what keeps a name with no space from widening the
 * import, or pushing a rule's actions away, is asserted on the rules that do it.
 */

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'statement-imports.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every block written for exactly this selector. */
const rule = (selector: string) =>
  [...source.matchAll(new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g'))]
    .map((match) => match[1])
    .join('\n')

describe('an import with very long names', () => {
  it('breaks the account name in the currency sentence', () => {
    expect(rule('\\.si-currency-body')).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('keeps the category control of a row from growing with the name', () => {
    expect(rule('\\.si-items \\.si-category-cell')).toMatch(/max-width:\s*15rem/)
  })

  it('breaks the rule text quoted under the category', () => {
    expect(rule('\\.si-items \\.si-rule-hint')).toMatch(/overflow-wrap:\s*anywhere/)
  })

})

/* A category or account name written straight in a table cell: the rules table,
   and an import row closed for edits. */
describe('a table cell whose name has a long run with nowhere to break', () => {
  it('may break it anywhere, so the column does not grow with it', () => {
    expect(rule('td\\.si-long-word')).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('states a narrow column, since Chrome would still widen it for the text', () => {
    expect(rule('td\\.si-long-word')).toMatch(/width:\s*5rem/)
  })

  it('is marked from 20 characters with no break point', () => {
    expect(longWordClass('a'.repeat(19))).toBeUndefined()
    expect(longWordClass('a'.repeat(20))).toBe('si-long-word')
    expect(longWordClass('K'.repeat(60))).toBe('si-long-word')
    expect(longWordClass('C'.repeat(100))).toBe('si-long-word')
  })

  // Chrome does not break after a slash, so it does not end a run.
  it('is marked across a slash', () => {
    expect(longWordClass('Restaurantes/Lanchonetes')).toBe('si-long-word')
  })

  it.each([
    'Telecomunicações',
    'Eletrodomésticos',
    'Desenvolvimento profissional',
    'Assinaturas de streaming, jogos e aplicativos',
    'Supermercado-Atacadista',
  ])('leaves the ordinary name "%s" with no class at all', (name) => {
    expect(longWordClass(name)).toBeUndefined()
  })

  it('has nothing to mark without a name', () => {
    expect(longWordClass(null)).toBeUndefined()
  })
})
