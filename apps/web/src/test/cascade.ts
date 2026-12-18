/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * A small stand-in for the cascade, so a test can ask which colour a rendered
 * element ends up with without a browser: jsdom does not resolve `var()` nor
 * inherit custom colours. It reads the real stylesheets from disk, matches each
 * rule's selector against the element (`Element.matches`, so descendant and
 * compound selectors work), lets the more specific rule win (the later one on a
 * tie) and walks up the ancestors while the colour is unset or `inherit`.
 *
 * It models one property, `color`, on purpose: the claim under test is "this
 * amount shows the danger colour", and it returns the declared value
 * (`var(--negative)`), not a computed rgb.
 */

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')

export interface ColourRule {
  selector: string
  value: string
  order: number
}

/** The `color` declarations of the stylesheets at these `src`-relative paths, in order. */
export function colourRules(...paths: string[]): ColourRule[] {
  const rules: ColourRule[] = []
  let order = 0
  for (const path of paths) {
    const css = readFileSync(join(srcDir, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const head = match[1].trim()
      if (head.startsWith('@') || head.includes('::')) continue
      const colour = /(?:^|[;\s])color\s*:\s*([^;]+?)\s*(?:;|$)/.exec(match[2])
      if (!colour) continue
      for (const selector of head.split(',')) {
        rules.push({ selector: selector.trim(), value: colour[1], order: order++ })
      }
    }
  }
  return rules
}

/** Specificity as one number: ids, then classes, attributes and pseudo-classes, then types. */
function specificity(selector: string): number {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+(\([^)]*\))?/g) ?? []).length
  const types = (selector.replace(/\.[\w-]+|#[\w-]+|\[[^\]]+\]|:[\w-]+(\([^)]*\))?/g, ' ').match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return ids * 10_000 + classes * 100 + types
}

function matches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/**
 * The colour an element shows: the winning declared value on the element itself,
 * else its parent's, and so on. `undefined` when nothing in the sheets sets one.
 */
export function colourOf(element: Element, rules: ColourRule[]): string | undefined {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const hits = rules
      .filter((rule) => matches(node, rule.selector))
      .sort((a, b) => specificity(a.selector) - specificity(b.selector) || a.order - b.order)
    const winner = hits[hits.length - 1]
    if (winner && winner.value !== 'inherit') return winner.value
  }
  return undefined
}
