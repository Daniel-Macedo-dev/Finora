/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * jsdom has no layout, so what keeps a merchant's name with no space from
 * widening the page is asserted on the rules that do it.
 */

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'wishlist.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

const rule = (selector: string) =>
  source.match(new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('the verdict with a very long name', () => {
  it('breaks the name anywhere', () => {
    expect(rule('\\.wishlist-verdict')).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('keeps both sentences inside the verdict', () => {
    const sentences = rule('\\.wishlist-verdict-best,\\s*\\.wishlist-verdict-target')
    expect(sentences).toMatch(/max-width:\s*100%/)
    expect(sentences).toMatch(/min-width:\s*0/)
  })
})

describe('the other sentences that carry a name', () => {
  it.each([
    ['the analysis explanation', '\\.analysis-explanation'],
    ['the refusals', '\\.wishlist-item-page \\.field-error'],
    ['the warnings', '\\.analysis-warnings li'],
  ])('breaks a long name anywhere in %s', (_, selector) => {
    expect(rule(selector)).toMatch(/overflow-wrap:\s*anywhere/)
  })
})
