import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WishlistItemPage from './WishlistItemPage'

/** An item that cannot be read still leads back to the list. */

afterEach(() => {
  vi.unstubAllGlobals()
})

function openWith(status: number, detail: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ status, detail }), {
        status,
        headers: { 'Content-Type': 'application/problem+json' },
      }),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/wishlist/9']}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const wayBack = () => screen.getByRole('link', { name: 'Lista de desejos' })

describe('a wish that does not load', () => {
  it('404: says it no longer exists, offers no retry and keeps the way back', async () => {
    openWith(404, 'Item não encontrado.')

    expect(await screen.findByText('Este item não existe mais')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()
    expect(wayBack()).toHaveAttribute('href', '/wishlist')
  })

  it('any other failure: keeps the way back above the error and its retry', async () => {
    openWith(500, 'Falha sintética.')

    const retry = await screen.findByRole('button', { name: 'Tentar novamente' })
    expect(screen.getByText('Falha sintética.')).toBeInTheDocument()
    expect(wayBack()).toHaveAttribute('href', '/wishlist')
    expect(wayBack().compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
