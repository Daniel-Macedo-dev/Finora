import { useCallback, useEffect, useRef, useState } from 'react'

/** A section's id and where its top edge sits relative to the viewport top. */
export interface SectionTop {
  id: string
  top: number
}

/**
 * The section the reader is in: the last one, in page order, whose top has
 * passed the reading line. Above the first section the first one is marked; at
 * the very bottom the last one is, even when it is too short to ever reach the
 * line (a short final section would otherwise never light up).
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
  for (const section of sections) {
    if (section.top <= readingLine) {
      current = section.id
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
 * Which section the reader is in, for the page index to mark. It follows the
 * scroll (see `pickActiveSection`).
 *
 * Choosing a link pins that section, but only for the length of the jump it
 * starts: while the page scrolls there, the pin keeps the sections it passes
 * (and the "bottom of the page" rule) from overruling the choice. The pin ends
 * on `scrollend`, or when no scroll event has come for a second, or as soon as
 * the reader takes over with the wheel, a touch or a key. Scrolling that sends
 * none of those (dragging the scrollbar) is therefore followed once the jump is
 * over; the pin never outlives the jump.
 */
export function useActiveSection(ids: readonly string[]): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(null)
  const pinned = useRef<string | null>(null)
  // Set by the effect that owns the listeners and the timer; a link click calls it.
  const startJump = useRef<(() => void) | null>(null)
  const key = ids.join('|')

  const choose = useCallback((id: string) => {
    pinned.current = id
    setActive(id)
    startJump.current?.()
  }, [])

  useEffect(() => {
    const order = key === '' ? [] : key.split('|')
    let frame = 0
    let idleTimer: ReturnType<typeof setTimeout> | null = null

    function clearIdle() {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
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
      clearIdle()
      if (pinned.current !== null) {
        pinned.current = null
        schedule()
      }
    }

    function armIdle() {
      clearIdle()
      idleTimer = setTimeout(release, JUMP_IDLE_MS)
    }

    function onScroll() {
      if (pinned.current !== null) {
        // The jump is still moving the page: wait for it to stop.
        armIdle()
      } else {
        schedule()
      }
    }

    startJump.current = armIdle
    // The list of sections changed while a choice was pinned: its timer went with
    // the old effect, so the pin gets a new one rather than outliving the jump.
    if (pinned.current !== null) {
      armIdle()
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
      clearIdle()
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
