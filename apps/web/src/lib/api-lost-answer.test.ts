import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, NetworkError, NotSentError, UnconfirmedSaveError } from './api'

/**
 * A save can be recorded while its answer is lost. The client is the one place
 * that tells that apart from a save that never left.
 */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const NOT_SENT = 'O Finora não respondeu: nada foi salvo.'
const UNANSWERED = 'O Finora não respondeu. Tente de novo em alguns segundos.'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The answer arrives, its body does not. */
function cutOff(): Response {
  const body = new ReadableStream({
    pull(controller) {
      controller.error(new TypeError('network error'))
    },
  })
  return new Response(body, { status: 200 })
}

/** Every request made, as "METHOD /path". */
let calls: string[] = []
/** What answers each request; a thrown error is a fetch that failed. */
let answer: (method: string, path: string) => Response

const sent = () => calls.filter((call) => !call.startsWith('GET '))
const down = () => {
  throw new TypeError('Failed to fetch')
}
/** Records nothing of the answer: the write leaves and the API stops. */
const loseWrites = (method: string) => (method === 'GET' ? json({}) : down())

const failure = (request: Promise<unknown>) =>
  request.then(
    () => {
      throw new Error('the request succeeded')
    },
    (error: unknown) => error as Error,
  )

beforeEach(async () => {
  calls = []
  answer = () => json({})
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = String(input).replace(/^\/api/, '')
      calls.push(`${method} ${path}`)
      return answer(method, path)
    }),
  )
  document.cookie = 'XSRF-TOKEN=token'
  // The API was last heard answering.
  await api.get('/dashboard')
  calls = []
})

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  vi.unstubAllGlobals()
})

const WRITES: [string, () => Promise<unknown>][] = [
  ['POST', () => api.post('/transactions', { amount: 1 })],
  ['PUT', () => api.put('/transactions/1', { amount: 1 })],
  ['PATCH', () => api.patch('/statement-imports/1', { accountId: 2 })],
  ['DELETE', () => api.delete('/transactions/1')],
  ['upload', () => api.postMultipart('/statement-imports', new FormData())],
]

describe('a write that was sent and got no answer', () => {
  it.each(WRITES)('says it cannot tell whether it was saved (%s)', async (_name, write) => {
    answer = loseWrites

    const error = await failure(write())

    expect(error.message).toBe(LOST)
    expect(error).toBeInstanceOf(UnconfirmedSaveError)
    expect(error).toBeInstanceOf(NetworkError)
    expect(sent()).toHaveLength(1)
  })

  it('says the same when the body of an ok answer does not arrive', async () => {
    answer = (method) => (method === 'GET' ? json({}) : cutOff())

    const error = await failure(api.post('/transactions', { amount: 1 }))

    expect(error.message).toBe(LOST)
    expect(error).toBeInstanceOf(UnconfirmedSaveError)
  })

  it('does not call an answer lost when its body arrived and is not JSON', async () => {
    answer = (method) => (method === 'GET' ? json({}) : new Response('not json', { status: 200 }))

    const error = await failure(api.post('/transactions', { amount: 1 }))

    expect(error).toBeInstanceOf(SyntaxError)
  })

  it.each([422, 500])('keeps the message of the server when it answers %i', async (status) => {
    answer = () => json({ detail: 'Valor recusado.' }, status)

    const error = await failure(api.post('/transactions', { amount: 1 }))

    expect(error).toBeInstanceOf(ApiError)
    expect(error.message).toBe('Valor recusado.')
  })

  it('keeps the text of a read', async () => {
    answer = down

    const error = await failure(api.get('/transactions'))

    expect(error.message).toBe(UNANSWERED)
    expect(error).not.toBeInstanceOf(UnconfirmedSaveError)
  })
})

describe('a write that never left', () => {
  it.each(WRITES)('is not sent when the CSRF request fails (%s)', async (_name, write) => {
    document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    answer = down

    const error = await failure(write())

    expect(error.message).toBe(NOT_SENT)
    expect(error).toBeInstanceOf(NotSentError)
    expect(error).toBeInstanceOf(NetworkError)
    expect(calls).toEqual(['GET /auth/csrf'])
  })

  it('is not sent while the connection is known to be out, even with the token at hand', async () => {
    answer = down
    await failure(api.get('/transactions'))
    calls = []

    const error = await failure(api.post('/transactions', { amount: 1 }))

    expect(error.message).toBe(NOT_SENT)
    expect(sent()).toEqual([])
  })

  it('is sent once the API answers again', async () => {
    answer = down
    await failure(api.get('/transactions'))
    answer = () => json({ id: 1 })

    await expect(api.post('/transactions', { amount: 1 })).resolves.toEqual({ id: 1 })

    expect(sent()).toEqual(['POST /transactions'])
  })
})

describe('requests that keep their own words', () => {
  it.each([
    ['login', () => api.post('/auth/login', {})],
    ['sign-up', () => api.post('/auth/register', {})],
    ['recovery', () => api.post('/auth/recover', {})],
    ['password change', () => api.post('/profile/password', {})],
    ['offline queue', () => api.post('/offline-sync/mutations', {})],
    ['conversion preview', () => api.post('/legacy-conversions/preview', {})],
    ['rate import preview', () => api.postMultipart('/exchange-rates/import/preview?format=ptax', new FormData())],
    ['export', () => api.postBlob('/exports/all.json')],
  ] as [string, () => Promise<unknown>][])('%s says what it said before', async (_name, request) => {
    answer = loseWrites
    const lost = await failure(request())

    document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    answer = down
    const unreachable = await failure(request())

    for (const error of [lost, unreachable]) {
      expect(error.message).toBe(UNANSWERED)
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).not.toBeInstanceOf(UnconfirmedSaveError)
    }
  })
})
