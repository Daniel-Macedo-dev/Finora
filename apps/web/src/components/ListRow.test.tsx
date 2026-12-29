import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import ListRow from './ListRow'
import Money from './Money'

const slot = (name: string) => document.querySelector(`[data-slot="list-row-${name}"]`)

describe('ListRow', () => {
  it('is a list item with only a title, and draws no empty slot', () => {
    render(
      <ul>
        <ListRow title="Mercado" />
      </ul>,
    )

    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent('Mercado')
    expect(slot('main')).toHaveTextContent('Mercado')
    expect(slot('detail')).toBeNull()
    expect(slot('note')).toBeNull()
    expect(row.children).toHaveLength(1)
  })

  it('draws every part it is given, in reading order, with the note across the row', () => {
    render(
      <ul>
        <ListRow
          lead={<span>marca</span>}
          title="Mercado"
          detail="ontem"
          columns={<span>Alimentação</span>}
          value={<Money value={-12.5} currency="USD" />}
          actions={<button type="button">Ações</button>}
          note={<p role="alert">Não foi possível excluir</p>}
        />
      </ul>,
    )

    const row = screen.getByRole('listitem')
    const text = row.textContent!.replace(/\s/g, ' ')
    const order = ['marca', 'Mercado', 'ontem', 'Alimentação', 'US$ 12,50', 'Ações', 'Não foi']
    const places = order.map((part) => text.indexOf(part))
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(places.every((place) => place >= 0)).toBe(true)
    expect(slot('detail')).toHaveTextContent('ontem')
    expect(slot('note')).toContainElement(screen.getByRole('alert'))
    expect(slot('note')).toHaveClass('col-span-full', 'basis-full')
  })

  it('puts the value at the end of the title line, free to wrap, only when asked', () => {
    render(
      <ul>
        <ListRow title={<span>Par</span>} value={<span>Taxa</span>} valueInTitle detail="ontem" />
        <ListRow title={<span>Outro</span>} value={<span>Fora</span>} />
      </ul>,
    )

    const [main, plain] = document.querySelectorAll('[data-slot="list-row-main"]')
    const line = screen.getByText('Par').parentElement!
    expect(line).toHaveClass('flex', 'flex-wrap', 'items-baseline', 'justify-between', 'gap-x-2')
    expect(line.parentElement).toBe(main)
    expect(screen.getByText('Taxa').parentElement).toBe(line)
    // Without the prop the value is a column of the row, after the title and detail.
    expect(plain).not.toContainElement(screen.getByText('Fora'))
    expect(screen.getByText('Outro').parentElement).toBe(plain)
    expect(screen.getAllByText('Taxa')).toHaveLength(1)
  })

  it('draws no note for an empty list of notes', () => {
    render(
      <ul>
        <ListRow title="Mercado" note={[]} />
      </ul>,
    )

    expect(slot('note')).toBeNull()
  })

  it("keeps the element's own props, and a page grid takes the place of the row layout", () => {
    render(
      <ListRow as="div" title="Mercado" className="page-row grid" style={{ order: 2 }} data-glide="" id="linha" />,
    )

    const row = document.getElementById('linha')!
    expect(row.tagName).toBe('DIV')
    expect(row).toHaveClass('page-row', 'grid', 'p-2', 'text-sm', 'border-b')
    expect(row).not.toHaveClass('flex')
    expect(row).toHaveAttribute('data-glide', '')
    expect(row.style.order).toBe('2')
  })

  it('lays itself out as one line when the page brings no grid', () => {
    render(<ListRow as="div" title="Mercado" id="linha" />)

    expect(document.getElementById('linha')).toHaveClass('flex', 'items-center', 'gap-x-2')
  })
})
