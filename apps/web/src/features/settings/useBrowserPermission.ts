import { useEffect, useState } from 'react'
import { browserPermission, type BrowserPermissionState } from '../notifications/browserNotifications'

/**
 * The browser's notification permission, read again whenever it can have
 * changed: the prompt takes focus away and gives it back, and browsers that
 * implement the Permissions API announce the change itself. The page uses it
 * only to give the permission box the look of its state; the box's own words and
 * buttons stay with the notification preferences.
 */
export function useBrowserPermission(): BrowserPermissionState {
  const [permission, setPermission] = useState<BrowserPermissionState>(() => browserPermission())

  useEffect(() => {
    const read = () => setPermission(browserPermission())
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)

    let status: PermissionStatus | null = null
    let cancelled = false
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'notifications' })
        .then((result) => {
          if (cancelled) {
            return
          }
          status = result
          result.addEventListener('change', read)
        })
        .catch(() => undefined)
    }

    return () => {
      cancelled = true
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
      status?.removeEventListener('change', read)
    }
  }, [])

  return permission
}
