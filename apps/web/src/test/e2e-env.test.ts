// The app tsconfig only loads the Vite client types, but these specs import the
// Node-side e2e helpers (process, child_process), so they need the Node ones.
/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isIsolatedRun, parseApiOrigin, parseWebPort } from '../../e2e/env.ts'

const execSyncMock = vi.hoisted(() => vi.fn())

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
