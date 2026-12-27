import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import CategoryRuleManager from './CategoryRuleManager'
import type { CategoryRule } from './types'

/** The bin of a category rule asks before anything is removed. */

const rule: CategoryRule = {
  id: 5,
  active: true,
  transactionType: 'EXPENSE',
  accountId: null,
  accountName: null,
  matchField: 'DESCRIPTION',
  operation: 'CONTAINS',
  pattern: 'padaria',
  categoryId: 1,
  categoryName: 'Alimentação',
  priority: 100,
  matchCount: 0,
  lastUsedAt: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function pressBin() {
  const deletes: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'DELETE') {
        deletes.push(url)
        // Never answered: a second request would have every chance to leave.
        return new Promise<Response>(() => undefined)
      }
      const body = url.includes('/category-mapping-rules') ? [rule] : []
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
    }),
  )
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CategoryRuleManager onClose={onClose} />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  const bin = await screen.findByRole('button', { name: 'Excluir regra “padaria”' })
  await user.click(bin)
  return { user, bin, deletes, onClose }
}

const question = () => screen.getByRole('dialog', { name: 'Excluir regra' })
const asked = () => screen.queryByRole('dialog', { name: 'Excluir regra' })

describe('removing a category rule', () => {
  it('asks first, naming the rule, and sends nothing yet', async () => {
    const { deletes } = await pressBin()

    expect(question()).toHaveTextContent('Excluir a regra “padaria”?')
    expect(deletes).toEqual([])
  })

  it('sends nothing on Cancelar and gives the focus back to the bin', async () => {
    const { user, bin, deletes } = await pressBin()

    await user.click(within(question()).getByRole('button', { name: 'Cancelar' }))

    expect(asked()).not.toBeInTheDocument()
    expect(deletes).toEqual([])
    expect(bin).toHaveFocus()
  })

  it('sends one DELETE when the confirmation is pressed twice in a row', async () => {
    const { user, deletes } = await pressBin()

    await user.dblClick(within(question()).getByRole('button', { name: 'Excluir' }))

    expect(asked()).not.toBeInTheDocument()
    expect(deletes).toEqual([expect.stringContaining('/category-mapping-rules/5')])
  })

  it('closes only the question on Escape', async () => {
    const { deletes, onClose } = await pressBin()

    // jsdom has no native Escape: the key, then the `cancel` the browser raises on the top modal.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent(question(), new Event('cancel', { cancelable: true }))

    expect(asked()).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Regras de categoria' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(deletes).toEqual([])
  })
})
