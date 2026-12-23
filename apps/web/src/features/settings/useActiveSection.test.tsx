import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickActiveSection, useActiveSection } from './useActiveSection'

/**
 * The page index marks the section the reader is in. It used to stay on an
 * earlier section while a long later one filled the screen; these tests hold it
 * to the scroll position instead.
 */

describe('pickActiveSection', () => {
  const sections = [
    { id: 'a', top: -1200 },
    { id: 'b', top: -300 },
    { id: 'c', top: 150 },
    { id: 'd', top: 900 },
  ]

  it('picks the last section whose top has passed the reading line', () => {
    expect(pickActiveSection(sections, 240, false)).toBe('c')
    expect(pickActiveSection(sections, 100, false)).toBe('b')
  })

  it('keeps a long section active while it fills the screen', () => {
    // "b" started far above the viewport and the next one is not up yet.
    expect(pickActiveSection([{ id: 'b', top: -3000 }, { id: 'c', top: 700 }], 240, false)).toBe('b')
  })

  it('marks the first section while the page is above all of them', () => {
    expect(pickActiveSection([{ id: 'a', top: 300 }, { id: 'b', top: 900 }], 240, false)).toBe('a')
  })

  it('marks the last section at the bottom of the page, even if it never reaches the line', () => {
    expect(pickActiveSection(sections, 240, true)).toBe('d')
  })

  it('marks nothing when there are no sections', () => {
    expect(pickActiveSection([], 240, false)).toBeNull()
    expect(pickActiveSection([], 240, true)).toBeNull()
  })

  it('keeps the first of two sections that share a top at or above the line', () => {
    const pair = [
      { id: 'a', top: -400 },
      { id: 'pair-1', top: 134.5 },
      { id: 'pair-2', top: 134.5 },
      { id: 'd', top: 900 },
    ]
    expect(pickActiveSection(pair, 240, false)).toBe('pair-1')
    // Tops within a pixel are the same top.
    expect(
      pickActiveSection([{ id: 'p1', top: 134 }, { id: 'p2', top: 134.8 }, { id: 'z', top: 900 }], 240, false),
    ).toBe('p1')
    // Past a pixel apart, the later one is a different section and wins.
    expect(
      pickActiveSection([{ id: 'p1', top: 134 }, { id: 'p2', top: 136 }, { id: 'z', top: 900 }], 240, false),
    ).toBe('p2')
  })

  it('marks the first section of the list when equal-top sections are all below the line', () => {
    const pair = [
      { id: 'pair-1', top: 400 },
      { id: 'pair-2', top: 400 },
      { id: 'c', top: 900 },
    ]
    expect(pickActiveSection(pair, 240, false)).toBe('pair-1')
  })

  it('treats a zero-height section as sharing the top of the next one: the first stays', () => {
    const sections = [
      { id: 'a', top: -300 },
      { id: 'empty', top: 100 },
      { id: 'next', top: 100 },
      { id: 'd', top: 700 },
    ]
    expect(pickActiveSection(sections, 240, false)).toBe('empty')
  })

  it('still marks the last section at the bottom of the page when the last two share a top', () => {
    const sections = [
      { id: 'a', top: -300 },
      { id: 'pair-1', top: 500 },
      { id: 'pair-2', top: 500 },
    ]
    expect(pickActiveSection(sections, 240, true)).toBe('pair-2')
  })
})

