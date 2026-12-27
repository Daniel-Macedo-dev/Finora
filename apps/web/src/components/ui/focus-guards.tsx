import * as React from "react"

const HIDDEN_GUARD = "[data-base-ui-focus-guard][aria-hidden]"

/**
 * Base UI puts focusable sentinels around an open popup and hides them from
 * assistive technology, which is a contradiction: what takes the focus must not
 * be hidden. Rendered inside a popup, this takes `aria-hidden` off them while it
 * is mounted. Only the attribute changes: the sentinels move the focus as before.
 */
function ReachableFocusGuards() {
  React.useEffect(() => {
    const reveal = () => {
      for (const guard of document.querySelectorAll(HIDDEN_GUARD)) {
        guard.removeAttribute("aria-hidden")
      }
    }
    reveal()
    // Some are mounted after the popup.
    const observer = new MutationObserver(reveal)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  return null
}

export { ReachableFocusGuards }
