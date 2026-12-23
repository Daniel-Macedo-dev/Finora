import { useEffect, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Download, Info, TriangleAlert } from 'lucide-react'
import { ApiError, OfflineMutationError, api } from '../../lib/api'
import { sendAsMutation } from '../../offline/connection'
import { useVault } from '../../offline/VaultProvider'
import './settings.css'

/*
 * Everything the owner may want to change after an answer to P-03 / P-04 lives
 * in this block, in one place: the endpoints, what the JSON says it covers and
 * what it says it leaves out. The server publishes the same two lists inside
 * `all.json` (`coveredSets`, `notCoveredSets`); this is the plain-language copy
 * of them for the person reading the screen.
 */

/** The six CSV sets: `POST /exports/<slug>.csv`. */
const CSV_DATASETS = [
  { slug: 'transactions', label: 'Transações' },
  { slug: 'accounts', label: 'Contas' },
  { slug: 'categories', label: 'Categorias' },
  { slug: 'credit-cards', label: 'Cartões de crédito' },
  { slug: 'goals', label: 'Metas' },
  { slug: 'wishlist', label: 'Lista de desejos' },
] as const

const JSON_EXPORT = { path: '/exports/all.json', fallbackName: 'all.json' } as const

/** Layout version the server writes as `schemaVersion` in `all.json`. */
const JSON_SCHEMA_VERSION = 1

/** What `all.json` carries (P-03 default: the six sets, the rates and the base currency). */
const JSON_COVERED = [
  'transações',
  'contas',
  'categorias',
  'cartões de crédito',
  'metas',
  'lista de desejos',
  'cotações de câmbio',
  'moeda base',
] as const

/** What it does not carry yet. */
const JSON_NOT_COVERED = [
  'orçamentos',
  'itens recorrentes',
  'compras e faturas de cartão',
  'opções de compra e histórico de preços da lista de desejos',
  'preferências de notificação',
  'regras de categorização e outras configurações',
] as const

/** How long the object URL stays valid after the click, so the browser can start reading it. */
const REVOKE_DELAY_MS = 1000

interface ExportJob {
  key: string
  /** The visible, distinct name of the button. */
  label: string
  path: string
  /** Used only when the server sends no file name. */
  fallbackName: string
}

const CSV_JOBS: ExportJob[] = CSV_DATASETS.map(({ slug, label }) => ({
  key: slug,
  label: `Baixar ${label} (CSV)`,
  path: `/exports/${slug}.csv`,
  fallbackName: `${slug}.csv`,
}))

const JSON_JOB: ExportJob = {
  key: 'all',
  label: 'Baixar tudo (JSON)',
  path: JSON_EXPORT.path,
  fallbackName: JSON_EXPORT.fallbackName,
}

type ExportState =
  | { kind: 'idle' }
  | { kind: 'pending'; key: string }
  | { kind: 'success'; name: string }
  | { kind: 'error'; message: string }

function joinList(items: readonly string[]): string {
  if (items.length <= 1) {
    return items.join('')
  }
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
}

function failureText(error: unknown): string {
  if (error instanceof OfflineMutationError) {
    return 'Exportar só funciona quando o Finora está respondendo. Tente novamente.'
  }
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
    return 'Sua sessão expirou ou não tem permissão para exportar. Entre de novo e tente outra vez.'
  }
  return 'Não foi possível gerar o arquivo. Tente novamente.'
}

/** Hands the bytes to the browser as a download, then lets go of them. */
function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.hidden = true
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
}

/**
 * Raw-data export (RF-15). The server builds the file; this screen only asks for
 * it, hands it to the browser and says what happened. No amount is computed or
 * formatted here, and nothing is kept: the Blob lives in one local variable
 * until the download starts.
 */
