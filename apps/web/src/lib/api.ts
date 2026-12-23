/**
 * Central API client. All server communication goes through here so base URL,
 * session credentials, CSRF handling and error normalization live in one place.
 *
 * Authentication model: HttpOnly session cookie (FINORA_SESSION) managed by
 * the browser + CSRF double-submit (XSRF-TOKEN cookie echoed back in the
 * X-XSRF-TOKEN header on unsafe methods). Nothing auth-related ever touches
 * localStorage.
 */

import { reportApiReachability } from '../offline/connection'
import { isOfflineUnlocked, sessionStamp } from '../offline/session'
import { isDesktopApp } from './desktop'

const BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? '/api'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export interface FieldError {
  field: string
  message: string
}

/** Normalized API error carrying the backend's ProblemDetail payload. */
export class ApiError extends Error {
  readonly status: number
  readonly title: string
  readonly code?: string
  readonly fieldErrors: FieldError[]

  constructor(
    status: number,
    title: string,
    detail: string,
    code?: string,
    fieldErrors: FieldError[] = [],
  ) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.title = title
    this.code = code
    this.fieldErrors = fieldErrors
  }

  get isUnauthenticated(): boolean {
    return this.status === 401
  }
}

/** Error thrown when the API cannot be reached at all. */
export class NetworkError extends Error {
  constructor(message = 'O Finora não respondeu. Tente de novo em alguns segundos.') {
    super(message)
    this.name = 'NetworkError'
  }
}

/** A write that never left this window: the API was not there to take it. */
export class NotSentError extends NetworkError {
  constructor() {
    super('O Finora não respondeu: nada foi salvo.')
    this.name = 'NotSentError'
  }
}

/**
 * A write that was sent and whose answer was lost. It may have been recorded,
 * so nothing here may claim that it failed, and nothing sends it again.
 */
export class UnconfirmedSaveError extends NetworkError {
  constructor() {
    super('Não deu para confirmar se foi salvo. Confira antes de tentar de novo.')
    this.name = 'UnconfirmedSaveError'
  }
}

/**
 * Unsafe requests that keep the words of a read: the public and password forms,
 * the offline queue, which asks the server again by mutation id, and the
 * previews and exports, which record nothing.
 */
const NEVER_UNCONFIRMED = [
  /^\/auth\//,
  /^\/profile\/password$/,
  /^\/offline-sync\/mutations$/,
  /^\/legacy-conversions\/preview$/,
  /^\/exchange-rates\/import\/preview$/,
  /^\/exports\//,
]

function savesData(path: string, init?: RequestInit): boolean {
  const route = path.split('?')[0]
  return (
    UNSAFE_METHODS.has((init?.method ?? 'GET').toUpperCase())
    && !NEVER_UNCONFIRMED.some((pattern) => pattern.test(route))
  )
}

/** True when the last thing asked of the API got no answer. */
let silent = false

/**
 * Saves whose answer was lost. Until a save of the same method and route gets an
 * answer, trying one again, even without sending it, cannot say nothing was
 * saved: news of the connection alone does not tell whether it was recorded.
 */
const lostSaves = new Set<string>()

/** Method and route: what makes a press the same save as a lost one. */
function saveKey(path: string, init?: RequestInit): string {
  return `${(init?.method ?? 'GET').toUpperCase()} ${path.split('?')[0]}`
}

function noAnswer(): void {
  silent = true
  reportApiReachability(false)
}

function lostSave(path: string, init?: RequestInit): UnconfirmedSaveError {
  lostSaves.add(saveKey(path, init))
  noAnswer()
  return new UnconfirmedSaveError()
}

/** Why a request stopped before leaving: `otherwise`, unless it repeats a lost save. */
function unsent(path: string, init: RequestInit | undefined, otherwise: Error): Error {
  return lostSaves.has(saveKey(path, init)) ? new UnconfirmedSaveError() : otherwise
}

/**
 * Refusal of an unsafe request while the vault is unlocked offline.
 *
 * Offline mode is no longer read-only — allowlisted domains queue their
 * mutations instead. This stays as the defence in depth underneath that: any
 * unsafe request that reaches the client while offline is, by definition, one
 * no domain hook chose to queue, and it fails here before CSRF bootstrap and
 * before fetch. That ordering is the point — a statement upload or an invoice
 * payment must not even begin to negotiate with the network.
 */
