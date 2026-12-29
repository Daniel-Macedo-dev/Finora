/**
 * Whether this is the Windows app (Electron). One web build serves the app and
 * the browser, so the user agent is what tells them apart. Read on every call.
 */
export function isDesktopApp(): boolean {
  return /\bElectron\//.test(navigator.userAgent)
}

/** What the desktop shell lends the page. Neither call answers anything back. */
export interface DesktopBridge {
  requestBackup: () => void
  requestRestore: () => void
}

declare global {
  interface Window {
    finoraDesktop?: DesktopBridge
  }
}

/** The shell's bridge; nothing in a browser, or in an app that does not offer it. */
export function desktopBridge(): DesktopBridge | undefined {
  return isDesktopApp() ? window.finoraDesktop : undefined
}
