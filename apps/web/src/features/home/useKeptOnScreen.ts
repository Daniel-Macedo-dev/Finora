import { useCallback, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSaveHold } from '../../components/dialogBusy'
import { AUTH_ME_KEY } from '../auth/api'

/**
 * For a save made on a line or a row of the statement: the screen stays, and the
 * person is not held on it, while the save is unanswered (`saving`) and while the
 * line shows a failure that may have been recorded all the same (`doubt`). If
 * the session could not be read during either, or in the very render that ends
 * it, the screen stays after it too, since what came of the save is said nowhere
 * else: until there is no doubt and the session is read again. Leaving the line
 * ends all of it.
 *
 * Returns whether the line has to say that the save could not be confirmed,
 * which is only while something is `sent`.
 */
export function useKeptOnScreen(saving: boolean, doubt: boolean, sent = saving): boolean {
  const client = useQueryClient()
  const watch = useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client])
  // Only watched: one more observer of the session could ask for it again.
  const unread = useSyncExternalStore(watch, () => client.getQueryState(AUTH_ME_KEY)?.status === 'error')
  const [answerDue, setAnswerDue] = useState(false)
  const waiting = saving || doubt
  const [wasWaiting, setWasWaiting] = useState(waiting)
  if (wasWaiting !== waiting) setWasWaiting(waiting)
  // The wait may end in the same render in which the session turns unread.
  if ((waiting || wasWaiting) && unread && !answerDue) setAnswerDue(true)
  if (!doubt && !unread && answerDue) setAnswerDue(false)
  // One hold for every reason, so the count never drops between two of them.
  useSaveHold(waiting || answerDue)
  return useSaveHold(sent).unconfirmed
}
