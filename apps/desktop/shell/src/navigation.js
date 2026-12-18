'use strict'

// Pure decisions for the app window (no Electron import, so node:test covers them).

const config = require('./config')

const ERR_ABORTED = -3 // Chromium: the navigation was replaced or cancelled; not a failure

/** True only for a URL on the fixed origin of the API (scheme, host and port all equal). */
function isOwnOrigin(url) {
  try {
    return new URL(url).origin === config.ORIGIN
  } catch {
    return false
  }
}

/**
 * What to do with a navigation or a redirect the page asked for:
 * 'stay' (our own origin) or 'external' (cancel it here; http/https goes to the system browser).
 * will-navigate and will-redirect both use this, so a server-side redirect cannot leave the origin.
 */
function navigationVerdict(url) {
  return isOwnOrigin(url) ? 'stay' : 'external'
}

/** The rejection of loadURL for a navigation that was aborted (e.g. replaced by another one). */
function isAbortedLoad(error) {
  return Boolean(error) && (error.errno === ERR_ABORTED || error.code === 'ERR_ABORTED')
}

/** did-fail-load: only a failed main frame that was not merely aborted opens the error window. */
function isLoadFailure({ errorCode, isMainFrame }) {
  return Boolean(isMainFrame) && errorCode !== 0 && errorCode !== ERR_ABORTED
}

module.exports = { ERR_ABORTED, isOwnOrigin, navigationVerdict, isAbortedLoad, isLoadFailure }
