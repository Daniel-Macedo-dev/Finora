import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import Money from './Money'
import Stat from './Stat'

describe('Stat', () => {
  it('is a term and its figure inside the list the page gives', () => {
    const { container } = render(
      <dl>
        <Stat label="Receitas">
          <Money value={10} currency="EUR" />
        </Stat>
      </dl>,
    )

    const stat = container.querySelector('dl > div')!
    expect([...stat.children].map((child) => child.tagName)).toEqual(['DT', 'DD'])
    expect(screen.getByRole('term')).toHaveTextContent('Receitas')
    expect(screen.getByRole('definition').textContent!.replace(/\s/g, ' ')).toBe('€ 10,00')
  })

  it('adds the className of the page to its root, beside its own look', () => {
    const { container } = render(
      <dl>
        <Stat label="Válidas" className="[&_dd]:text-xl">
          1
        </Stat>
        <Stat label="Lidas">2</Stat>
      </dl>,
    )

    const [given, plain] = container.querySelectorAll('dl > div')
    expect(given).toHaveClass('[&_dd]:text-xl', 'text-sm', 'text-muted-foreground')
    expect(plain).toHaveAttribute('class', 'text-sm text-muted-foreground')
  })

  it('adds the hint as a second description', () => {
    render(
      <dl>
        <Stat label="Saldo" hint="sem conversão">
          10
        </Stat>
      </dl>,
    )

    const definitions = screen.getAllByRole('definition')
    expect(definitions).toHaveLength(2)
    expect(definitions[1]).toHaveTextContent('sem conversão')
  })
})
