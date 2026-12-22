import type { RootOptions } from 'react-dom/client'

/**
 * React prints every error it catches, message included, and a message can carry
 * amounts, descriptions or names. Only the component stack goes to the console:
 * component names and source files, never data.
 */
function reportWithoutData(_error: unknown, info: { componentStack?: string }): void {
  console.error('A screen failed to render.', info.componentStack ?? '')
}

export const rootErrorOptions: RootOptions = {
  onCaughtError: reportWithoutData,
  onRecoverableError: reportWithoutData,
}
