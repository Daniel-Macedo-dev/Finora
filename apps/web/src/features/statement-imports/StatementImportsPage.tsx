import { useMemo, useState, type DragEvent } from 'react'
import { Upload } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import { ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import { useAccounts } from '../shared/api'
import { useImportHistory } from './api'
import ImportDetail from './ImportDetail'
import StatementUploadDialog from './StatementUploadDialog'
import {
  BATCH_STATUS_LABELS,
  type BatchSummary,
  type StatementImportStatus,
} from './types'
import './statement-imports.css'

const STATUS_BADGES: Record<StatementImportStatus, string> = {
  NEEDS_MAPPING: 'badge-warning',
  PREVIEW_READY: 'badge-info',
  COMPLETED: 'badge-positive',
  PARTIALLY_COMPLETED: 'badge-warning',
  UNDONE: 'badge-neutral',
}

/** Up to this many imports the history leaves room, and the page explains the flow. */
const SHORT_HISTORY = 5

const STEPS = [
  {
    title: 'Enviar',
    text: 'Escolha a conta de destino e o arquivo CSV ou OFX que o banco exportou.',
  },
  {
    title: 'Revisar',
    text: 'Dê uma categoria a cada lançamento e decida o que fazer com as duplicatas.',
  },
  {
    title: 'Importar',
    text: 'Só depois da sua confirmação as transações reais são criadas na conta.',
  },
]

/**
 * The history's one status chip. A CSV that still waits for its columns is not
 * "0 of 0 imported": it is waiting for the person, so it says so.
 */
function historyStatus(batch: BatchSummary): { label: string; badge: string } {
  if (batch.status === 'NEEDS_MAPPING') {
    return { label: BATCH_STATUS_LABELS.NEEDS_MAPPING, badge: STATUS_BADGES.NEEDS_MAPPING }
  }
  return { label: BATCH_STATUS_LABELS[batch.status], badge: STATUS_BADGES[batch.status] }
}

function HowItWorks() {
  return (
    <section className="si-how" aria-labelledby="si-how-title">
      <h2 id="si-how-title" className="si-how-title">
        Como funciona
      </h2>
      <ol className="si-steps">
        {STEPS.map((step, index) => (
          <li key={step.title} className="si-step">
            <span className="si-step-n" aria-hidden="true">
              {index + 1}
            </span>
            <h3 className="si-step-title">{step.title}</h3>
            <p className="si-step-text">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}

interface NoImportsProps {
  filtered: boolean
  onImport: () => void
  onFileDropped: (file: File) => void
}

/** Nothing imported yet: one calm sentence, the action, and a place to drop the file. */
function NoImports({ filtered, onImport, onFileDropped }: NoImportsProps) {
  const [dragging, setDragging] = useState(false)

  function handleDrag(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) {
      return
    }
    event.preventDefault()
    setDragging(true)
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) {
      onFileDropped(file)
    }
  }

  return (
    <section
      className={`si-empty${dragging ? ' is-dragging' : ''}`}
      aria-labelledby="si-empty-title"
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={handleDrop}
    >
      <h2 id="si-empty-title" className="si-empty-title">
        {filtered ? 'Nenhuma importação para esta conta' : 'Nenhuma importação ainda'}
      </h2>
      <p className="si-empty-text">
        {filtered
          ? 'Escolha outra conta no filtro ou envie um extrato para esta.'
          : 'Envie o extrato da sua conta para revisar e importar os lançamentos. O arquivo bruto não fica armazenado.'}
      </p>
      <button type="button" className="btn btn-primary" onClick={onImport}>
        <Upload size={16} aria-hidden="true" />
        Importar extrato
      </button>
      <p className="si-empty-hint">
        {dragging ? 'Solte o arquivo para continuar.' : 'Ou arraste um arquivo CSV ou OFX para esta área.'}
      </p>
    </section>
  )
}

export default function StatementImportsPage() {
  const [uploadOpen, setUploadOpen] = useState(false)
  // A file dropped on the empty state. The key remounts the dialog so it starts
  // from that file instead of syncing it in with an effect.
  const [dropped, setDropped] = useState<{ file: File; key: number } | null>(null)
  const [accountFilter, setAccountFilter] = useState('')
  const [page, setPage] = useState(0)
  const [openBatchId, setOpenBatchId] = useState<number | null>(null)

  const filters = useMemo(
    () => ({
      accountId: accountFilter ? Number(accountFilter) : undefined,
      page,
    }),
    [accountFilter, page],
  )
  const history = useImportHistory(filters)
  const accounts = useAccounts()

  if (openBatchId !== null) {
    return <ImportDetail batchId={openBatchId} onBack={() => setOpenBatchId(null)} />
  }

  const data = history.data
  const batches = data?.content ?? []
  const showHow = !history.isPending && !history.isError && batches.length <= SHORT_HISTORY

  return (
    <>
      <PageHeader
        title="Importar extrato"
        description="Envie extratos CSV ou OFX do seu banco, revise cada lançamento e importe sem duplicar transações."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <Upload size={16} aria-hidden="true" />
            Importar extrato
          </button>
        }
      />

      <div className="si-filters">
        <select
          className="select si-filter si-select"
          aria-label="Filtrar por conta"
          value={accountFilter}
          onChange={(event) => {
            setAccountFilter(event.target.value)
            setPage(0)
          }}
        >
          <option value="">Todas as contas</option>
          {(accounts.data ?? [])
            .filter((account) => account.type === 'CHECKING' || account.type === 'SAVINGS')
            .map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
        </select>
      </div>

      {history.isPending ? (
        <LoadingCards variant="table" count={4} />
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => history.refetch()} />
      ) : batches.length === 0 ? (
        <NoImports
          filtered={accountFilter !== ''}
          onImport={() => setUploadOpen(true)}
          onFileDropped={(file) => {
            setDropped((current) => ({ file, key: (current?.key ?? 0) + 1 }))
            setUploadOpen(true)
          }}
        />
      ) : (
        <>
          <div className="table-wrap sticky si-ledger">
            <table className="data reflow si-history">
              <thead>
                <tr>
                  <th scope="col">Arquivo</th>
                  <th scope="col">Conta e moeda</th>
                  <th scope="col">Andamento</th>
                  <th scope="col">Situação</th>
                  <th scope="col">
                    <span className="visually-hidden">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => {
                  const status = historyStatus(batch)
                  const needsMapping = batch.status === 'NEEDS_MAPPING'
                  return (
                    <tr key={batch.id}>
                      <td className="si-h-file" data-label="Arquivo">
                        <span className="si-history-file" title={batch.originalFilename}>
                          {batch.originalFilename}
                        </span>
                        <span className="si-history-sub">
                          {batch.format} · enviado em {formatDate(batch.createdAt.slice(0, 10))}
                        </span>
                      </td>
                      <td className="si-h-account" data-label="Conta e moeda">
                        <span className="si-history-account" title={batch.accountName}>
                          {batch.accountName}
                        </span>
                        {/* Account currency is immutable, so this is the
                            denomination the batch always had. A legacy row never
                            gets an invented file declaration. */}
                        <span className="si-history-sub">
                          {batch.accountCurrency}
                          {batch.declaredCurrency !== null && (
                            <span className="si-declared"> · declarada pelo arquivo</span>
                          )}
                        </span>
                      </td>
                      <td
                        className={`si-h-progress${needsMapping ? ' is-waiting' : ''}`}
                        data-label="Andamento"
                      >
                        {needsMapping ? (
                          <span className="si-history-sub">Colunas por mapear</span>
                        ) : (
                          <>
                            <span className="si-progress-count">
                              {batch.importedCount} de {batch.totalRows} importados
                            </span>
                            {batch.failedCount > 0 && (
                              <span className="si-failed-note">{batch.failedCount} com falha</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="si-h-status" data-label="Situação">
                        <span className={`badge ${status.badge}`}>{status.label}</span>
                      </td>
                      <td className="si-h-action" data-actions>
                        <button
                          type="button"
                          className={`btn ${needsMapping ? 'btn-primary' : 'btn-secondary'}`}
                          onClick={() => setOpenBatchId(batch.id)}
                        >
                          {needsMapping ? 'Mapear colunas' : 'Abrir'}
                          <span className="visually-hidden"> importação {batch.originalFilename}</span>
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {data && data.totalPages > 1 && (
            <nav className="si-pager" aria-label="Paginação">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                Anterior
              </button>
              <span className="si-pager-info">
                Página {data.page + 1} de {data.totalPages}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={data.page + 1 >= data.totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Próxima
              </button>
            </nav>
          )}
        </>
      )}

      {showHow && <HowItWorks />}

      <StatementUploadDialog
        key={dropped?.key ?? 0}
        open={uploadOpen}
        initialFile={dropped?.file ?? null}
        onClose={() => setUploadOpen(false)}
        onUploaded={(batch) => {
          setUploadOpen(false)
          setOpenBatchId(batch.id)
        }}
      />
    </>
  )
}
