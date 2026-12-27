import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dialog from '../../components/Dialog'
import { createQueryClient } from '../../offline/connection'
import { AUTH_ME_KEY } from '../auth/api'
import { deliverBrowserClaims } from './browserNotifications'

/** A notification must not take the form from under a save that is unanswered. */

const claim = { id: 5, revision: 1, title: 'Fatura', route: '/goals', amount: null, currency: null }

class Alert {
  static permission: NotificationPermission = 'granted'
  static raised: Alert[] = []
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor() {
    Alert.raised.push(this)
  }
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a notification clicked while a payment is unanswered', () => {
  it('only brings the window forward, and opens its page on a click after the answer', async () => {
    const requests: string[] = []
    document.cookie = 'XSRF-TOKEN=token'
    vi.spyOn(window, 'focus').mockImplementation(() => {})
    vi.stubGlobal('Notification', Alert)
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '')
      requests.push(`${init?.method ?? 'GET'} ${path}`)
      return json(path === '/notifications/browser-claims' ? [claim] : {})
    }))
    const client = createQueryClient({ queries: { retry: false } })
    client.setQueryData(AUTH_ME_KEY, { id: 7 })
    const navigate = vi.fn()
    await deliverBrowserClaims(navigate, client)
    const [alert] = Alert.raised
    const payment = (busy: boolean) => (
      <Dialog open busy={busy} title="Registrar pagamento" onClose={() => {}}>
        <p>Pagamento</p>
      </Dialog>
    )
    const view = render(payment(true))
    const click = async () => {
      requests.length = 0
      alert.onclick!()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    await click()

    expect(window.focus).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
    expect(requests).toEqual([])
    expect(alert.close).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Registrar pagamento' })).toBeInTheDocument()

    view.rerender(payment(false))
    await click()

    expect(navigate).toHaveBeenCalledExactlyOnceWith('/goals')
    expect(requests).toEqual(['POST /notifications/5/read'])
  })
})