export class OfflineMutationError extends Error {
  constructor() {
    // The Windows app has no offline queue to speak of: nothing was saved.
    super(
      isDesktopApp()
        ? 'O Finora não respondeu: nada foi salvo.'
        : 'Esta ação só funciona quando o Finora está respondendo e não pode ser adicionada à fila offline.',
    )
    this.name = 'OfflineMutationError'
  }
}

/**
 * The answer, or the failure, of a request whose session is gone. It is not an
 * `ApiError`, so nothing that acts on a status (a 401 above all) acts on it.
 */
export class StaleSessionError extends Error {
  constructor() {
    super('A sessão mudou enquanto a resposta não chegava.')
    this.name = 'StaleSessionError'
  }
}

/**
 * Requests whose answer counts whatever happened to the session meanwhile: what
 * the server accepted from the queue must still be recorded, and login,
 * registration and recovery are not sent by a session.
 */
const OUTLIVES_SESSION = new Set([
  '/offline-sync/mutations',
  '/auth/login',
  '/auth/register',
  '/auth/recover',
])

/** Runs a request and reads its answer, which only counts in the session that asked. */
async function inItsSession<T>(path: string, run: () => Promise<T>): Promise<T> {
  if (OUTLIVES_SESSION.has(path)) return run()
  const stillSame = sessionStamp()
  try {
    const answer = await run()
    if (stillSame()) return answer
  } catch (error) {
    if (stillSame()) throw error
  }
  throw new StaleSessionError()
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`
  for (const part of document.cookie.split('; ')) {
    if (part.startsWith(prefix)) {
      return decodeURIComponent(part.slice(prefix.length))
    }
  }
  return null
}

let csrfBootstrap: Promise<boolean> | null = null

/**
 * Ensures the XSRF-TOKEN cookie exists before the first unsafe request. False
 * when it had to ask the API and got no answer. `askAnyway` asks even with the
 * cookie at hand, to learn whether the API is there.
 */
async function ensureCsrfToken(askAnyway: boolean): Promise<boolean> {
  if (!askAnyway && readCookie('XSRF-TOKEN')) {
    return true
  }
  csrfBootstrap ??= fetch(`${BASE_URL}/auth/csrf`, { credentials: 'same-origin' })
    .then(() => true)
    .catch(() => false)
    .finally(() => {
      csrfBootstrap = null
    })
  return csrfBootstrap
}

async function toApiError(response: Response): Promise<ApiError> {
  let title = 'Erro inesperado'
  let detail = 'Algo deu errado ao falar com o Finora.'
  let code: string | undefined
  let fieldErrors: FieldError[] = []
  try {
    const body = await response.json()
    if (typeof body.title === 'string') title = body.title
    if (typeof body.detail === 'string') detail = body.detail
    if (typeof body.code === 'string') code = body.code
    if (Array.isArray(body.errors)) fieldErrors = body.errors
  } catch {
    // non-JSON error body; keep defaults
  }
  return new ApiError(response.status, title, detail, code, fieldErrors)
}

/**
 * Whether the API answers at all: any HTTP response counts, whatever its status.
 * It reports nothing by itself, so the caller can drop an answer that arrives
 * after newer news about the connection.
 */
export async function probeApi(): Promise<boolean> {
  try {
    await fetch(`${BASE_URL}/auth/csrf`, { credentials: 'same-origin', cache: 'no-store' })
    silent = false
    return true
  } catch {
    silent = true
    return false
  }
}

/**
 * Everything that happens before the body is read: the offline guard for unsafe
 * methods, the CSRF double-submit, the fetch, the reachability report and the
 * normalisation of an error response. A successful response comes back
 * untouched, so each caller decides how to read it (JSON, or a file).
 */
async function send(path: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase()
  if (UNSAFE_METHODS.has(method) && isOfflineUnlocked()) {
    throw unsent(path, init, new OfflineMutationError())
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string>),
  }
  const saves = savesData(path, init)
  if (UNSAFE_METHODS.has(method)) {
    // A save only leaves for an API that is there: otherwise it can be said,
    // truthfully, that nothing was saved (unless an earlier press was lost).
    const reached = await ensureCsrfToken(saves && silent)
    if (saves && !reached) {
      noAnswer()
      throw unsent(path, init, new NotSentError())
    }
    const token = readCookie('XSRF-TOKEN')
    if (token) {
      headers['X-XSRF-TOKEN'] = token
    }
  }
  let response: Response
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      credentials: 'same-origin',
      ...init,
      headers,
    })
  } catch {
    if (saves) throw lostSave(path, init)
    noAnswer()
    throw new NetworkError()
  }
  silent = false
  // Success or refusal, this save was answered.
  lostSaves.delete(saveKey(path, init))
  reportApiReachability(true)
  if (!response.ok) {
    // Mutations are never replayed automatically: a CSRF/session failure on a
    // financial write must surface instead of risking a duplicate write.
    throw await toApiError(response)
  }
  return response
}

/** Reads the body of an ok answer; a save whose body is lost has lost its answer. */
async function readBody<T>(path: string, init: RequestInit | undefined, read: () => Promise<T>) {
  try {
    return await read()
  } catch (error) {
    // A body that arrived and cannot be parsed is not a lost answer.
    if (error instanceof SyntaxError || !savesData(path, init)) throw error
    throw lostSave(path, init)
  }
}

function request<T>(path: string, init?: RequestInit): Promise<T> {
  return inItsSession(path, async () => {
    const response = await send(path, init)
    if (response.status === 204) {
      return undefined as T
    }
    return readBody(path, init, async () => (await response.json()) as T)
  })
}

/** A downloaded file: its bytes and the name the server gave it, when it gave one. */
export interface DownloadedFile {
  blob: Blob
  filename: string | null
}

/** Last path segment only: a server-supplied name must never point outside the downloads folder. */
function baseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The file name in a Content-Disposition header, or null. The RFC 5987 form
 * (`filename*=UTF-8''…`) wins over the plain one because it is the one that can
 * carry accents; then a quoted name, then a bare token.
 */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) {
    return null
  }
  const extended = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header)
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header)
  const bare = /filename\s*=\s*([^;\s"]+)/i.exec(header)
  const raw = extended
    ? safeDecode(extended[1].trim())
    : quoted
      ? quoted[1].replace(/\\(.)/g, '$1')
      : bare?.[1]
  const name = raw ? baseName(raw).trim() : ''
  return name === '' ? null : name
}

function requestBlob(path: string, init?: RequestInit): Promise<DownloadedFile> {
  return inItsSession(path, async () => {
    const response = await send(path, {
      ...init,
      // The default Accept is application/json; an export is text/csv or a JSON file.
      headers: { Accept: '*/*', ...(init?.headers as Record<string, string>) },
    })
    return {
      blob: await response.blob(),
      filename: filenameFromDisposition(response.headers.get('Content-Disposition')),
    }
  })
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, body !== undefined ? jsonInit('POST', body) : { method: 'POST' }),
  put: <T>(path: string, body: unknown) => request<T>(path, jsonInit('PUT', body)),
  patch: <T>(path: string, body: unknown) => request<T>(path, jsonInit('PATCH', body)),
  /** Multipart upload; the browser supplies the Content-Type boundary. */
  postMultipart: <T>(path: string, form: FormData) =>
    request<T>(path, { method: 'POST', body: form }),
  delete: (path: string) => request<void>(path, { method: 'DELETE' }),
  /** POST that answers with a file (CSRF and offline guard as any unsafe request). */
  postBlob: (path: string, body?: unknown) =>
    requestBlob(path, body !== undefined ? jsonInit('POST', body) : { method: 'POST' }),
  /** GET that answers with a file; read-only, so no CSRF and allowed offline. */
  getBlob: (path: string) => requestBlob(path),
}

/** Pagination envelope matching the backend's PageResponse. */
export interface PageResponse<T> {
  content: T[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

/** Builds a query string skipping null/undefined/empty values. */
export function queryString(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value))
    }
  }
  const raw = search.toString()
  return raw ? `?${raw}` : ''
}
