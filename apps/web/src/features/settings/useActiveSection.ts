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
 * Which section the reader is in, for the page index to mark. It follows the
 * scroll (see `pickActiveSection`). Choosing a link pins that section until the
 * reader scrolls on their own, so a jump to a section near the end of the page
 * is not immediately overruled by the "bottom of the page" rule.
 */
export function useActiveSection(ids: readonly string[]): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(null)
  const pinned = useRef<string | null>(null)
  const key = ids.join('|')

  const choose = useCallback((id: string) => {
    pinned.current = id
    setActive(id)
  }, [])

  useEffect(() => {
    const order = key === '' ? [] : key.split('|')
    let frame = 0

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

    // The reader took over: from here on the scroll position decides again.
    function release() {
      if (pinned.current !== null) {
        pinned.current = null
        schedule()
      }
    }

    window.addEventListener('scroll', schedule, { passive: true })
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
      window.removeEventListener('scroll', schedule)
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