export default function DataExportSettings() {
  const vault = useVault()
  const id = useId()
  const noticeId = `${id}-notice`
  const offlineId = `${id}-offline`
  const jsonScopeId = `${id}-json-scope`
  const csvTitleId = `${id}-csv-title`
  const jsonTitleId = `${id}-json-title`

  const [state, setState] = useState<ExportState>({ kind: 'idle' })
  const queryClient = useQueryClient()
  // A ref as well as the state: two clicks in the same tick both see the state
  // from before the first one, and a second request would be a second file.
  const inFlight = useRef(false)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const returnFocusTo = useRef<string | null>(null)

  const offline = vault.state === 'UNLOCKED_OFFLINE'
  const pendingKey = state.kind === 'pending' ? state.key : null

  // A disabled button gives up focus; put it back where the person was once
  // the request is over.
  useEffect(() => {
    if (state.kind === 'pending' || returnFocusTo.current === null) {
      return
    }
    const target = buttons.current.get(returnFocusTo.current)
    returnFocusTo.current = null
    const active = document.activeElement
    if (target && (active === null || active === document.body || active === target)) {
      target.focus()
    }
  }, [state])

  async function run(job: ExportJob) {
    if (inFlight.current || offline) {
      return
    }
    inFlight.current = true
    returnFocusTo.current = job.key
    setState({ kind: 'pending', key: job.key })
    try {
      const file = await sendAsMutation(queryClient, () => api.postBlob(job.path))
      const name = file.filename ?? job.fallbackName
      saveFile(file.blob, name)
      setState({ kind: 'success', name })
    } catch (error) {
      setState({ kind: 'error', message: failureText(error) })
    } finally {
      inFlight.current = false
    }
  }

  const describedBy = [noticeId, offline ? offlineId : null].filter(Boolean).join(' ')

  function renderButton(job: ExportJob, extraDescription?: string) {
    const working = pendingKey === job.key
    return (
      <button
        key={job.key}
        ref={(element) => {
          if (element) {
            buttons.current.set(job.key, element)
          } else {
            buttons.current.delete(job.key)
          }
        }}
        type="button"
        className="btn btn-secondary"
        disabled={offline || pendingKey !== null}
        aria-describedby={extraDescription ? `${describedBy} ${extraDescription}` : describedBy}
        onClick={() => void run(job)}
      >
        <Download size={16} aria-hidden="true" />
        <span>{working ? 'Gerando…' : job.label}</span>
      </button>
    )
  }

  // Styling comes entirely from settings.css (the confirm panel for the notice,
  // the offline-actions row for the buttons): this block adds no stylesheet.
  return (
    <div className="offline-settings" aria-busy={pendingKey !== null}>
      <div id={noticeId} role="note" className="settings-notice settings-notice-warning">
        <TriangleAlert className="settings-notice-icon" size={16} aria-hidden="true" />
        <div className="settings-notice-body">
          <p className="settings-notice-title">O arquivo baixado não é criptografado.</p>
          <p>
            Ele traz seus dados financeiros em texto simples. Guarde-o em um lugar seguro e não
            compartilhe.
          </p>
        </div>
      </div>

      {offline && (
        <p id={offlineId} className="settings-notice">
          <Info className="settings-notice-icon" size={16} aria-hidden="true" />
          Exportar só funciona quando o Finora está respondendo. Com a cópia offline aberta, os downloads ficam desligados.
        </p>
      )}

      <div role="group" aria-labelledby={csvTitleId} className="offline-settings">
        <h3 id={csvTitleId} className="category-group-title">
          Um arquivo por conjunto (CSV)
        </h3>
        <p className="settings-note">
          Abre em planilhas. Cada arquivo traz todos os registros do conjunto, com valor e moeda em
          colunas vizinhas.
        </p>
        <div className="offline-actions">{CSV_JOBS.map((job) => renderButton(job))}</div>
      </div>

      <div role="group" aria-labelledby={jsonTitleId} className="offline-settings">
        <h3 id={jsonTitleId} className="category-group-title">
          Tudo em um arquivo (JSON)
        </h3>
        <div id={jsonScopeId} className="offline-settings">
          <p className="settings-note">
            Reúne {joinList(JSON_COVERED)}, no formato versão {JSON_SCHEMA_VERSION} (schemaVersion:{' '}
            {JSON_SCHEMA_VERSION}).
          </p>
          <p className="settings-note">Ainda não entram: {joinList(JSON_NOT_COVERED)}.</p>
        </div>
        <div className="offline-actions">{renderButton(JSON_JOB, jsonScopeId)}</div>
      </div>

      <div className="offline-settings">
        <p
          role="status"
          className={state.kind === 'success' ? 'settings-saved settings-feedback' : 'settings-feedback'}
        >
          {state.kind === 'pending' && 'Gerando o arquivo…'}
          {state.kind === 'success' && `Arquivo baixado: ${state.name}`}
        </p>
        {state.kind === 'error' && (
          <div role="alert" className="field-error settings-feedback">
            {state.message}
          </div>
        )}
      </div>
    </div>
  )
}
