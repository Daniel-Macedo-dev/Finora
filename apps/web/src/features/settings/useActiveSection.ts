import { useCallback, useEffect, useRef, useState } from 'react'

/** A section's id and where its top edge sits relative to the viewport top. */
export interface SectionTop {
  id: string
  top: number
}

/** Tops this close (in px) are the same top: sections side by side, or empty ones. */
const SAME_TOP = 1

/**
 * The section the reader is in: the one, in page order, that started last above
 * the reading line. Sections whose tops are the same (within a pixel: two side
 * by side, or an empty one right above the next) count as one start, and the
 * first of them in page order is the one marked. Above all of them the first
 * section of the list is marked; at the very bottom the last one is, even when
 * it is too short to ever reach the line (a short final section would otherwise
 * never light up).
 */
export function pickActiveSection(
  sections: readonly SectionTop[],
  readingLine: number,
  atBottom: boolean,
): string | null {
  if (sections.length === 0) {
    return null
  }
  if (atBottom) {
    return sections[sections.length - 1].id
  }
  let current = sections[0].id
  let currentTop: number | null = null
  for (const section of sections) {
    if (section.top > readingLine) {
      continue
    }
    if (currentTop === null || section.top > currentTop + SAME_TOP) {
      current = section.id
      currentTop = section.top
    }
  }
  return current
}

/** Share of the viewport height, from the top, where a section starts to "count". */
const READING_LINE = 0.3
/** Sub-pixel and rounding slack when deciding the page is at its end. */
const BOTTOM_SLACK = 4
/**
 * Browsers without `scrollend` give no signal that a jump is over. The jump is
 * taken as over this long after the last scroll event it produced.
 */
const JUMP_IDLE_MS = 1000
/**
 * A hard limit on the pin, counted from the choice: scroll events restart the
 * idle wait, but never push the end of the pin beyond this.
 */
const JUMP_MAX_MS = 1500

/**
 * Which section the reader is in, for the page index to mark. It follows the
 * scroll (see `pickActiveSection`).
 *
 * Choosing a link pins that section, but only for the length of the jump it
 * starts: while the page scrolls there, the pin keeps the sections it passes
 * (and the "bottom of the page" rule) from overruling the choice. The pin ends
 * on `scrollend`, or when no scroll event has come for a second (and in any
 * case a second and a half after the choice), or as soon as the reader takes
 * over with the wheel, a touch or a key. Scrolling that sends
 * none of those (dragging the scrollbar) is therefore followed once the jump is
 * over; the pin never outlives the jump.
 */
export function useActiveSection(ids: readonly string[]): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(null)
  const pinned = useRef<string | null>(null)
  // When the pinned choice was made: the hard limit counts from here.
  const pinnedAt = useRef(0)
  // Set by the effect that owns the listeners and the timers; a link click calls it.
  const startJump = useRef<(() => void) | null>(null)
  const key = ids.join('|')

  const choose = useCallback((id: string) => {
    pinned.current = id
    pinnedAt.current = Date.now()
    setActive(id)
    startJump.current?.()
  }, [])

  useEffect(() => {
    const order = key === '' ? [] : key.split('|')
    let frame = 0
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let capTimer: ReturnType<typeof setTimeout> | null = null

    function clearIdle() {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }

    function clearTimers() {
      clearIdle()
      if (capTimer !== null) {
        clearTimeout(capTimer)
        capTimer = null
      }
    }

    function measure() {
      frame = 0
      if (pinned.current !== null) {
        return
      }
      const sections: SectionTop[] = []
      for (const id of order) {
        const element = document.getElementById(id)
        if (element) {
          sections.push({ id, top: element.getBoundingClientRect().top })
        }
      }
      const root = document.scrollingElement ?? document.documentElement
      const atBottom = root.scrollTop + window.innerHeight >= root.scrollHeight - BOTTOM_SLACK
      const next = pickActiveSection(sections, window.innerHeight * READING_LINE, atBottom)
      setActive((current) => (current === next ? current : next))
    }

    function schedule() {
      if (frame === 0) {
        frame = window.requestAnimationFrame(measure)
      }
    }

    // The jump is over (or the reader took over): the scroll position decides again.
    function release() {
      clearTimers()
      if (pinned.current !== null) {
        pinned.current = null
        schedule()
      }
    }

    function armIdle() {
      clearIdle()
      idleTimer = setTimeout(release, JUMP_IDLE_MS)
    }

    // Both timers start with the choice; only the idle one is restarted by scrolling.
    function startPin() {
      armIdle()
      if (capTimer !== null) {
        clearTimeout(capTimer)
      }
      const left = Math.max(0, JUMP_MAX_MS - (Date.now() - pinnedAt.current))
      capTimer = setTimeout(release, left)
    }

    function onScroll() {
      if (pinned.current !== null) {
        // The jump is still moving the page: wait for it to stop.
        armIdle()
      } else {
        schedule()
      }
    }

    startJump.current = startPin
    // The list of sections changed while a choice was pinned: its timers went with
    // the old effect, so the pin gets new ones (the limit still counted from the
    // choice) rather than outliving the jump.
    if (pinned.current !== null) {
      startPin()
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('scrollend', release)
    window.addEventListener('resize', schedule)
    window.addEventListener('wheel', release, { passive: true })
    window.addEventListener('touchmove', release, { passive: true })
    window.addEventListener('keydown', release)

    // Content above a section (lists, forms) loads late and moves it.
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule())
    observer?.observe(document.body)

    schedule()
    return () => {
      startJump.current = null
      clearTimers()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('scrollend', release)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('wheel', release)
      window.removeEventListener('touchmove', release)
      window.removeEventListener('keydown', release)
      observer?.disconnect()
      if (frame !== 0) {
        window.cancelAnimationFrame(frame)
      }
    }
  }, [key])

  return [active, choose]
}
