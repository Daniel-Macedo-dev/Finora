import { useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The sync screen before there is a copy, and while that is still being found out. */

const vault = vi.hoisted(() => ({
  state: 'ABSENT',
  entries: [] as unknown[],
  counts: { total: 0, pending: 0, blocked: 0, syncing: 0, conflicts: 0, retryable: 0, permanent: 0 },
  error: null as string | null,
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

const { default: OfflineSyncPage } = await import('./OfflineSyncPage')
const { ConnectionProvider } = await import('../../offline/connection')

/** Stands for Configurações, whose index is drawn a moment after the address changes. */
function LateSettings({ pressed }: { pressed: (() => void) | null }) {
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setDrawn(true), 30)
    return () => window.clearTimeout(timer)
  }, [])
  return drawn && pressed ? <a href="#settings-offline" onClick={pressed}>Acesso offline</a> : null
}

function renderAt(pressed: (() => void) | null = null) {
  window.history.pushState(null, '', '/offline-sync')
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConnectionProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/offline-sync" element={<OfflineSyncPage />} />
            <Route path="/settings" element={<LateSettings pressed={pressed} />} />
          </Routes>
        </BrowserRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

const link = () => screen.getByRole('link', { name: 'Abrir Acesso offline' })

beforeEach(() => {
  vault.state = 'ABSENT'
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the sync screen with no offline copy', () => {
  it('says offline access was never turned on, not that a copy is locked', () => {
    renderAt()

    expect(screen.getByRole('heading', { name: 'O acesso offline não está ativado' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'Não há cópia offline nem alterações guardadas neste computador. Para consultar seus dados sem o Finora responder, ative o acesso offline em Configurações.',
      ),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/bloqueada|servidor/)
    expect(link()).toHaveAttribute('href', '/settings#settings-offline')
  })

  it('presses the section link of Configurações once it is drawn', async () => {
    const pressed = vi.fn()
    renderAt(pressed)

    fireEvent.click(link())

    await waitFor(() => expect(pressed).toHaveBeenCalledTimes(1))
    expect(window.location.pathname + window.location.hash).toBe('/settings#settings-offline')
  })

  it('gives up on a section that takes too long to appear', async () => {
    vi.useFakeTimers()
    renderAt()
    fireEvent.click(link())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    const late = document.createElement('a')
    late.href = '#settings-offline'
    const pressed = vi.fn()
    late.addEventListener('click', pressed)
    await act(async () => {
      document.body.append(late)
    })

    expect(pressed).not.toHaveBeenCalled()
    late.remove()
  })

  it('claims neither a locked copy nor a missing one while it is still checking', () => {
    vault.state = 'LOADING'
    renderAt()

    expect(
      screen.getByRole('heading', { name: 'Verificando a cópia offline deste computador…' }),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/bloqueada|não está ativado/)
  })
})
