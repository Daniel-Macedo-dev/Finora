import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Lost saves are remembered for as long as the module lives: each test gets its own.
let client: typeof import('./api')
let api: (typeof import('./api'))['api']
let ApiError: (typeof import('./api'))['ApiError']
let NetworkError: (typeof import('./api'))['NetworkError']
let NotSentError: (typeof import('./api'))['NotSentError']
let OfflineMutationError: (typeof import('./api'))['OfflineMutationError']
let UnconfirmedSaveError: (typeof import('./api'))['UnconfirmedSaveError']
let setOfflineUnlocked: (typeof import('../offline/session'))['setOfflineUnlocked']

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
  vi.resetModules()
  client = await import('./api')
  ;({ api, ApiError, NetworkError, NotSentError, OfflineMutationError, UnconfirmedSaveError } = client)
  ;({ setOfflineUnlocked } = await import('../offline/session'))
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

describe('a lost save tried again while the API has not answered since', () => {
  const post = () => api.post('/transactions', { amount: 1 })

  /** The write leaves, its answer is lost and the API stays out. */
  async function lose(write: () => Promise<unknown>) {
    // The CSRF request answers, so the write leaves even after an earlier loss.
    answer = loseWrites
    expect((await failure(write())).message).toBe(LOST)
    answer = down
  }

  it.each(WRITES)('still cannot tell, however many times, and sends nothing (%s)', async (_name, write) => {
    await lose(write)

    for (let repeat = 0; repeat < 3; repeat += 1) {
      const error = await failure(write())
      expect(error).toBeInstanceOf(UnconfirmedSaveError)
      expect(error.message).toBe(LOST)
    }
    expect(sent()).toHaveLength(1)
  })

  it('counts a lost body as a lost save', async () => {
    answer = (method) => (method === 'GET' ? json({}) : cutOff())
    await failure(post())
    answer = down

    expect((await failure(post())).message).toBe(LOST)
    expect(sent()).toHaveLength(1)
  })

  it('knows the save by its method and route, whatever the query', async () => {
    await lose(() => api.delete('/transactions/1?version=1'))

    expect((await failure(api.delete('/transactions/1?version=2'))).message).toBe(LOST)
  })

  it('remembers each lost save, not only the last one', async () => {
    await lose(post)
    answer = (method) => (method === 'GET' ? json({}) : down())
    // The CSRF request answers, so this one leaves and is lost too.
    expect((await failure(api.put('/goals/1', {}))).message).toBe(LOST)
    answer = down

    expect((await failure(post())).message).toBe(LOST)
    expect((await failure(api.put('/goals/1', {}))).message).toBe(LOST)
  })

  it.each([
    ['another route', () => api.post('/goals', {})],
    ['another record', () => api.put('/transactions/2', {})],
    ['another method on the same route', () => api.delete('/transactions')],
  ] as [string, () => Promise<unknown>][])('says nothing was saved for %s', async (_case, other) => {
    await lose(post)

    const error = await failure(other())

    expect(error).toBeInstanceOf(NotSentError)
    expect(error.message).toBe(NOT_SENT)
  })

  it.each([
    ['a read', () => api.get('/dashboard')],
    ['the probe', () => client.probeApi()],
    ['another save', () => api.post('/goals', {})],
    ['a save of another record', () => api.put('/transactions/2', {})],
  ] as [string, () => Promise<unknown>][])('keeps it after %s is answered', async (_case, ask) => {
    await lose(post)
    answer = () => json({})
    await ask()
    answer = down
    await failure(api.get('/dashboard'))
    calls = []

    expect((await failure(post())).message).toBe(LOST)
    expect(sent()).toEqual([])
  })

  it.each([
    ['success', () => json({ id: 1 })],
    ['a refusal', () => json({ detail: 'Valor recusado.' }, 422)],
  ])('forgets only the save whose method and route got an answer: %s', async (_case, reply) => {
    const goal = () => api.post('/goals', {})
    await lose(post)
    await lose(goal)
    answer = reply
    await post().catch(() => undefined)
    answer = down
    await failure(api.get('/dashboard'))

    expect((await failure(post())).message).toBe(NOT_SENT)
    expect((await failure(goal())).message).toBe(LOST)
  })

  it('says the same when the copy unlocked offline is what stops the repeat', async () => {
    await lose(post)
    setOfflineUnlocked(true)

    const repeat = await failure(post())
    const other = await failure(api.post('/goals', {}))
    setOfflineUnlocked(false)

    expect(repeat).toBeInstanceOf(UnconfirmedSaveError)
    expect(repeat.message).toBe(LOST)
    expect(other).toBeInstanceOf(OfflineMutationError)
    expect(sent()).toHaveLength(1)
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
