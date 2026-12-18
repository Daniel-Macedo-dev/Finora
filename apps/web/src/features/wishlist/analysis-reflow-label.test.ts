/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Vitest hands back an empty string for `.css?raw`, so the source is read from disk.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'AnalysisPanel.css'), 'utf8')
  .replace(/\r\n/g, '\n')

describe('analysis panel reflow label', () => {
  it('gives the generated data-label an empty alt text so it is not announced twice', () => {
    const rule = css.match(/\.analysis-cell-metric::before\s*\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    expect(rule![1]).toMatch(/content:\s*attr\(data-label\)\s*\/\s*(''|"")\s*;/)
  })
})
