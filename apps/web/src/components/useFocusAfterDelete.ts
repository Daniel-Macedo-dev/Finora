import { useEffect, useRef } from 'react'

/**
 * A confirmed delete can take away the control that held the focus, which drops
 * the keyboard on <body>. After `requestFocus()`, and once `busy` is over, a
 * focus that was lost goes to the list heading, or else to the first button of
 * the empty state.
 *
 * `busy` must cover the open dialog and the list refetch. A focus that is still
 * on a control stays there: a delete queued offline keeps its row.
 *
 * `requestedOnMount` is for a page arrived at by deleting what was on the last
 * one.
 *
 * `failed` is for a list replaced by its error state: there is nowhere to go,
 * so the request is dropped instead of moving the focus on some later refetch.
 */
export default function useFocusAfterDelete<
  Heading extends HTMLElement = HTMLHeadingElement,
  Empty extends HTMLElement = HTMLSpanElement,
>(busy: boolean, requestedOnMount = false, failed = false) {
  const headingRef = useRef<Heading>(null)
  const emptyActionRef = useRef<Empty>(null)
  const requested = useRef(requestedOnMount)

  useEffect(() => {
    if (!requested.current || busy) return
    if (failed) {
      requested.current = false
      return
    }
    const target = headingRef.current ?? emptyActionRef.current?.querySelector('button')
    if (!target) return
    if (document.activeElement === document.body) target.focus()
    requested.current = false
  })

  function requestFocus() {
    requested.current = true
  }

  return { headingRef, emptyActionRef, requestFocus }
}
