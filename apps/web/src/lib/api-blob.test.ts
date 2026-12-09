import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, NetworkError, OfflineMutationError } from './api'
import { setOfflineUnlocked } from '../offline/session'

/**
 * The file-download helpers sit on the same request path as the JSON methods:
 * same offline guard, same CSRF double-submit, same error normalisation. Only
 * the success read differs (a Blob and the server's file name).
 */

function csvResponse(headers: Record<string, string> = {}): Response {
  return new Response('id,type\n1,EXPENSE\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv', ...headers },
  })
}

function problem(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

function headerOf(call: unknown[], name: string): string | undefined {
  const init = call[1] as RequestInit
  return (init.headers as Record<string, string>)[name]
}

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=token-123; path=/'
})

afterEach(() => {
  setOfflineUnlocked(false)
  document.cookie = 'XSRF-TOKEN=; path=/; max-age=0'
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('api.postBlob', () => {
  it('sends a POST with the CSRF header and asks for any media type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(csvResponse())
    vi.stubGlobal('fetch', fetchMock)

    await api.postBlob('/exports/transactions.csv')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const call = fetchMock.mock.calls[0]
    expect(call[0]).toBe('/api/exports/transactions.csv')
    expect((call[1] as RequestInit).method).toBe('POST')
    expect((call[1] as RequestInit).credentials).toBe('same-origin')
    expect(headerOf(call, 'X-XSRF-TOKEN')).toBe('token-123')
    // The server answers text/csv or application/json files, not JSON problems.
    expect(headerOf(call, 'Accept')).toBe('*/*')
  })

  it('returns the body as a Blob together with the file name', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          csvResponse({ 'Content-Disposition': 'attachment; filename="finora-transactions-2026-12-09.csv"' }),
        ),
    )

    const result = await api.postBlob('/exports/transactions.csv')

    expect(result.filename).toBe('finora-transactions-2026-12-09.csv')
    expect(result.blob.type).toBe('text/csv')
    expect(await result.blob.text()).toBe('id,type\n1,EXPENSE\n')
  })

  it('sends a JSON body when one is given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(csvResponse())
    vi.stubGlobal('fetch', fetchMock)

    await api.postBlob('/exports/all.json', { note: 'x' })

    const call = fetchMock.mock.calls[0]
    expect(headerOf(call, 'Content-Type')).toBe('application/json')
    expect((call[1] as RequestInit).body).toBe(JSON.stringify({ note: 'x' }))
  })

  it('turns a 403 ProblemDetail into an ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        problem(403, { title: 'Acesso negado', detail: 'Token CSRF ausente ou inválido.' }),
      ),
    )

    const error = await api.postBlob('/exports/accounts.csv').catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(403)
    expect((error as ApiError).message).toBe('Token CSRF ausente ou inválido.')
  })

  it('turns a 422 ProblemDetail into an ApiError with its detail and code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        problem(422, {
          title: 'Regra de negócio violada',
          detail: 'Não foi possível gerar a exportação.',
          code: 'EXPORT_REFUSED',
        }),
      ),
    )

    const error = (await api
      .postBlob('/exports/goals.csv')
      .catch((caught: unknown) => caught)) as ApiError

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(422)
    expect(error.message).toBe('Não foi possível gerar a exportação.')
    expect(error.code).toBe('EXPORT_REFUSED')
  })

  it('refuses while the vault is open offline and never touches the network', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    setOfflineUnlocked(true)

    await expect(api.postBlob('/exports/transactions.csv')).rejects.toBeInstanceOf(
      OfflineMutationError,
    )

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('wraps a connection failure in NetworkError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))

    await expect(api.postBlob('/exports/wishlist.csv')).rejects.toBeInstanceOf(NetworkError)
  })

  it('answers null for the file name when the header is absent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(csvResponse()))

    const result = await api.postBlob('/exports/transactions.csv')

    expect(result.filename).toBeNull()
  })
})

describe('api.getBlob', () => {
  it('sends a GET with no CSRF header, even when the cookie exists', async () => {
    const fetchMock = vi.fn().mockResolvedValue(csvResponse())
    vi.stubGlobal('fetch', fetchMock)

    await api.getBlob('/reports/annual.csv?year=2026')

    const call = fetchMock.mock.calls[0]
    expect(call[0]).toBe('/api/reports/annual.csv?year=2026')
    expect((call[1] as RequestInit).method ?? 'GET').toBe('GET')
    expect(headerOf(call, 'X-XSRF-TOKEN')).toBeUndefined()
    expect(headerOf(call, 'Accept')).toBe('*/*')
  })

  it('still reads while the vault is open offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(csvResponse()))
    setOfflineUnlocked(true)

    await expect(api.getBlob('/reports/annual.csv')).resolves.toMatchObject({ filename: null })
  })

  it('turns an error response into an ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(problem(422, { title: 'Dados inválidos', detail: 'Ano inválido.' })),
    )

    const error = (await api.getBlob('/reports/annual.csv').catch((e: unknown) => e)) as ApiError

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(422)
    expect(error.message).toBe('Ano inválido.')
  })

  it('wraps a connection failure in NetworkError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))

    await expect(api.getBlob('/reports/annual.csv')).rejects.toBeInstanceOf(NetworkError)
  })
})

describe('file name from Content-Disposition', () => {
  async function filenameFor(disposition: string | null): Promise<string | null> {
    const headers: Record<string, string> = disposition
      ? { 'Content-Disposition': disposition }
      : {}
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(csvResponse(headers)))
    return (await api.getBlob('/anything')).filename
  }

  it('reads a plain token', async () => {
    expect(await filenameFor('attachment; filename=export.csv')).toBe('export.csv')
  })

  it('reads a quoted name, spaces included', async () => {
    expect(await filenameFor('attachment; filename="meus dados.csv"')).toBe('meus dados.csv')
  })

  it('reads an RFC 5987 name and decodes it', async () => {
    expect(
      await filenameFor("attachment; filename*=UTF-8''finora-cart%C3%B5es-2026-12-09.csv"),
    ).toBe('finora-cartões-2026-12-09.csv')
  })

  it('prefers the RFC 5987 name over the plain fallback next to it', async () => {
    expect(
      await filenameFor('attachment; filename="fallback.csv"; filename*=UTF-8\'\'real%20name.csv'),
    ).toBe('real name.csv')
  })

  it('answers null for a disposition without a name', async () => {
    expect(await filenameFor('attachment')).toBeNull()
  })

  it('keeps only the last path segment, so a name cannot point outside Downloads', async () => {
    expect(await filenameFor('attachment; filename="../../etc/passwd.csv"')).toBe('passwd.csv')
  })
})
