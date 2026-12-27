import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { useQueryClient, type MutationCache } from '@tanstack/react-query'
import { useConnection } from '../offline/connection'
import { isOfflineUnlocked } from '../offline/session'

/**
 * Given by a dialog to the footers inside it: a save is on its way, and whether
 * it still holds the person there. Returns the undo.
 */
export const DialogBusyContext = createContext<((holds: boolean) => () => void) | null>(null)

/**
 * Given around a form whose save the server has answered, though its mutation
 * still waits for what it reads again: the footer keeps busy and holds nothing.
 */
export const SaveAnsweredContext = createContext(false)

/** The forms whose save is unanswered, whether they still hold the person or not. */
let unansweredForms = 0
const unansweredListeners = new Set<() => void>()

function countUnanswered(change: number) {
  unansweredForms += change
  unansweredListeners.forEach((listener) => listener())
}

/** For what would take such a form off the screen: asked now, and told of changes. */
export const isSaveUnanswered = () => unansweredForms > 0

export function onSaveUnansweredChange(listener: () => void) {
  unansweredListeners.add(listener)
  return () => void unansweredListeners.delete(listener)
}

/**
 * Whether an unanswered save still holds the person on its form. Once the app
 * says Finora is not answering it lets go, until that save is answered, and the
 * form has to say that the record could not be confirmed.
 */
export function useSaveHold(busy: boolean): { held: boolean; unconfirmed: boolean } {
  let silent = false
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const { state } = useConnection()
    // A copy unlocked offline writes to its own queue: Finora is not awaited.
    silent = state !== 'ONLINE' && !isOfflineUnlocked()
  } catch {
    // No connection provider: nothing says Finora is not answering.
  }
  const [released, setReleased] = useState(false)
  const unconfirmed = busy && (released || silent)
  if (released !== unconfirmed) setReleased(unconfirmed)
  useLayoutEffect(() => {
    if (!busy) return
    countUnanswered(1)
    return () => countUnanswered(-1)
  }, [busy])
  return { held: busy && !unconfirmed, unconfirmed }
}

/* ---------- when the server answers a save ---------- */

/** The variables of each save the server has answered, accepted or refused. */
const answered = new WeakSet<object>()
const answerListeners = new Set<() => void>()
const watchedCaches = new WeakSet<MutationCache>()
/** Whether the latest of those answers refused its save. */
let lastRefused = false
export const wasLastSaveRefused = () => lastRefused

function onAnswer(listener: () => void) {
  answerListeners.add(listener)
  return () => void answerListeners.delete(listener)
}

/**
 * The cache hears of an answer before the mutation's own callbacks, which may
 * await reads and keep it pending long after.
 */
function watchAnswers(cache: MutationCache) {
  if (watchedCaches.has(cache)) return
  watchedCaches.add(cache)
  const { onMutate, onSuccess, onError } = cache.config
  const note = (variables: unknown, failed: boolean) => {
    if (typeof variables !== 'object' || variables === null) return
    // An accepted save whose own callback then fails was not refused.
    if (!answered.has(variables)) lastRefused = failed
    answered.add(variables)
    answerListeners.forEach((listener) => listener())
  }
  cache.config.onMutate = (...args) => {
    // The same object sent again is unanswered again.
    if (typeof args[0] === 'object' && args[0] !== null) answered.delete(args[0])
    return onMutate?.(...args)
  }
  cache.config.onSuccess = (...args) => {
    note(args[1], false)
    return onSuccess?.(...args)
  }
  cache.config.onError = (...args) => {
    note(args[1], true)
    return onError?.(...args)
  }
}

/** True until the server answers the request itself, unlike `isPending`. */
export function useUnanswered(mutation: { isPending: boolean; variables?: unknown }) {
  watchAnswers(useQueryClient().getMutationCache())
  const done = useSyncExternalStore(onAnswer, () => answered.has(mutation.variables as object))
  return mutation.isPending && !done
}

/* ---------- leaving by the history or a link ---------- */

type Step = () => void

/** The dialogs held now, the topmost last. */
const holders: Step[] = []

/**
 * Registered as this module loads, which main.tsx does before the router
 * mounts: Chromium calls `window`'s listeners in the order they were added,
 * capture or not, and the router's would unmount the dialog first.
 */
window.addEventListener('popstate', (event) => {
  const refuseStep = holders.at(-1)
  if (!refuseStep) return
  event.stopImmediatePropagation()
  refuseStep()
})

/** For what would move the app from under a form that is being saved. */
export const isDialogHeld = () => holders.length > 0

/**
 * A link to elsewhere opened elsewhere leaves the form be. One to this app is
 * refused however it is opened: the Windows app loads it in the same window.
 */
function refuseLink(event: Event) {
  const { target, type, ctrlKey, metaKey, shiftKey, altKey } = event as MouseEvent
  const link = (target as Element).closest<HTMLAnchorElement>('a[href]')
  if (!link) return
  const elsewhere =
    type === 'auxclick' || ctrlKey || metaKey || shiftKey || altKey ||
    (link.getAttribute('target') || '_self') !== '_self'
  if (elsewhere && new URL(link.href, window.location.href).origin !== window.location.origin) return
  event.preventDefault()
  event.stopPropagation()
}

/**
 * While held, the browser's back and forward and the links inside the dialog
 * leave it where it is. After a step the place goes back on top before the
 * router hears of it (`useBlocker` does not work under BrowserRouter). Never by
 * `history.go`: with presses still arriving, Chromium's traversal cancels the
 * pending fetches, the unanswered save among them.
 */
export function useStayWhileHeld(held: boolean, dialog: RefObject<HTMLElement | null>) {
  const place = useRef<{ state: unknown; url: string }>({ state: null, url: '' })

  // No dependencies: the app may move its own address while the dialog is held.
  useEffect(() => {
    if (!held) return
    place.current = { state: window.history.state, url: window.location.href }

    const element = dialog.current
    element?.addEventListener('click', refuseLink, true)
    element?.addEventListener('auxclick', refuseLink, true)
    return () => {
      element?.removeEventListener('click', refuseLink, true)
      element?.removeEventListener('auxclick', refuseLink, true)
    }
  })

  // Only on `held`: a re-render must not move this dialog above a later one.
  useEffect(() => {
    if (!held) return
    const refuseStep: Step = () => {
      const { state, url } = place.current
      window.history.pushState(state, '', url)
    }
    holders.push(refuseStep)
    return () => void holders.splice(holders.indexOf(refuseStep), 1)
  }, [held])
}

/**
 * For a footer inside a dialog: tells the dialog too. `pending` outlasts `busy`
 * where what the save changed is still being read after the answer.
 */
export function useFooterBusy(busy: boolean, pending = busy) {
  const tell = useContext(DialogBusyContext)
  const answeredAlready = useContext(SaveAnsweredContext)
  const waiting = busy && !answeredAlready
  useLayoutEffect(() => (pending ? tell?.(waiting) : undefined), [pending, waiting, tell])
  return useSaveHold(waiting)
}
