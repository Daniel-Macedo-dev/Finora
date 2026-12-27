import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CategoryRuleManager from './CategoryRuleManager'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'

/**
 * A form opened after a save was left unanswered is free: here the category
 * rules, whose dialog stays mounted between openings. Synthetic data.
 */

const rule = (id: number, pattern: string) => ({
  id, pattern, active: true, transactionType: 'EXPENSE', accountId: null, accountName: null,
  matchField: 'DESCRIPTION', operation: 'CONTAINS', categoryId: 1, categoryName: 'Alimentação',
  priority: 100, matchCount: 0, lastUsedAt: null,
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Each rule write, held until the test refuses it. */
const writes: Array<() => Promise<void>> = []

function stubApi() {
  writes.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if ((init?.method ?? 'GET') !== 'GET') {
        return new Promise<Response>((resolve) => {
          writes.push(() => act(async () => {
            resolve(json({ detail: 'Recusado.' }, 409))
            await new Promise((done) => setTimeout(done, 0))
          }))
        })
      }
      if (url.includes('/category-mapping-rules')) return json([rule(5, 'padaria'), rule(6, 'mercado')])
      if (url.includes('/categories')) {
        return json([{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }])
      }
      return json([])
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

function Rules() {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Regras de categoria</button>
      <CategoryRuleManager open={open} onClose={() => setOpen(false)} />
    </>
  )
}

type User = ReturnType<typeof userEvent.setup>

const click = (user: User, name: string) => user.click(screen.getByRole('button', { name }))
const editRule = async (user: User, index: number) =>
  user.click((await screen.findAllByRole('button', { name: 'Editar' }))[index])

async function sendEdit(user: User) {
  await editRule(user, 0)
  await click(user, 'Salvar regra')
}

async function sendCreate(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Nova regra' }))
  await user.type(screen.getByLabelText('Texto da regra'), 'feira')
  const category = screen.getByLabelText('Categoria')
  await within(category).findByRole('option', { name: 'Alimentação' })
  await user.selectOptions(category, '1')
  await click(user, 'Criar regra')
}

describe('a rule form opened after leaving a save unanswered', () => {
  describe.each([
    ['an edit', sendEdit, 'Regra “padaria” não foi salva: Recusado.'],
    ['a creation', sendCreate, 'Regra “feira” não foi criada: Recusado.'],
  ])('%s', (_what, send, refusal) => {
    it.each(['Cancelar', 'Fechar'])('left by %s: is free, and that answer still shows', async (way) => {
      stubApi()
      const user = userEvent.setup()
      render(
        <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
          <ConnectionProvider>
            <MemoryRouter>
              <Rules />
            </MemoryRouter>
          </ConnectionProvider>
        </QueryClientProvider>,
      )
      await send(user)
      await waitFor(() => expect(writes).toHaveLength(1))
      act(() => reportApiReachability(false))
      await click(user, way)
      act(() => reportApiReachability(true))
      if (way === 'Fechar') await click(user, 'Regras de categoria')

      await editRule(user, 1)

      expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Salvar regra' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeEnabled()
      await click(user, 'Cancelar')
      expect(writes).toHaveLength(1)
      await writes[0]()
      expect(await screen.findByRole('alert')).toHaveTextContent(refusal)
    })
  })
})
