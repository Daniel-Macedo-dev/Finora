/// <reference types="node" />
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useVault, VaultProvider } from './VaultProvider'
import type { EncryptedVault } from './vaultCrypto'
import { loadVault } from './vaultStorage'

/**
 * The provider asks for the stored copy when it mounts. The answer may arrive
 * after it is gone, even after the test environment took `window` with it.
 */

vi.mock('./vaultStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./vaultStorage')>()),
  loadVault: vi.fn(),
}))

const unavailable = 'O armazenamento offline não está disponível neste computador.'
const stored = { updatedAt: '2026-07-01T00:00:00.000Z' } as EncryptedVault

interface Answer {
  resolve(vault: EncryptedVault | null): void
  reject(error: Error): void
}

/** One entry per question asked, answered by hand. */
let asked: Answer[] = []

beforeEach(() => {
  asked = []
  vi.mocked(loadVault).mockImplementation(
    () => new Promise((resolve, reject) => asked.push({ resolve, reject })),
  )
})

function mount({ strict = false } = {}) {
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  function Probe() {
    api.vault = useVault()
    return null
  }
  const tree = (
    <QueryClientProvider client={new QueryClient()}>
      <VaultProvider>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>
  )
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  return { api, unmount: view.unmount }
}

/** Past every microtask, and past Node's report of an unhandled rejection. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('an answer that arrives after the provider is gone', () => {
  const unhandled: unknown[] = []
  const record = (reason: unknown) => unhandled.push(reason)
  const window_ = Object.getOwnPropertyDescriptor(globalThis, 'window')!

  beforeEach(() => {
    unhandled.length = 0
    process.on('unhandledRejection', record)
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', window_)
    process.off('unhandledRejection', record)
  })

  it.each([
    ['a copy', (answer: Answer) => answer.resolve(stored)],
    ['no copy', (answer: Answer) => answer.resolve(null)],
    ['a failure', (answer: Answer) => answer.reject(new Error('refused'))],
  ])('sets no state when it brings %s', async (_, send) => {
    mount().unmount()
    // As the environment's teardown does. Any state update now reads `window`
    // and throws, so one that happens shows up below.
    Reflect.deleteProperty(globalThis, 'window')
    expect(typeof window).toBe('undefined')

    send(asked[0])
    await settle()

    expect(unhandled).toEqual([])
  })
})

describe('an answer that arrives while the provider is mounted', () => {
  it.each([
    ['LOCKED when there is a copy', stored, 'LOCKED'],
    ['ABSENT when there is none', null, 'ABSENT'],
  ])('is %s', async (_, vault, state) => {
    const { api } = mount()
    expect(api.vault.state).toBe('LOADING')

    await act(async () => asked[0].resolve(vault))

    expect(api.vault.state).toBe(state)
    expect(api.vault.updatedAt).toBe(vault?.updatedAt ?? null)
    expect(api.vault.error).toBeNull()
  })

  it('is ABSENT with the storage message when the read fails', async () => {
    const { api } = mount()

    await act(async () => asked[0].reject(new Error('refused')))

    expect(api.vault.state).toBe('ABSENT')
    expect(api.vault.error).toBe(unavailable)
  })

  it('reaches a provider mounted again right after one was unmounted', async () => {
    mount().unmount()
    const { api } = mount()
    expect(asked).toHaveLength(2)

    await act(async () => asked[1].resolve(stored))
    await act(async () => asked[0].resolve(null))

    expect(api.vault.state).toBe('LOCKED')
  })

  it('reaches the second mount of StrictMode, not the first', async () => {
    const { api } = mount({ strict: true })
    expect(asked).toHaveLength(2)

    await act(async () => asked[1].resolve(stored))
    await act(async () => asked[0].reject(new Error('refused')))

    expect(api.vault.state).toBe('LOCKED')
    expect(api.vault.error).toBeNull()
  })
})
