// This file uses Node globals (process, Buffer). It is excluded from
// tsconfig.app.json (Vite client types only) and checked by tsconfig.node.json.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isIsolatedRun, parseApiOrigin, parseWebPort } from '../../e2e/env.ts'

const execSyncMock = vi.hoisted(() => vi.fn())

// Real values, captured before any stub touches process.env.
const initialContainer = process.env.FINORA_PG_CONTAINER
const initialCi = process.env.CI

vi.mock('node:child_process', () => ({
  default: { execSync: execSyncMock },
  execSync: execSyncMock,
}))

// pg.ts caches the container at module level, so every test gets a fresh copy.
async function loadResolvePgContainer() {
  vi.resetModules()
  const mod = await import('../../e2e/pg.ts')
  return mod.resolvePgContainer
}

describe('resolvePgContainer', () => {
  beforeEach(() => {
    execSyncMock.mockReset()
    execSyncMock.mockReturnValue(Buffer.from('abc123\ndef456\n'))
    vi.stubEnv('FINORA_PG_CONTAINER', '')
    vi.stubEnv('CI', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['unset', undefined],
    ['"false"', 'false'],
    ['"0"', '0'],
    ['empty', ''],
  ])('throws without a container when CI is %s, and never calls docker', async (_label, ci) => {
    vi.stubEnv('CI', ci)
    const resolvePgContainer = await loadResolvePgContainer()

    expect(() => resolvePgContainer()).toThrow('set FINORA_PG_CONTAINER to the isolated e2e container')
    expect(execSyncMock).not.toHaveBeenCalled()
  })

  it.each(['true', '1'])('looks the container up by ancestry when CI is %s', async (ci) => {
    vi.stubEnv('CI', ci)
    const resolvePgContainer = await loadResolvePgContainer()

    expect(resolvePgContainer()).toBe('abc123')
    expect(execSyncMock).toHaveBeenCalledTimes(1)
  })

  it('caches the ancestry lookup', async () => {
    vi.stubEnv('CI', 'true')
    const resolvePgContainer = await loadResolvePgContainer()

    resolvePgContainer()
    resolvePgContainer()

    expect(execSyncMock).toHaveBeenCalledTimes(1)
  })

  it('fails when CI finds no container', async () => {
    vi.stubEnv('CI', 'true')
    execSyncMock.mockReturnValue(Buffer.from('\n'))
    const resolvePgContainer = await loadResolvePgContainer()

    expect(() => resolvePgContainer()).toThrow()
  })

  it('uses the explicit container, trimmed, without calling docker', async () => {
    vi.stubEnv('FINORA_PG_CONTAINER', '  x  ')
    vi.stubEnv('CI', 'true')
    const resolvePgContainer = await loadResolvePgContainer()

    expect(resolvePgContainer()).toBe('x')
    expect(execSyncMock).not.toHaveBeenCalled()
  })

  it('treats a whitespace-only container as unset', async () => {
    vi.stubEnv('FINORA_PG_CONTAINER', '   ')
    const resolvePgContainer = await loadResolvePgContainer()

    expect(() => resolvePgContainer()).toThrow('set FINORA_PG_CONTAINER to the isolated e2e container')
    expect(execSyncMock).not.toHaveBeenCalled()
  })

  it('treats a whitespace-only container as unset on CI too', async () => {
    vi.stubEnv('FINORA_PG_CONTAINER', '   ')
    vi.stubEnv('CI', 'true')
    const resolvePgContainer = await loadResolvePgContainer()

    expect(resolvePgContainer()).toBe('abc123')
    expect(execSyncMock).toHaveBeenCalledTimes(1)
  })

  describe('with FINORA_PG_CONTAINER truly unset', () => {
    // vi.stubEnv cannot unset a variable, so the real process.env is touched here
    // and the original values are put back afterwards.
    let originalContainer: string | undefined
    let originalCi: string | undefined

    beforeEach(() => {
      // Unstub first: the outer beforeEach stubs both variables to '', which
      // would otherwise be read as their "original" values.
      vi.unstubAllEnvs()
      originalContainer = process.env.FINORA_PG_CONTAINER
      originalCi = process.env.CI
      delete process.env.FINORA_PG_CONTAINER
    })

    afterEach(() => {
      vi.unstubAllEnvs()
      for (const [name, value] of [
        ['FINORA_PG_CONTAINER', originalContainer],
        ['CI', originalCi],
      ] as const) {
        if (value === undefined) {
          delete process.env[name]
        } else {
          process.env[name] = value
        }
      }
    })

    it.each([
      ['unset', undefined],
      ['"false"', 'false'],
    ])('throws without calling docker when CI is %s', async (_label, ci) => {
      if (ci === undefined) {
        delete process.env.CI
      } else {
        process.env.CI = ci
      }
      const resolvePgContainer = await loadResolvePgContainer()

      expect(process.env.FINORA_PG_CONTAINER).toBeUndefined()
      expect(() => resolvePgContainer()).toThrow('set FINORA_PG_CONTAINER to the isolated e2e container')
      expect(execSyncMock).not.toHaveBeenCalled()
    })

    it('looks the container up by ancestry when CI is true', async () => {
      process.env.CI = 'true'
      const resolvePgContainer = await loadResolvePgContainer()

      expect(process.env.FINORA_PG_CONTAINER).toBeUndefined()
      expect(resolvePgContainer()).toBe('abc123')
      expect(execSyncMock).toHaveBeenCalledTimes(1)
    })
  })
})

describe('process.env after the resolvePgContainer block', () => {
  it('is back to the values it had before the file ran', () => {
    expect(process.env.FINORA_PG_CONTAINER).toBe(initialContainer)
    expect(process.env.CI).toBe(initialCi)
  })
})

describe('parseApiOrigin', () => {
  it('removes a trailing slash', () => {
    expect(parseApiOrigin('http://localhost:18080/')).toBe('http://localhost:18080')
  })

  it('removes several trailing slashes', () => {
    expect(parseApiOrigin('http://localhost:18080///')).toBe('http://localhost:18080')
  })

  it('keeps an origin without a trailing slash', () => {
    expect(parseApiOrigin('http://localhost:18080')).toBe('http://localhost:18080')
  })

  it('trims surrounding whitespace', () => {
    expect(parseApiOrigin('  http://localhost:18080/  ')).toBe('http://localhost:18080')
  })

  it.each([undefined, '', '   '])('falls back to the default for %j', (value) => {
    expect(parseApiOrigin(value)).toBe('http://localhost:8080')
  })

  it.each(['/', '///', '  /  ', '  ///  '])('never returns an empty origin for %j', (value) => {
    expect(parseApiOrigin(value)).toBe('http://localhost:8080')
  })
})

describe('parseWebPort', () => {
  it.each([undefined, '', '   '])('falls back to 4173 for %j', (value) => {
    expect(parseWebPort(value)).toBe(4173)
  })

  it('parses a valid port', () => {
    expect(parseWebPort('18173')).toBe(18173)
  })

  it('trims whitespace', () => {
    expect(parseWebPort(' 18173 ')).toBe(18173)
  })

  it('accepts the range limits', () => {
    expect(parseWebPort('1')).toBe(1)
    expect(parseWebPort('65535')).toBe(65535)
  })

  it.each(['abc', '0', '70000', '65536', '-1', '4173.5', '12abc', '1e3'])(
    'rejects %j naming FINORA_WEB_PORT',
    (value) => {
      expect(() => parseWebPort(value)).toThrow(/FINORA_WEB_PORT/)
    },
  )
})

describe('isIsolatedRun', () => {
  it('is false when neither variable is set', () => {
    expect(isIsolatedRun({})).toBe(false)
  })

  it('is true when only FINORA_API_URL is set', () => {
    expect(isIsolatedRun({ FINORA_API_URL: 'http://localhost:18080' })).toBe(true)
  })

  it('is true when only FINORA_WEB_PORT is set', () => {
    expect(isIsolatedRun({ FINORA_WEB_PORT: '18173' })).toBe(true)
  })

  it('is true when both are set', () => {
    expect(isIsolatedRun({ FINORA_API_URL: 'http://localhost:18080', FINORA_WEB_PORT: '18173' })).toBe(true)
  })

  it('is false when both are blank', () => {
    expect(isIsolatedRun({ FINORA_API_URL: '', FINORA_WEB_PORT: '   ' })).toBe(false)
  })

  it('is true when one is blank and the other is set', () => {
    expect(isIsolatedRun({ FINORA_API_URL: '  ', FINORA_WEB_PORT: '18173' })).toBe(true)
  })
})
