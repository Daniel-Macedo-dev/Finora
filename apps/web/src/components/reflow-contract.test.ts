/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Vitest hands back an empty string for `.css?raw`, so the source is read from disk.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8').replace(/\r\n/g, '\n')

const REFLOW_QUERY = '@media (max-width: 639.98px)'
const ROW_SELECTOR = 'table.data.reflow tbody tr'

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Body of the block whose opening brace is at `open`, found by balanced-brace scan. */
function balancedBody(css: string, open: number): string {
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  throw new Error('index.css has an unbalanced block')
}

function mediaBlocks(css: string, query: string): string[] {
  const blocks: string[] = []
  let from = 0
  for (;;) {
    const at = css.indexOf(query, from)
    if (at === -1) return blocks
    const open = css.indexOf('{', at)
    blocks.push(balancedBody(css, open))
    from = open + 1
  }
}

/** Declarations of every flat rule in `block` whose selector list contains exactly `selector`. */
function declarationsFor(block: string, selector: string): string[] {
  const found: string[] = []
  const rule = /([^{}]+)\{([^{}]*)\}/g
  for (const match of block.matchAll(rule)) {
    const selectors = match[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '))
    if (selectors.includes(selector)) found.push(match[2])
  }
  return found
}

describe('reflow table contract below 640px', () => {
  const blocks = mediaBlocks(stripComments(indexCss), REFLOW_QUERY)
  const rows = blocks.flatMap((block) => declarationsFor(block, ROW_SELECTOR))

  it('has a reflow row rule inside the below-640px media query', () => {
    expect(blocks.length).toBeGreaterThan(0)
    expect(rows.length).toBeGreaterThan(0)
  })

  it('lets a stacked row grow past the fixed row height', () => {
    expect(rows.some((body) => /(^|[;\s])height:\s*auto\s*(;|$)/.test(body))).toBe(true)
  })

  it('keeps a min-height on the stacked row', () => {
    expect(rows.some((body) => /(^|[;\s])min-height:\s*[^;]+/.test(body))).toBe(true)
  })
})