describe('useActiveSection', () => {
  const tops: Record<string, number> = {}
  let scrollTop = 0

  function Harness({ ids }: { ids: string[] }) {
    const [active, choose] = useActiveSection(ids)
    return (
      <div>
        <output aria-label="ativa">{active ?? 'nenhuma'}</output>
        <button type="button" onClick={() => choose('a')}>
          Ir para a
        </button>
        <button type="button" onClick={() => choose('c')}>
          Ir para c
        </button>
        <button type="button" onClick={() => choose('b')}>
          Ir para b
        </button>
        {ids.map((id) => (
          <section key={id} id={id} />
        ))}
      </div>
    )
  }

  /** Scrolls, then lets the hook's animation-frame measure run. */
  async function scrollTo(next: Record<string, number>, top: number) {
    Object.assign(tops, next)
    scrollTop = top
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
    })
  }

  beforeEach(() => {
    Object.assign(tops, { a: 0, b: 1000, c: 2000 })
    scrollTop = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { top: tops[this.id] ?? 0 } as DOMRect
    })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const root = document.documentElement
    Object.defineProperty(root, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(root, 'scrollTop', { get: () => scrollTop, configurable: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('marks the first section on arrival and follows the scroll', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    await scrollTo({ a: -900, b: 100, c: 1100 }, 900)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')

    // "c" is long: its top is far above the screen, and it stays the marked one.
    await scrollTo({ a: -1900, b: -900, c: -100 }, 1900)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    await scrollTo({ a: -2000, b: -1000, c: -200 }, 2000)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
  })

  it('lets the last section light up at the bottom of the page', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    // scrollTop + innerHeight reaches scrollHeight, but "c" starts below the line.
    await scrollTo({ a: -1900, b: 200, c: 500 }, 2200)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
  })

  /** Fires one window event and lets the hook's animation-frame measure run. */
  async function fire(type: string) {
    await act(async () => {
      window.dispatchEvent(new Event(type))
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
    })
  }

  it('holds a chosen link while the jump is still scrolling, and until the reader takes over', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    await userEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

    // The jump itself scrolls the page, passing other sections: no overruling.
    await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

    await fire('wheel')
    expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
  })

  it('follows scroll-only movement once the jump has ended (scrollbar drag, no wheel, touch or key)', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    await userEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
    await scrollTo({ a: -1900, b: -900, c: 100 }, 1900)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    await fire('scrollend')
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

    // The reader drags the scrollbar back up: only scroll events, no input events.
    await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
    await scrollTo({ a: -900, b: 100, c: 1100 }, 900)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
  })

  it('lets go of the choice about a second after the last scroll event when there is no scrollend', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))
    // Only after the first paint: waitFor itself runs on timers.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

      // The jump keeps scrolling: each event restarts the wait.
      await scrollTo({ a: -1900, b: -900, c: 100 }, 1900)
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
      // The last scroll event of the jump (the wait restarts from here), 200 ms in.
      await scrollTo({ a: -1950, b: -950, c: 50 }, 1950)
      await act(async () => {
        vi.advanceTimersByTime(900)
      })
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

      // No scrollend ever arrives: a second after that event the wait ends, and the
      // choice stays while the page stays where the jump left it.
      await act(async () => {
        vi.advanceTimersByTime(200)
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      })
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

      // The reader moves on from there (scrollbar drag, no wheel): it is followed.
      await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let the bottom-of-page rule overrule the choice mid-jump, only after it', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    await userEvent.click(screen.getByRole('button', { name: 'Ir para b' }))
    // The page is at its end (2200 + 800 >= 3000) while "b" is the chosen one.
    await scrollTo({ a: -1900, b: 60, c: 500 }, 2200)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')

    await fire('scrollend')
    // The jump landed here: the choice stays while the page stays put.
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')

    // Any later movement hands the decision back to the scroll position (the
    // bottom-of-page rule included).
    await scrollTo({ a: -1950, b: 40, c: 450 }, 2250)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
  })

  describe('after the jump a link started has landed', () => {
    // "b" is already above the reading line (0.3 * 800 = 240) where the jump
    // to "a" lands, as when two sections share a screen on a phone.
    const landing = { a: -100, b: 100, c: 900 }

    async function chooseAAndLand() {
      render(<Harness ids={['a', 'b', 'c']} />)
      await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))
      await scrollTo(landing, 100)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
      await userEvent.click(screen.getByRole('button', { name: 'Ir para a' }))
      await scrollTo(landing, 100)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
    }

    it('keeps the choice when the jump ends with scrollend, a resize, or a measure', async () => {
      await chooseAAndLand()

      await fire('scrollend')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
      await fire('resize')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
      // A jitter of 2 px or less is still the landing position.
      await scrollTo(landing, 102)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
    })

    it('follows the scroll position as soon as the page moves more than 2 px from the landing', async () => {
      await chooseAAndLand()
      await fire('scrollend')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')

      await scrollTo(landing, 103)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    })

    it('keeps the choice when the jump ends by the idle wait or by the cap', async () => {
      render(<Harness ids={['a', 'b', 'c']} />)
      await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await scrollTo(landing, 100)
        fireEvent.click(screen.getByRole('button', { name: 'Ir para a' }))
        await scrollTo(landing, 100)
        await act(async () => {
          vi.advanceTimersByTime(1100)
          await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
          await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        })
        expect(screen.getByLabelText('ativa')).toHaveTextContent('a')

        // Same through the cap: events every 300 ms never let the idle wait finish.
        fireEvent.click(screen.getByRole('button', { name: 'Ir para a' }))
        for (let elapsed = 0; elapsed < 1500; elapsed += 300) {
          await scrollTo(landing, 100)
          await act(async () => {
            vi.advanceTimersByTime(300)
          })
        }
        await act(async () => {
          await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
          await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        })
        expect(screen.getByLabelText('ativa')).toHaveTextContent('a')

        await scrollTo(landing, 300)
        expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
      } finally {
        vi.useRealTimers()
      }
    })

    it('lets the reader take over at once with the wheel, with no hold', async () => {
      await chooseAAndLand()

      await fire('wheel')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    })

    it('does not hold anything after a takeover followed by a scrollend', async () => {
      await chooseAAndLand()

      await fire('keydown')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
      await fire('scrollend')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    })
  })

  it('keeps a chosen section of an equal-top pair once the jump ends (no snap to the second)', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))

    // "b" and "c" sit side by side, so they share a top.
    await scrollTo({ a: -500, b: 134.5, c: 134.5 }, 500)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')

    await userEvent.click(screen.getByRole('button', { name: 'Ir para b' }))
    await scrollTo({ a: -520, b: 134.5, c: 134.5 }, 520)
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    await fire('scrollend')
    expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
  })

  it('ends the pin a fixed time after the choice even if scroll events keep coming', async () => {
    render(<Harness ids={['a', 'b', 'c']} />)
    await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

      // The reader is in "a" by position, and a scroll event comes every 300 ms.
      for (let elapsed = 300; elapsed <= 1200; elapsed += 300) {
        await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
        await act(async () => {
          vi.advanceTimersByTime(300)
        })
        expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
      }

      await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
      await act(async () => {
        vi.advanceTimersByTime(300)
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      })
      // 1500 ms have passed since the choice: the cap has ended the pin. The page
      // has not moved since, so the choice is held; the next movement is followed.
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
      await scrollTo({ a: -50, b: 950, c: 1950 }, 400)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('a')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('while the page is still loading', () => {
    /** The ids the hook scrolled to, in order. */
    let scrolled: string[] = []
    let pageHeight = 3000
    let resized: () => void = () => {}

    beforeEach(() => {
      scrolled = []
      pageHeight = 3000
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        get: () => pageHeight,
        configurable: true,
      })
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback
          }
          observe() {}
          disconnect() {}
        },
      )
      HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options) {
        expect(options).toEqual({ block: 'start' })
        scrolled.push(this.id)
        place(scrollTop + tops[this.id])
      }
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    })

    /** Puts the page at `next`: every section moves with it. */
    function place(next: number) {
      for (const id of Object.keys(tops)) {
        tops[id] -= next - scrollTop
      }
      scrollTop = next
    }

    /** The reader, or the jump of a link: the page moves and says so. */
    async function scrollPageTo(next: number) {
      place(next)
      await fire('scroll')
    }

    /** Content arrives above the sections named: the page gets taller. */
    async function grow(by: number, pushed: string[]) {
      pageHeight += by
      for (const id of pushed) {
        tops[id] += by
      }
      await act(async () => {
        resized()
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      })
    }

    async function arrive() {
      render(<Harness ids={['a', 'b', 'c']} />)
      await waitFor(() => expect(screen.getByLabelText('ativa')).toHaveTextContent('a'))
    }

    /** The click, then the single scroll the link itself makes. */
    async function jumpTo(id: 'b' | 'c') {
      fireEvent.click(screen.getByRole('button', { name: `Ir para ${id}` }))
      await scrollPageTo(scrollTop + tops[id])
    }

    it('scrolls the clicked section to the top again when a section above grows', async () => {
      await arrive()
      await jumpTo('c')

      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual(['c'])
      expect(tops.c).toBe(0)
      await fire('scroll')
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    })

    it('keeps doing so after the jump has ended, and keeps the section marked', async () => {
      await arrive()
      await jumpTo('b')
      await fire('scrollend')

      await grow(500, ['b', 'c'])
      await fire('scroll')
      await grow(200, ['b', 'c'])
      await fire('scroll')
      expect(scrolled).toEqual(['b', 'b'])
      expect(tops.b).toBe(0)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    })

    it('does not take a move the browser made along with the growth for the reader', async () => {
      await arrive()
      await jumpTo('b')
      await fire('scrollend')

      // Scroll anchoring: the page is taller and has moved before the observer runs.
      pageHeight += 300
      await scrollPageTo(scrollTop + 120)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
      await grow(0, [])
      expect(tops.b).toBe(0)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('b')
    })

    it.each(['wheel', 'touchmove', 'keydown'])(
      'leaves the page alone once the reader has scrolled (%s)',
      async (type) => {
        await arrive()
        await jumpTo('c')

        await fire(type)
        await grow(500, ['b', 'c'])
        expect(scrolled).toEqual([])
        expect(scrollTop).toBe(2000)
      },
    )

    it('leaves the page alone after a scrollbar drag while the jump is still held', async () => {
      await arrive()
      await jumpTo('c')

      // Scroll events only: a scrollbar sends no wheel, touch or key.
      await scrollPageTo(1200)
      await grow(500, ['b', 'c'])
      await fire('scrollend')
      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(1200)
    })

    it('leaves the page alone after a scrollbar drag once the jump has ended', async () => {
      await arrive()
      await jumpTo('c')
      await fire('scrollend')

      await scrollPageTo(1200)
      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(1200)
    })

    it('leaves the page alone after a drag that follows a link which did not move it', async () => {
      await arrive()
      await scrollPageTo(2000)
      // Already there: the link's jump produces no scroll event.
      fireEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
      await fire('scrollend')

      await scrollPageTo(1200)
      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(1200)
    })

    it('does not move the page when nothing was clicked', async () => {
      await arrive()
      await scrollPageTo(1000)

      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(1000)
    })

    it('does not move the page under a mouse press after the jump ended short of the top', async () => {
      await arrive()
      fireEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
      // The page is too short for "c" to reach the top.
      await scrollPageTo(1700)
      await fire('scrollend')

      // The press that opens something: the page gets taller below.
      await fire('pointerdown')
      await grow(500, [])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(1700)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    })

    it('does not move the page under a mouse press while the jump is still held', async () => {
      await arrive()
      await jumpTo('c')

      await fire('pointerdown')
      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])
      expect(scrollTop).toBe(2000)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    })

    it('follows growth again when a link is clicked after a mouse press', async () => {
      await arrive()
      await jumpTo('b')
      await fire('pointerdown')
      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual([])

      fireEvent.pointerDown(screen.getByRole('button', { name: 'Ir para c' }))
      await jumpTo('c')
      await grow(500, ['c'])
      expect(scrolled).toEqual(['c'])
      expect(tops.c).toBe(0)
    })

    it('goes to the second section when it is clicked before the first settles', async () => {
      await arrive()
      await jumpTo('b')
      await jumpTo('c')

      await grow(500, ['b', 'c'])
      expect(scrolled).toEqual(['c'])
      expect(tops.c).toBe(0)
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
    })
  })

  it('removes its listeners and timers when it unmounts', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<Harness ids={['a', 'b', 'c']} />)
    await userEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
    unmount()

    for (const [type, handler] of add.mock.calls) {
      if (
        ['scroll', 'scrollend', 'wheel', 'touchmove', 'keydown', 'resize', 'pointerdown'].includes(
          type,
        )
      ) {
        expect(remove).toHaveBeenCalledWith(type, handler)
      }
    }
    expect(add.mock.calls.some(([type]) => type === 'scrollend')).toBe(true)
    expect(add.mock.calls.some(([type]) => type === 'pointerdown')).toBe(true)
  })
})
