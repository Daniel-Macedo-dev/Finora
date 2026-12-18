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
})

describe('useActiveSection', () => {
  const tops: Record<string, number> = {}
  let scrollTop = 0

  function Harness({ ids }: { ids: string[] }) {
    const [active, choose] = useActiveSection(ids)
    return (
      <div>
        <output aria-label="ativa">{active ?? 'nenhuma'}</output>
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
        vi.advanceTimersByTime(800)
      })
      await scrollTo({ a: -1950, b: -950, c: 50 }, 1950)
      await act(async () => {
        vi.advanceTimersByTime(800)
      })
      expect(screen.getByLabelText('ativa')).toHaveTextContent('c')

      // The reader moves on without a scrollend ever arriving.
      await scrollTo({ a: -50, b: 950, c: 1950 }, 50)
      await act(async () => {
        vi.advanceTimersByTime(1100)
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
      })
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
    expect(screen.getByLabelText('ativa')).toHaveTextContent('c')
  })

  it('removes its listeners and timers when it unmounts', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<Harness ids={['a', 'b', 'c']} />)
    await userEvent.click(screen.getByRole('button', { name: 'Ir para c' }))
    unmount()

    for (const [type, handler] of add.mock.calls) {
      if (['scroll', 'scrollend', 'wheel', 'touchmove', 'keydown', 'resize'].includes(type)) {
        expect(remove).toHaveBeenCalledWith(type, handler)
      }
    }
    expect(add.mock.calls.some(([type]) => type === 'scrollend')).toBe(true)
  })
})
