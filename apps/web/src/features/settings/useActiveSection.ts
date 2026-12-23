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
/** Px the page may drift from where a jump landed and still count as there. */
const LANDING_SLACK = 2

/**
 * Which section the reader is in, for the page index to mark. It follows the
 * scroll (see `pickActiveSection`).
 *
 * Choosing a link pins that section, but only for the length of the jump it
 * starts: while the page scrolls there, the pin keeps the sections it passes
 * (and the "bottom of the page" rule) from overruling the choice. The pin ends
 * on `scrollend`, or when no scroll event has come for a second (and in any
 * case a second and a half after the choice). The choice then stays marked while
 * the page stays where the jump landed (within 2 px): the landing may leave a
 * neighbour above the reading line, and the end of the jump must not undo the
 * click. Once the page moves from there (a scrollbar drag, anything that sends
 * no wheel, touch or key), the scroll position decides again. The reader taking
 * over with the wheel, a touch or a key gives the decision back at once, with no
 * hold. The pin never outlives the jump.
 *
 * While the choice is pinned or held, content that arrives late and resizes the
 * page does not push the chosen section away: it is scrolled to the top again.
 * That stops for good, until the next choice, once the reader scrolls by any
 * means or presses the pointer anywhere: what grows the page then is likely what
 * they pressed, and it must not move from under them. A press leaves the section
 * marked.
 */
export function useActiveSection(ids: readonly string[]): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(null)
  const pinned = useRef<string | null>(null)
  // When the pinned choice was made: the hard limit counts from here.
  const pinnedAt = useRef(0)
  // Set by the effect that owns the listeners and the timers; a link click calls it.
  const startJump = useRef<(() => void) | null>(null)
  // The choice of a jump that has ended, kept while the page stays where the jump
  // left it: where it landed may put an earlier-starting neighbour above the
  // reading line, and the end of the jump must not undo the click.
  const landed = useRef<{ id: string; scrollTop: number } | null>(null)
  // Set by a choice, null once the reader has scrolled or pressed: while set, the
  // page may be moved to keep the chosen section at the top. `at` is where it was last
  // seen for that choice, unknown until the jump is over or reports a scroll.
  const follow = useRef<{ at: { scrollTop: number; height: number } | null } | null>(null)
  const key = ids.join('|')

  const choose = useCallback((id: string) => {
    pinned.current = id
    pinnedAt.current = Date.now()
    landed.current = null
    follow.current = { at: null }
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

    function seeHere() {
      const root = document.scrollingElement ?? document.documentElement
      return { scrollTop: root.scrollTop, height: root.scrollHeight }
    }

    // A scrollbar drag sends nothing but scroll events, so the reader is told by
    // the position: it changed while the page kept its height. A change that comes
    // with another height is the layout's (the browser's scroll anchoring, a
    // shorter page clamping the scroll), not the reader's.
    function readerMoved() {
      if (follow.current === null) {
        return true
      }
      const here = seeHere()
      const at = follow.current.at
      if (at === null || at.height !== here.height) {
        follow.current.at = here
        return false
      }
      if (Math.abs(here.scrollTop - at.scrollTop) <= LANDING_SLACK) {
        return false
      }
      follow.current = null
      return true
    }

    // The page changed size: put the chosen section back at the top.
    function keepChoiceAtTop() {
      const id = pinned.current ?? landed.current?.id
      if (id === undefined || readerMoved()) {
        return
      }
      document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
      const here = seeHere()
      follow.current = { at: here }
      if (landed.current !== null) {
        landed.current.scrollTop = here.scrollTop
      }
    }

    function measure() {
      frame = 0
      if (pinned.current !== null) {
        return
      }
      const root = document.scrollingElement ?? document.documentElement
      if (landed.current !== null) {
        if (
          Math.abs(root.scrollTop - landed.current.scrollTop) <= LANDING_SLACK ||
          !readerMoved()
        ) {
          // Still where the jump left the page (a resize or a late layout
          // included), or moved by the layout alone: the choice stands.
          return
        }
        landed.current = null
      }
      const sections: SectionTop[] = []
      for (const id of order) {
        const element = document.getElementById(id)
        if (element) {
          sections.push({ id, top: element.getBoundingClientRect().top })
        }
      }
      const atBottom = root.scrollTop + window.innerHeight >= root.scrollHeight - BOTTOM_SLACK
      const next = pickActiveSection(sections, window.innerHeight * READING_LINE, atBottom)
      setActive((current) => (current === next ? current : next))
    }

    function schedule() {
      if (frame === 0) {
        frame = window.requestAnimationFrame(measure)
      }
    }

    // The jump is over (scrollend, idle wait, cap): the choice stays as the marked
    // one while the page stays where the jump left it; any later movement hands
    // the decision back to the scroll position.
    function endJump() {
      clearTimers()
      if (pinned.current !== null) {
        // Notes where a jump that sent no scroll event left the page.
        readerMoved()
        const root = document.scrollingElement ?? document.documentElement
        landed.current = { id: pinned.current, scrollTop: root.scrollTop }
        pinned.current = null
        setActive(landed.current.id)
        schedule()
      }
    }

    // The reader took over (wheel, touch, key): the scroll position decides at once.
    function takeOver() {
      clearTimers()
      follow.current = null
      if (pinned.current !== null || landed.current !== null) {
        pinned.current = null
        landed.current = null
        schedule()
      }
    }

    // A press is not a scroll: the choice stays marked, only the page stops being
    // moved. A press on an index link is followed by its click, which chooses again.
    function stopFollowing() {
      follow.current = null
    }

    function armIdle() {
      clearIdle()
      idleTimer = setTimeout(endJump, JUMP_IDLE_MS)
    }

    // Both timers start with the choice; only the idle one is restarted by scrolling.
    function startPin() {
      armIdle()
      if (capTimer !== null) {
        clearTimeout(capTimer)
      }
      const left = Math.max(0, JUMP_MAX_MS - (Date.now() - pinnedAt.current))
      capTimer = setTimeout(endJump, left)
    }

    function onScroll() {
      if (pinned.current !== null) {
        readerMoved()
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
    window.addEventListener('scrollend', endJump)
    window.addEventListener('resize', schedule)
    window.addEventListener('wheel', takeOver, { passive: true })
    window.addEventListener('touchmove', takeOver, { passive: true })
    window.addEventListener('keydown', takeOver)
    window.addEventListener('pointerdown', stopFollowing, { passive: true })

    // Content above a section (lists, forms) loads late and moves it.
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            keepChoiceAtTop()
            schedule()
          })
    observer?.observe(document.body)

    schedule()
    return () => {
      startJump.current = null
      clearTimers()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('scrollend', endJump)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('wheel', takeOver)
      window.removeEventListener('touchmove', takeOver)
      window.removeEventListener('keydown', takeOver)
      window.removeEventListener('pointerdown', stopFollowing)
      observer?.disconnect()
      if (frame !== 0) {
        window.cancelAnimationFrame(frame)
      }
    }
  }, [key])

  return [active, choose]
}
