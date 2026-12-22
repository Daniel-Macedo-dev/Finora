import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WishlistItemForm from './WishlistItemForm'

/**
 * A failed submit says what is wrong next to the field that is wrong, moves the
 * focus there and brings it into view; it does not leave a message at the foot
 * of a form that may be taller than the screen.
 */

const scrollIntoView = vi.fn()

function renderForm(onSubmit = vi.fn(), submitError: unknown = null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).endsWith('/settings') ? { baseCurrency: 'USD' } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WishlistItemForm
          busy={false}
          submitError={submitError}
          onSubmit={onSubmit}
          onCancel={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, onSubmit }
}

async function ready() {
  await waitFor(() => expect(screen.getByLabelText('Moeda')).toHaveValue('USD'))
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

beforeEach(() => {
  scrollIntoView.mockClear()
  // jsdom has no layout and no scrollIntoView.
  Element.prototype.scrollIntoView = scrollIntoView
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('wishlist item form — inline errors', () => {
  it('puts the empty-name error under the name field, focuses it and scrolls it into view', async () => {
    const { onSubmit } = renderForm()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar item' }))

    const name = screen.getByLabelText('Nome do item')
    const alert = screen.getByRole('alert')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(alert).toHaveTextContent('Informe o nome do item.')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name.closest('.field')).toContainElement(alert)
    expect(name).toHaveAttribute('aria-describedby', expect.stringContaining(alert.id))
    expect(name).toHaveFocus()
    expect(scrollIntoView).toHaveBeenCalled()
    // Not an error at the foot of the form.
    expect(alert.closest('.wishlist-form-foot')).toBeNull()
  })

  it('clears the name error as soon as the person types', async () => {
    renderForm()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar item' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    type('Nome do item', 'Camera')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Nome do item')).not.toHaveAttribute('aria-invalid')
  })

  it('puts a price error under its own field and focuses that field', async () => {
    const { onSubmit } = renderForm()
    await ready()
    type('Nome do item', 'Camera')
    type('Preço alvo (USD)', 'abc')
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar item' }))

    const target = screen.getByLabelText('Preço alvo (USD)')
    const reference = screen.getByLabelText('Preço de referência (USD)')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(target).toHaveAttribute('aria-invalid', 'true')
    expect(reference).not.toHaveAttribute('aria-invalid')
    expect(within(target.closest('.field') as HTMLElement).getByRole('alert')).toHaveTextContent(
      'Informe um valor numérico válido.',
    )
    expect(target).toHaveFocus()
  })

  it('marks the reference price on its own when only that one is wrong', async () => {
    renderForm()
    await ready()
    type('Nome do item', 'Camera')
    type('Preço de referência (USD)', 'xx')
    type('Preço alvo (USD)', '10')
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar item' }))
    const reference = screen.getByLabelText('Preço de referência (USD)')
    expect(reference).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Preço alvo (USD)')).not.toHaveAttribute('aria-invalid')
    expect(reference).toHaveFocus()
  })

  it('focuses the first wrong field when several are wrong', async () => {
    renderForm()
    await ready()
    type('Preço alvo (USD)', 'abc')
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar item' }))
    expect(screen.getByLabelText('Nome do item')).toHaveFocus()
    expect(screen.getAllByRole('alert')).toHaveLength(2)
  })

  it('keeps a server error in the sticky footer, where it stays in view', async () => {
    renderForm(vi.fn(), new Error('x'))
    await ready()
    const alert = screen.getByRole('alert')
    expect(alert.closest('.wishlist-form-foot')).not.toBeNull()
  })
})

describe('wishlist item form — layout contract', () => {
  it('pairs the two prices in one row', async () => {
    renderForm()
    await ready()
    const reference = screen.getByLabelText('Preço de referência (USD)')
    const target = screen.getByLabelText('Preço alvo (USD)')
    const pair = reference.closest('.wishlist-form-pair')
    expect(pair).not.toBeNull()
    expect(pair).toContainElement(target)
  })

  it('carries lang pt-BR, so the date field gets the Brazilian order where the browser honours it', async () => {
    const { container } = renderForm()
    await ready()
    expect(container.querySelector('form')).toHaveAttribute('lang', 'pt-BR')
    expect(screen.getByLabelText('Data desejada (opcional)')).toHaveAttribute('type', 'date')
  })

  it('puts the actions in the sticky footer', async () => {
    renderForm()
    await ready()
    const foot = screen.getByRole('button', { name: 'Adicionar item' }).closest('.wishlist-form-foot')
    expect(foot).not.toBeNull()
    expect(within(foot as HTMLElement).getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
  })
})
