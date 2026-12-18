/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * jsdom has no layout, so what keeps the sticky footer of the dialogs inside a
 * 390px screen is asserted on the rule that does it.
 */

// Comments carry no braces, so left in they would be read as part of the next selector.
const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'wishlist.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** The rules inside the `@media (<query>)` blocks, all of them joined (the file has several). */
function mediaBody(query: string): string {
  const bodies: string[] = []
  let from = 0
  for (;;) {
    const start = source.indexOf(`@media (${query})`, from)
    if (start === -1) break
    const open = source.indexOf('{', start)
    let depth = 0
    let index = open
    for (; index < source.length; index += 1) {
      if (source[index] === '{') depth += 1
      if (source[index] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    bodies.push(source.slice(open + 1, index))
    from = index
  }
  return bodies.join('\n')
}

const rule = (block: string, selector: string) =>
  [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1].trim() === selector)?.[2] ?? ''

describe('the sticky footer of the wishlist dialogs on a phone', () => {
  const phone = mediaBody('max-width: 479.98px')
  const footer = rule(phone, '.wishlist-form-foot .form-footer')
  const button = rule(phone, '.wishlist-form-foot .form-footer .btn')

  it('has a rule for the phone width', () => {
    expect(footer).not.toBe('')
    expect(button).not.toBe('')
  })

  it('stacks the buttons, the main one on top, instead of squeezing them in one row', () => {
    expect(footer).toMatch(/flex-direction:\s*column-reverse/)
    expect(footer).not.toMatch(/flex-wrap:\s*nowrap/)
  })

  it('lets a long label wrap inside its button and stay inside the screen', () => {
    expect(button).toMatch(/white-space:\s*normal/)
    expect(button).toMatch(/overflow-wrap:\s*anywhere/)
    expect(button).toMatch(/max-width:\s*100%/)
    expect(button).toMatch(/min-width:\s*0/)
    expect(button).not.toMatch(/flex:\s*1 1 0/)
  })

  it('keeps every button a 44px target', () => {
    expect(button).toMatch(/min-height:\s*var\(--target-min\)/)
  })
})
