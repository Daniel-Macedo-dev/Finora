import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Pagination from './Pagination'

const previous = () => screen.getByRole('button', { name: 'Anterior' })
const next = () => screen.getByRole('button', { name: 'Próxima' })

function renderPage(page: number) {
  const onChange = vi.fn()
  render(<Pagination page={page} totalPages={3} onChange={onChange} />)
  return onChange
}

describe('Pagination', () => {
  it.each([0, 1])('draws nothing with %i page', (totalPages) => {
    const { container } = render(<Pagination page={0} totalPages={totalPages} onChange={() => undefined} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('is a navigation that only reads, and counts pages from 1', () => {
    renderPage(0)

    const nav = screen.getByRole('navigation', { name: 'Paginação' })
    expect(nav).toHaveAttribute('data-reads-only')
    expect(nav).toHaveAttribute('data-kit', '')
    expect(nav).toHaveTextContent('Página 1 de 3')
  })

  it('goes only forward on the first page', async () => {
    const user = userEvent.setup()
    const onChange = renderPage(0)

    expect(previous()).toBeDisabled()
    await user.click(next())
    expect(onChange).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('goes both ways on a middle page', async () => {
    const user = userEvent.setup()
    const onChange = renderPage(1)

    await user.click(previous())
    await user.click(next())
    expect(onChange.mock.calls).toEqual([[0], [2]])
    expect(screen.getByText('Página 2 de 3')).toBeInTheDocument()
  })

  it('goes only back on the last page', async () => {
    const user = userEvent.setup()
    const onChange = renderPage(2)

    expect(next()).toBeDisabled()
    await user.click(previous())
    expect(onChange).toHaveBeenCalledExactlyOnceWith(1)
  })
})
