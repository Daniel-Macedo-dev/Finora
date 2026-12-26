import { act, render, screen } from '@testing-library/react'
import type { RegisterSWOptions } from 'vite-plugin-pwa/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PwaProvider, usePwa } from './PwaProvider.tsx'

const registration = vi.hoisted(() => ({ options: undefined as RegisterSWOptions | undefined }))

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: RegisterSWOptions) => {
    registration.options = options
    return { needRefresh: [false, vi.fn()], updateServiceWorker: vi.fn() }
  },
}))

function Probe() {
  return <output>{String(usePwa().serviceWorkerReady)}</output>
}

describe('PwaProvider', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker')
    vi.unstubAllGlobals()
  })

  it('only says the service worker is ready once it is active, not once it is registered', async () => {
    let activate!: () => void
    const ready = new Promise<void>((resolve) => {
      activate = resolve
    })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready } })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    render(
      <PwaProvider>
        <Probe />
      </PwaProvider>,
    )

    await act(async () => registration.options?.onRegisteredSW?.('/sw.js', undefined))
    expect(screen.getByRole('status')).toHaveTextContent('false')

    await act(async () => activate())
    expect(screen.getByRole('status')).toHaveTextContent('true')
  })
})
