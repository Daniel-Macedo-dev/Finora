import { useCallback, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSaveHold } from '../../components/dialogBusy'
import { AUTH_ME_KEY } from '../auth/api'

/**
 * For a save made on a line or a row of the statement: the screen stays while it
 * is unanswered, and the person is not held on it. If the session could not be
 * read meanwhile, the screen stays after the answer too, for as long as that
 * line is there: the answer is said nowhere else. A session read again ends it.
 *
 * Returns whether the line has to say that the save could not be confirmed.
 */
export function useKeptOnScreen(saving: boolean): boolean {
  const client = useQueryClient()
  const watch = useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client])
  // Only watched: one more observer of the session could ask for it again.
  const unread = useSyncExternalStore(watch, () => client.getQueryState(AUTH_ME_KEY)?.status === 'error')
  const [answerDue, setAnswerDue] = useState(false)
  if (saving && unread && !answerDue) setAnswerDue(true)
  if (!unread && answerDue) setAnswerDue(false)
  // Counted apart from the save itself, so the count never drops between the two.
  useSaveHold(answerDue)
  return useSaveHold(saving).unconfirmed
}
