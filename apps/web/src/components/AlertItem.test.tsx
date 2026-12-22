import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { colourOf, colourRules } from '../test/cascade'
import { money } from '../test/money'
import AlertItem, { type AlertTone } from './AlertItem'
import { cssRules, declaredValue } from './cascadeForTests'
import Money from './Money'

const TONES: AlertTone[] = ['negative', 'warning', 'positive', 'info', 'neutral']

describe('AlertItem', () => {
  it.each(TONES)('carries the %s tone as data and the shared class', (tone) => {
    render(<AlertItem tone={tone}>Precisa de ação</AlertItem>)
    const item = screen.getByText('Precisa de ação')
    expect(item).toHaveAttribute('data-tone', tone)
    expect(item).toHaveClass('alert-item')
  })

  it('has no live-region role unless the caller asks for one', () => {
    render(<AlertItem tone="warning">Cotação antiga</AlertItem>)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each(['alert', 'status'] as const)('announces itself as a %s on request', (role) => {
    render(
      <AlertItem tone="negative" role={role}>
        Orçamento estourado
      </AlertItem>,
    )
    expect(screen.getByRole(role)).toHaveTextContent('Orçamento estourado')
  })

  it('renders as a list item inside a list', () => {
    render(
      <ul>
        <AlertItem tone="info" as="li">
          Nova cotação disponível
        </AlertItem>
      </ul>,
    )
    expect(screen.getByRole('listitem')).toHaveClass('alert-item')
  })

  it.each([
    ['index.css', 'components/AlertItem.css'],
    ['components/AlertItem.css', 'index.css'],
  ])('gives a link, a button and a .btn action a 44px target (%s first)', (...order) => {
    const rules = order.flatMap((path) => cssRules(path))
    render(
      <AlertItem tone="warning">
        <a href="/budgets">Ver orçamento</a>
        <button type="button">Ver</button>
        <button type="button" className="btn btn-secondary">
          Atualizar
        </button>
      </AlertItem>,
    )
    const link = screen.getByRole('link', { name: 'Ver orçamento' })
    for (const action of [link, ...screen.getAllByRole('button')]) {
      expect(declaredValue(action, 'min-height', rules), action.textContent!).toBe('var(--target-min)')
      expect(declaredValue(action, 'align-self', rules)).toBe('flex-start')
    }
    const button = screen.getByRole('button', { name: 'Atualizar' })
    expect(declaredValue(button, 'display', rules)).toBe('inline-flex')
    expect(declaredValue(button, 'justify-content', rules)).toBe('center')
  })

  it('composes a title, body text, an amount and a link, each in a readable ink', () => {
    const rules = colourRules('index.css', 'components/AlertItem.css')
    render(
      <AlertItem tone="negative">
        <strong>Precisa de ação</strong>
        <h3>Orçamento estourado: Alimentação</h3>
        <p>
          Passou <Money value={605.66} currency="BRL" /> do limite
        </p>
        <a href="/budgets">Ver orçamento</a>
      </AlertItem>,
    )
    // The words of the state are in the item, so the colour is never the only cue.
    expect(screen.getByText('Precisa de ação')).toBeInTheDocument()
    const title = screen.getByRole('heading', { name: 'Orçamento estourado: Alimentação' })
    expect(colourOf(title, rules)).toBe('var(--ink-primary)')
    const amount = screen.getByText(money('R$ 605,66'))
    expect(colourOf(amount.parentElement!, rules)).toBe('var(--ink-secondary)')
    // The amount takes the ink of the sentence it sits in, not the tone of the item.
    expect(colourOf(amount.querySelector('.money-int')!, rules)).toBe('var(--ink-secondary)')
    const link = screen.getByRole('link', { name: 'Ver orçamento' })
    expect(link).toHaveAttribute('href', '/budgets')
    expect(colourOf(link, rules)).toBe('var(--ink-primary)')
  })
})
