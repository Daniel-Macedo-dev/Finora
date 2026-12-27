import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { isSaveUnanswered } from '../../components/dialogBusy'
import { AUTH_ME_KEY } from '../auth/api'
import { useKeptOnScreen } from './useKeptOnScreen'

const WAITS = [
  ['saving', { saving: true, doubt: false }],
  ['doubt', { saving: false, doubt: true }],
] as const

const OVER = { saving: false, doubt: false }

function renderKept(initialProps: { saving: boolean; doubt: boolean }) {
  const client = new QueryClient()
  const hook = renderHook(({ saving, doubt }) => useKeptOnScreen(saving, doubt), {
    initialProps,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  const failSession = () =>
    client.getQueryCache()
      .build(client, { queryKey: AUTH_ME_KEY })
      .setState({ status: 'error', error: new Error('unread') })
  return { ...hook, failSession }
}

describe('a wait on a line and a failed session check', () => {
  it.each(WAITS)('keeps the screen when %s ends in the same render the check fails', (_, waiting) => {
    const { rerender, unmount, failSession } = renderKept(waiting)
    expect(isSaveUnanswered()).toBe(true)

    act(() => {
      failSession()
      rerender(OVER)
    })

    expect(isSaveUnanswered()).toBe(true)
    unmount()
    expect(isSaveUnanswered()).toBe(false)
  })

  it.each(WAITS)('holds nothing when %s ended in an earlier render than the failure', (_, waiting) => {
    const { rerender, failSession } = renderKept(waiting)
    act(() => rerender(OVER))

    act(() => {
      failSession()
      rerender(OVER)
    })

    expect(isSaveUnanswered()).toBe(false)
  })
})
