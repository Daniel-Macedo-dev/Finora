import type { QueryClient } from '@tanstack/react-query'
import { isDialogHeld } from '../../components/dialogBusy'
import { api } from '../../lib/api'
import { formatMoney } from '../../lib/money'
import { sendAsMutation } from '../../offline/connection'
import { sessionStamp } from '../../offline/session'
import { claimBrowserNotifications } from './api'

export type BrowserPermissionState = NotificationPermission | 'unsupported'

export function browserPermission(): BrowserPermissionState {
  return 'Notification' in window ? Notification.permission : 'unsupported'
}

export async function requestBrowserPermission(): Promise<BrowserPermissionState> {
  if (!('Notification' in window)) return 'unsupported'
  return Notification.requestPermission()
}

export async function deliverBrowserClaims(navigate: (route: string) => void, client: QueryClient) {
  if (browserPermission() !== 'granted') return
  // Taken before claiming: an alert belongs to the session that asked for it.
  const sameSession = sessionStamp()
  const claims = await claimBrowserNotifications(client)
  for (const claim of claims) {
    // Both halves or neither: the server withholds them together, and a
    // currency without its amount would still disclose what was hidden.
    const body =
      claim.amount == null || claim.currency == null
        ? 'Abra o Finora para ver os detalhes.'
        : formatMoney(claim.amount, claim.currency)
    try {
      const alert = new Notification(claim.title, {
        body,
        // id + revision is already unique per owner, and unlike a source key it
        // cannot name the denomination of an amount the user chose to hide.
        tag: `${claim.id}:${claim.revision}`,
      })
      alert.onclick = () => {
        window.focus()
        // Following it would take a form from under its save: the alert is left
        // as it was, unread, for a later click.
        if (isDialogHeld()) return
        // Windows keeps the alert after its session is gone: clicked then, it
        // neither navigates nor asks anything with whoever is signed in now.
        if (sameSession()) {
          if (claim.route.startsWith('/') && !claim.route.startsWith('//')) navigate(claim.route)
          // A failure leaves it unread in the inbox; a 401 still ends the session.
          void sendAsMutation(client, () => api.post(`/notifications/${claim.id}/read`))
            .catch(() => undefined)
        }
        alert.close()
      }
    } catch {
      // The durable in-app notification remains available.
    }
  }
}
