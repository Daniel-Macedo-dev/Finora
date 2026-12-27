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
describe('a table cell whose name has a very long word', () => {
  it('may break it anywhere, so the column does not grow with it', () => {
    expect(rule('td\\.si-long-word')).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('states a narrow column, since Chrome would still widen it for the text', () => {
    expect(rule('td\\.si-long-word')).toMatch(/width:\s*5rem/)
  })

  it('is marked from 15 characters without a space', () => {
    expect(longWordClass('K'.repeat(15))).toBe('si-long-word')
    expect(longWordClass(`Conta ${'C'.repeat(100)}`)).toBe('si-long-word')
  })

  // Words under the limit still add up: two such columns push the actions away.
  it('is marked from 41 characters in total, however short its words', () => {
    const fourteen = Array(4).fill('M'.repeat(14)).join(' ')
    expect(longWordClass(fourteen)).toBe('si-long-word')
    expect(longWordClass(`${'Conta '.repeat(6)}Lazer`)).toBe('si-long-word')
  })

  it('leaves a 40-character name of short words alone', () => {
    const forty = `${'Conta '.repeat(6)}Casa`
    expect(forty).toHaveLength(40)
    expect(longWordClass(forty)).toBeUndefined()
  })

  it('leaves ordinary names with no class at all', () => {
    expect(longWordClass('Entretenimento')).toBeUndefined()
    expect(longWordClass('Conta corrente Banco Aurora')).toBeUndefined()
    expect(longWordClass(null)).toBeUndefined()
  })
})
