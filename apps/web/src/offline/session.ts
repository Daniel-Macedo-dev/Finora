let offlineUnlocked = false

export function isOfflineUnlocked(): boolean { return offlineUnlocked }
export function setOfflineUnlocked(value: boolean): void { offlineUnlocked = value }

// Counts the sessions this tab has seen: see `followSession` in `connection`.
let sessions = 0

export function advanceSession(): void { sessions += 1 }

/**
 * Marks the session as it is now, to be taken when work starts. The returned
 * check says, after a wait, whether it is still that one. An account id would
 * not: the same account signed in again is another session.
 */
export function sessionStamp(): () => boolean {
  const taken = sessions
  return () => sessions === taken
}
