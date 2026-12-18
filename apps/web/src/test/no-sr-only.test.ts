/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The stylesheet defines `.visually-hidden`; a utility class from another framework
// silently does nothing here and leaves the text visible.
const FORBIDDEN = 'sr' + '-only'
const thisFile = fileURLToPath(import.meta.url)
const srcDir = join(dirname(thisFile), '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|css)$/.test(entry.name) && path !== thisFile ? [path] : []
  })
}

describe('visually hidden text', () => {
  it('never uses the nonexistent screen-reader-only utility class', () => {
    const offenders = sourceFiles(srcDir).filter((file) => readFileSync(file, 'utf8').includes(FORBIDDEN))
    expect(offenders).toEqual([])
  })
})
