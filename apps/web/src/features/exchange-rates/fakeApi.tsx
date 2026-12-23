import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import ExchangeRatesPage from './ExchangeRatesPage'
import type { ExchangeRate, ImportPreview, ImportResult } from './types'

/**
 * A fake `/api/exchange-rates` that keeps its own state, so a create, an edit
 * or a delete is seen the way a user sees it: through the list the next request
 * returns. Test-only; synthetic data only.
 */

export interface Call {
  method: string
  path: string
  query: URLSearchParams
  body: Record<string, unknown> | null
  form: FormData | null
}

export interface Failure {
  status: number
  detail?: string
  code?: string
}

export interface FakeApi {
  calls: Call[]
  rates: ExchangeRate[]
  preview: ImportPreview
  importResult: ImportResult
  /** Answers the next write with this refusal, then goes back to normal. */
  failNext: Failure | null
  /** Answers every list request with this refusal until cleared. */
  failList: Failure | null
  /** The same, for the request of the latest rates only (`size=100`). */
  failLatest: Failure | null
  /** Holds every write until the returned function is called. */
  hold(): () => void
  /** Requests of one kind, in order. */
  callsTo(method: string, path: string): Call[]
}

export const EMPTY_PREVIEW: ImportPreview = {
  format: 'internal',
  totalRows: 0,
  valid: [],
  invalid: [],
  duplicates: [],
}

export const EMPTY_RESULT: ImportResult = {
  format: 'internal',
  totalRows: 0,
  created: 0,
  overwritten: 0,
  skipped: 0,
  duplicatesInFile: 0,
  invalid: 0,
}

export function rate(
  overrides: Partial<ExchangeRate> & Pick<ExchangeRate, 'id'>,
): ExchangeRate {
  return {
    from: 'USD',
    to: 'BRL',
    rateDate: '2026-12-05',
    rate: '5.4321000000',
    source: 'MANUAL',
    version: 0,
    ageDays: 0,
    freshness: 'FRESH',
    createdAt: '2026-12-05T10:00:00Z',
    updatedAt: '2026-12-05T10:00:00Z',
    ...overrides,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function refusal(failure: Failure): Response {
  return json(
    {
      title: 'Regra de negócio',
      status: failure.status,
      detail: failure.detail ?? 'O servidor recusou o pedido.',
      code: failure.code,
    },
    failure.status,
  )
}

/** The API always answers with ten places; the fake does the same. */
function tenPlaces(value: string): string {
  const [whole, fraction = ''] = value.split('.')
  return `${whole}.${fraction.padEnd(10, '0')}`
}

export function installApi(initial: ExchangeRate[] = []): FakeApi {
  const state: FakeApi = {
    calls: [],
    rates: initial.map((item) => ({ ...item })),
    preview: EMPTY_PREVIEW,
    importResult: EMPTY_RESULT,
    failNext: null,
    failList: null,
    failLatest: null,
    hold() {
      let release: () => void = () => undefined
      gate = new Promise<void>((resolve) => {
        release = () => {
          gate = null
          resolve()
        }
      })
      return release
    },
    callsTo(method, path) {
      return state.calls.filter((call) => call.method === method && call.path === path)
    },
  }
  let gate: Promise<void> | null = null
  let nextId = 1000

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const path = url.pathname.replace(/^\/api/, '')
      const method = (init?.method ?? 'GET').toUpperCase()
      if (path === '/auth/csrf') return json({})

      const form = init?.body instanceof FormData ? init.body : null
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      state.calls.push({ method, path, query: url.searchParams, body, form })

      if (method !== 'GET') {
        if (gate) await gate
        if (state.failNext) {
          const failure = state.failNext
          state.failNext = null
          return refusal(failure)
        }
      }

      const idMatch = /^\/exchange-rates\/(\d+)$/.exec(path)

      if (path === '/exchange-rates' && method === 'GET') {
        if (state.failList) return refusal(state.failList)
        const query = url.searchParams
        if (state.failLatest && query.get('size') === '100') return refusal(state.failLatest)
        const matching = state.rates
          .filter((item) => !query.get('from') || item.from === query.get('from'))
          .filter((item) => !query.get('to') || item.to === query.get('to'))
          .filter((item) => !query.get('dateFrom') || item.rateDate >= query.get('dateFrom')!)
          .filter((item) => !query.get('dateTo') || item.rateDate <= query.get('dateTo')!)
          .sort((a, b) => b.rateDate.localeCompare(a.rateDate) || b.id - a.id)
        const size = Number(query.get('size') ?? 20)
        const page = Number(query.get('page') ?? 0)
        return json({
          content: matching.slice(page * size, page * size + size),
          page,
          size,
          totalElements: matching.length,
          totalPages: Math.max(1, Math.ceil(matching.length / size)),
        })
      }

      if (path === '/exchange-rates' && method === 'POST' && body) {
        const created = rate({
          id: nextId++,
          from: body.from as CurrencyCode,
          to: body.to as CurrencyCode,
          rateDate: String(body.rateDate),
          rate: tenPlaces(String(body.rate)),
        })
        state.rates.push(created)
        return json(created, 201)
      }

      if (idMatch && method === 'PUT' && body) {
        const target = state.rates.find((item) => item.id === Number(idMatch[1]))
        if (!target) return refusal({ status: 404, detail: 'Cotação não encontrada.' })
        if (body.version !== target.version) {
          return refusal({
            status: 409,
            code: 'EXCHANGE_RATE_VERSION_CONFLICT',
            detail: 'A cotação foi alterada por outra operação.',
          })
        }
        target.rate = tenPlaces(String(body.rate))
        target.version += 1
        return json(target)
      }

      if (idMatch && method === 'DELETE') {
        const index = state.rates.findIndex((item) => item.id === Number(idMatch[1]))
        if (index < 0) return refusal({ status: 404, detail: 'Cotação não encontrada.' })
        state.rates.splice(index, 1)
        return new Response(null, { status: 204 })
      }

      // Like the API, both import routes answer with the format they read.
      const format = url.searchParams.get('format') ?? 'internal'

      if (path === '/exchange-rates/import/preview' && method === 'POST') {
        return json({ ...state.preview, format })
      }

      if (path === '/exchange-rates/import' && method === 'POST') {
        return json({ ...state.importResult, format })
      }

      return json({ detail: `Rota inesperada no teste: ${method} ${path}` }, 500)
    }),
  )
  return state
}

export function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ExchangeRatesPage />
    </QueryClientProvider>,
  )
}
