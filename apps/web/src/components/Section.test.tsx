import { createRef } from 'react'
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import Section from './Section'

describe('Section', () => {
  it('is a region named by its heading, at level 2, with its content', () => {
    render(
      <Section title="Contas">
        <p>conteúdo</p>
      </Section>,
    )

    const region = screen.getByRole('region', { name: 'Contas' })
    const heading = within(region).getByRole('heading', { level: 2, name: 'Contas' })
    expect(heading).not.toHaveClass('visually-hidden')
    expect(within(region).getByText('conteúdo')).toBeInTheDocument()
    // Nothing is drawn for what was not given.
    expect(region.querySelectorAll('p')).toHaveLength(1)
    expect(within(region).queryByRole('button')).not.toBeInTheDocument()
  })

  it('draws the description and the actions it is given', () => {
    render(
      <Section title="Contas" description="Onde o dinheiro está." actions={<button type="button">Nova</button>}>
        <p>conteúdo</p>
      </Section>,
    )

    const region = screen.getByRole('region', { name: 'Contas' })
    expect(within(region).getByText('Onde o dinheiro está.')).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: 'Nova' })).toBeInTheDocument()
  })

  // The reset would take the underline and the colour of a page's own link.
  it('leaves a link in the description outside the kit reset', () => {
    render(
      <Section title="Contas" description={<a href="/contas">Ver todas</a>}>
        <p>conteúdo</p>
      </Section>,
    )

    expect(screen.getByRole('link', { name: 'Ver todas' }).closest('[data-kit]:not([data-kit="self"])')).toBeNull()
    // The part's own heading and paragraph still take it.
    expect(screen.getByRole('heading', { name: 'Contas' })).toHaveAttribute('data-kit', 'self')
    expect(screen.getByRole('link', { name: 'Ver todas' }).parentElement).toHaveAttribute('data-kit', 'self')
  })

  it('takes the level and the heading id it is given', () => {
    render(
      <Section title="Arquivadas" level={3} headingId="arquivadas">
        <p>conteúdo</p>
      </Section>,
    )

    const heading = screen.getByRole('heading', { level: 3, name: 'Arquivadas' })
    expect(heading).toHaveAttribute('id', 'arquivadas')
    expect(screen.getByRole('region', { name: 'Arquivadas' })).toHaveAttribute('aria-labelledby', 'arquivadas')
  })

  it('names two sections apart without ids from the page', () => {
    render(
      <>
        <Section title="Um">a</Section>
        <Section title="Dois">b</Section>
      </>,
    )

    expect(screen.getByRole('region', { name: 'Um' })).toHaveTextContent('a')
    expect(screen.getByRole('region', { name: 'Dois' })).toHaveTextContent('b')
  })

  it('puts the className of the page on its root, and none without one', () => {
    render(
      <>
        <Section title="Um" className="border-t pt-4">
          a
        </Section>
        <Section title="Dois">b</Section>
        <Section title="Três" titleHidden className="pt-4">
          c
        </Section>
      </>,
    )

    expect(screen.getByRole('region', { name: 'Um' })).toHaveAttribute('class', 'border-t pt-4')
    expect(screen.getByRole('region', { name: 'Dois' })).not.toHaveAttribute('class')
    expect(screen.getByRole('region', { name: 'Três' })).toHaveAttribute('class', 'pt-4')
  })

  it('hides the heading from view only, and lets it take the focus', () => {
    const ref = createRef<HTMLHeadingElement>()
    render(
      <Section title="Lista" titleHidden headingRef={ref}>
        <p>conteúdo</p>
      </Section>,
    )

    const heading = screen.getByRole('heading', { name: 'Lista' })
    expect(heading).toHaveClass('visually-hidden')
    // A child of the region itself: page sheets ring the panel around it.
    expect(heading.parentElement).toBe(screen.getByRole('region', { name: 'Lista' }))
    expect(ref.current).toBe(heading)
    ref.current?.focus()
    expect(heading).toHaveFocus()
  })
})
