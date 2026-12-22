import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import useFocusAfterDelete from './useFocusAfterDelete'

function Harness({ busy, failed }: { busy: boolean; failed: boolean }) {
  const { headingRef } = useFocusAfterDelete(busy, true, failed)
  return failed || busy ? (
    <p>sem lista</p>
  ) : (
    <h2 ref={headingRef} tabIndex={-1}>
      Lista
    </h2>
  )
}

const heading = () => screen.getByRole('heading', { name: 'Lista' })

describe('useFocusAfterDelete', () => {
  it('moves a lost focus to the heading once the list is back', () => {
    const view = render(<Harness busy failed={false} />)
    view.rerender(<Harness busy={false} failed={false} />)

    expect(heading()).toHaveFocus()
  })

  it('drops the request when the list ends in error', () => {
    const view = render(<Harness busy failed={false} />)
    view.rerender(<Harness busy={false} failed />)
    view.rerender(<Harness busy={false} failed={false} />)

    expect(document.body).toHaveFocus()
  })

  it('keeps the request while the list is still on its way', () => {
    // A refetch of a list in error still says "failed" until it answers.
    const view = render(<Harness busy failed />)
    view.rerender(<Harness busy={false} failed={false} />)

    expect(heading()).toHaveFocus()
  })
})
