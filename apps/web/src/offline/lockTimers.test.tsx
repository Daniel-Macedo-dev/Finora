import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { VaultProvider, useVault } from './VaultProvider'
import { deleteVault } from './vaultStorage'
import { resetCoordination } from './outbox/coordination'

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

const SECOND = 1000
const MINUTE = 60 * SECOND

let pageHidden = false
/** Every message sent to the other tabs; a lock announces itself here. */
let posted: MockInstance<BroadcastChannel['postMessage']>

function lockAnnouncements() {
  return posted.mock.calls.filter(([message]) => (message as { type: string }).type === 'VAULT_LOCKED')
    .length
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  pageHidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => pageHidden })
  posted = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input)
      const body = url.endsWith('/auth/me')
        ? user
        : url.includes('/settings')
          ? { baseCurrency: 'BRL' }
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  posted.mockRestore()
  Reflect.deleteProperty(document, 'hidden')
})

/**
 * Enables a copy, then opens it under fake timers, so minute zero is the moment
 * the copy was opened and every lock timer is a fake one.
 */
async function openCopy() {
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  function Probe() {
    api.vault = useVault()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <VaultProvider>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  act(() => api.vault.lock())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const unlock = () =>
    act(async () => {
      await api.vault.unlock(password, true)
    })
  await unlock()
  expect(api.vault.state).toBe('UNLOCKED_ONLINE')
  posted.mockClear()
  return { api, unlock, unmount }
}

async function pass(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds)
  })
}

function setHidden(hidden: boolean) {
  pageHidden = hidden
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

function click() {
  act(() => {
    window.dispatchEvent(new Event('pointerdown'))
  })
}

function press() {
  act(() => {
    window.dispatchEvent(new Event('keydown'))
  })
}

describe('lock timers of an open offline copy', () => {
  it('S1: stays open after a short minimize while the person keeps clicking', async () => {
    const { api } = await openCopy()

    setHidden(true)
    await pass(MINUTE)
    setHidden(false)
    for (let elapsed = 0; elapsed < 30 * MINUTE; elapsed += 10 * MINUTE) {
      await pass(10 * MINUTE)
      expect(api.vault.state).toBe('UNLOCKED_ONLINE')
      click()
    }

    expect(lockAnnouncements()).toBe(0)
  })

  it('S2: locks after five minutes hidden', async () => {
    const { api } = await openCopy()

    setHidden(true)
    await pass(5 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')

    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S2: hiding again while already hidden does not push the lock back', async () => {
    const { api } = await openCopy()

    setHidden(true)
    await pass(3 * MINUTE)
    setHidden(true)
    await pass(2 * MINUTE)

    expect(api.vault.state).toBe('LOCKED')
    expect(lockAnnouncements()).toBe(1)
  })

  it('S3: a return before five minutes leaves only the inactivity limit', async () => {
    const { api } = await openCopy()

    setHidden(true)
    await pass(4 * MINUTE)
    setHidden(false)
    click()
    await pass(MINUTE)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')

    await pass(14 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S4: hidden and shown three times, then used, does not lock early', async () => {
    const { api } = await openCopy()

    for (let round = 0; round < 3; round += 1) {
      setHidden(true)
      await pass(MINUTE)
      setHidden(false)
      await pass(MINUTE)
    }
    press()

    await pass(15 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
    expect(lockAnnouncements()).toBe(1)
  })

  it('S5: minimizing after 14 idle minutes does not extend the limit', async () => {
    const { api } = await openCopy()

    await pass(14 * MINUTE)
    setHidden(true)
    await pass(MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')

    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S5: returning to the window is not activity and keeps the inactivity limit', async () => {
    const { api } = await openCopy()

    await pass(10 * MINUTE)
    setHidden(true)
    await pass(MINUTE)
    setHidden(false)
    await pass(4 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')

    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S6: no old timer locks anything once a hidden page is unmounted', async () => {
    const { unmount } = await openCopy()

    setHidden(true)
    unmount()
    await pass(30 * MINUTE)

    expect(lockAnnouncements()).toBe(0)
  })

  it('S6: no old timer locks a copy reopened after a lock by hand', async () => {
    const { api, unlock } = await openCopy()

    setHidden(true)
    await pass(MINUTE)
    act(() => api.vault.lock())
    setHidden(false)
    await unlock()
    posted.mockClear()

    await pass(15 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
    expect(lockAnnouncements()).toBe(0)
  })

  it('S7: never hidden, locks 15 minutes after the last click or key', async () => {
    const { api } = await openCopy()

    await pass(10 * MINUTE)
    click()
    await pass(10 * MINUTE)
    press()

    await pass(15 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S8: a save while hidden keeps the five minute lock', async () => {
    const { api } = await openCopy()

    setHidden(true)
    await pass(2 * MINUTE)
    await act(async () => {
      await api.vault.setAutoSync(false)
    })
    expect(api.vault.autoSync).toBe(false)

    await pass(3 * MINUTE - SECOND)
    expect(api.vault.state).toBe('UNLOCKED_ONLINE')
    await pass(SECOND)
    expect(api.vault.state).toBe('LOCKED')
  })

  it('S8: a save is not activity and does not extend the inactivity limit', async () => {
    const { api } = await openCopy()

    await pass(10 * MINUTE)
    await act(async () => {
      await api.vault.setAutoSync(false)
    })
    expect(api.vault.autoSync).toBe(false)

    await pass(5 * MINUTE)
    expect(api.vault.state).toBe('LOCKED')
  })
})
