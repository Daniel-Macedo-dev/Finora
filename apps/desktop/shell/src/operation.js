'use strict'

// One operation at a time: a backup copy, a restore or an update (no Electron import).

/**
 * `begin()` returns the function that releases the lock, or null while someone else holds it. That
 * function releases only its own hold, however often it is called.
 */
function createOperationLock() {
  let holder = null
  return {
    isBusy: () => holder !== null,
    begin() {
      if (holder) return null
      const release = () => {
        if (holder === release) holder = null
      }
      holder = release
      return release
    },
  }
}

module.exports = { createOperationLock }
