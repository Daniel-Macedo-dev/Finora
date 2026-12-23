/**
 * Whether this is the Windows app (Electron). One web build serves the app and
 * the browser, so the user agent is what tells them apart. Read on every call.
 */
export function isDesktopApp(): boolean {
  return /\bElectron\//.test(navigator.userAgent)
}
