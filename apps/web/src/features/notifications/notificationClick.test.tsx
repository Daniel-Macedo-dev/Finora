import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../../offline/connection'
import { AUTH_ME_KEY } from '../auth/api'
import type { AuthUser } from '../auth/types'
import { deliverBrowserClaims } from './browserNotifications'

/**
 * A Windows notification stays on screen after the account that raised it is
 * gone: clicked then, it brings the window forward and does nothing else.
 */

const ana: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00Z',
}
const bia: AuthUser = { ...ana, id: 8, displayName: 'Bia', username: 'bia' }
const claim = { id: 5, revision: 1, title: 'Fatura', route: '/goals', amount: null, currency: null }

class Alert {
  static permission: NotificationPermission = 'granted'
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor() {
    raised.push(this)
  }
}

let raised: Alert[] = []
let requests: string[] = []
/** The claim is answered once this resolves. */
let answered: Promise<void> = Promise.resolve()

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  raised = []
  requests = []
  answered = Promise.resolve()
  document.cookie = 'XSRF-TOKEN=token'
  vi.spyOn(window, 'focus').mockImplementation(() => {})
  vi.stubGlobal('Notification', Alert)
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '')
    requests.push(`${init?.method ?? 'GET'} ${path}`)
    if (path !== '/notifications/browser-claims') return json({})
    await answered
    return json([claim])
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function signedInAsAna() {
  const client = createQueryClient({ queries: { retry: false } })
  client.setQueryData(AUTH_ME_KEY, ana)
  return client
}

function signOutAndIn(client: QueryClient, who: AuthUser) {
  client.setQueryData(AUTH_ME_KEY, null)
  client.setQueryData(AUTH_ME_KEY, who)
}

/** Time for a request a click may have started to reach `fetch`. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

async function click(alert: Alert) {
  requests = []
  alert.onclick!()
  await settle()
}

async function raiseForAna() {
  const client = signedInAsAna()
  const navigate = vi.fn()
  await deliverBrowserClaims(navigate, client)
  expect(raised).toHaveLength(1)
  return { client, navigate, alert: raised[0] }
}

function expectOnlyBroughtForward(alert: Alert, navigate: (route: string) => void) {
  expect(window.focus).toHaveBeenCalledTimes(1)
  expect(alert.close).toHaveBeenCalledTimes(1)
  expect(navigate).not.toHaveBeenCalled()
  expect(requests).toEqual([])
}

describe('clicking a Windows notification', () => {
  it('raised for Ana and clicked by Ana opens the page and marks it read', async () => {
    const { navigate, alert } = await raiseForAna()

    await click(alert)

    expect(window.focus).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/goals')
    expect(requests).toEqual(['POST /notifications/5/read'])
  })

  it('does nothing more than bring the window forward once Bia has signed in', async () => {
    const { client, navigate, alert } = await raiseForAna()
    signOutAndIn(client, bia)

    await click(alert)

    expectOnlyBroughtForward(alert, navigate)
  })

  it('does the same after Ana signed out and in again, which is another session', async () => {
    const { client, navigate, alert } = await raiseForAna()
    signOutAndIn(client, ana)

    await click(alert)

    expectOnlyBroughtForward(alert, navigate)
  })

  it('raises nothing for a claim answered after Bia signed in', async () => {
    let release = () => {}
    answered = new Promise<void>((resolve) => (release = resolve))
    const client = signedInAsAna()
    const delivering = deliverBrowserClaims(vi.fn(), client)
    const refused = expect(delivering).rejects.toThrow('A sessão mudou')
    await settle()
    expect(requests).toEqual(['POST /notifications/browser-claims'])

    signOutAndIn(client, bia)
    release()

    await refused
    expect(raised).toEqual([])
  })

  it('is inert when the account changed between the claim answer and the alert', async () => {
    const client = signedInAsAna()
    const navigate = vi.fn()
    // The claim is accepted as Ana's, and Bia is in before the alert is raised.
    const stop = client.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return
      stop()
      signOutAndIn(client, bia)
    })
    await deliverBrowserClaims(navigate, client)
    expect(client.getQueryData(AUTH_ME_KEY)).toEqual(bia)
    expect(raised).toHaveLength(1)

    await click(raised[0])

    expectOnlyBroughtForward(raised[0], navigate)
  })
})
