/// <reference types="node" />
// Test helper: which declared value of one property wins on a rendered element.
// jsdom resolves neither var() nor media queries, so the sheets are read from
// disk and cascaded here by specificity, then by the order they are listed in.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')

export interface CssRule {
  selectors: string[]
  declarations: Array<[string, string]>
}

/** Splits at `separator`, leaving what is inside parentheses or brackets whole. */
export function splitTopLevel(text: string, separator: ',' | ';' | ' '): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(' || char === '[') depth++
    if (char === ')' || char === ']') depth--
    if (depth === 0 && (separator === ' ' ? /\s/.test(char) : char === separator)) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

/**
 * The style rules of a sheet at a `src`-relative path. The rules of an @media or
 * @container block are kept only when its condition is listed in `media` (a
 * container condition with its name: `cc-host (max-width: 639.98px)`); other
 * at-rules (keyframes, font faces) are left out.
 */
export function cssRules(path: string, media: string[] = []): CssRule[] {
  const css = readFileSync(join(srcDir, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  const read = (block: string) => {
    let depth = 0
    let head = ''
    let body = ''
    for (const char of block) {
      if (char === '{' && depth++ === 0) continue
      if (char === '}' && --depth === 0) {
        const name = head.slice(head.lastIndexOf(';') + 1).trim()
        const conditional = /^@(media|container)\b/.exec(name)
        if (conditional) {
          if (media.includes(name.slice(conditional[0].length).trim())) read(body)
        } else if (!name.startsWith('@')) {
          rules.push({
            selectors: splitTopLevel(name, ','),
            declarations: splitTopLevel(body, ';').map((line): [string, string] => {
              const colon = line.indexOf(':')
              return [line.slice(0, colon).trim(), line.slice(colon + 1).trim().replace(/\s+/g, ' ')]
            }),
          })
        }
        head = ''
        body = ''
        continue
      }
      if (depth === 0) head += char
      else body += char
    }
  }
  read(css)
  return rules
}

type Specificity = [number, number, number]

const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** `:where()` counts nothing; `:not()`, `:is()` and `:has()` count their most specific argument. */
function specificity(selector: string): Specificity {
  const total: Specificity = [0, 0, 0]
  let rest = ''
  for (let index = 0; index < selector.length; ) {
    const functional = /^:(where|not|is|has)\(/.exec(selector.slice(index))
    if (!functional) {
      rest += selector[index++]
      continue
    }
    let end = index + functional[0].length
    for (let depth = 1; depth > 0; end++) {
      if (selector[end] === '(') depth++
      if (selector[end] === ')') depth--
    }
    if (functional[1] !== 'where') {
      const argument = selector.slice(index + functional[0].length, end - 1)
      const highest = splitTopLevel(argument, ',').map(specificity).sort(compare).pop()!
      highest.forEach((count, place) => (total[place] += count))
    }
    index = end
  }
  total[0] += (rest.match(/#[\w-]+/g) ?? []).length
  const classes = /\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+(\([^)]*\))?/g
  total[1] += (rest.match(classes) ?? []).length
  const bare = rest.replace(classes, ' ').replace(/#[\w-]+/g, ' ')
  total[2] += (bare.match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return total
}

/** The longhands read by the tests, taken from the shorthands the sheets use. */
function longhands(property: string, value: string): Array<[string, string]> {
  const first = splitTopLevel(value, ' ')[0]
  if (property === 'padding' || property === 'padding-block') return [['padding-top', first]]
  if (property === 'margin' || property === 'margin-block') return [['margin-top', first]]
  if (property === 'border' || property === 'border-top') {
    const colour = splitTopLevel(value, ' ')[2]
    return [['border-top', value], ...(colour ? [['border-color', colour] as [string, string]] : [])]
  }
  if (property === 'background') return [['background', value]]
  return [[property, value]]
}

/** The winning declared value of `property` on the element itself, or `undefined`. */
export function declaredValue(element: Element, property: string, rules: CssRule[]): string | undefined {
  let winner: { weight: Specificity; value: string } | undefined
  for (const rule of rules) {
    const values = rule.declarations.flatMap(([name, value]) => longhands(name, value))
    const value = values.filter(([name]) => name === property).pop()?.[1]
    if (value === undefined) continue
    for (const selector of rule.selectors) {
      if (selector.includes('::') || !element.matches(selector)) continue
      const weight = specificity(selector)
      if (!winner || compare(weight, winner.weight) >= 0) winner = { weight, value }
    }
  }
  return winner?.value
}

/**
 * The value an inherited property (such as `color`) takes on the element: its
 * own winning declaration, or the nearest ancestor's while it has none or says
 * `inherit`.
 */
export function inheritedValue(element: Element, property: string, rules: CssRule[]): string | undefined {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const value = declaredValue(node, property, rules)
    if (value !== undefined && value !== 'inherit') return value
  }
  return undefined
}
