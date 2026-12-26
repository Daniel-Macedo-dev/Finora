import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import { currencyLabel } from '../../lib/money'
import { useImportBatch } from './api'
import Callout from './Callout'
import CsvMappingStep from './CsvMappingStep'
import DestinationAccountField from './DestinationAccountField'
import ImportPreview from './ImportPreview'
import {
  BATCH_STATUS_LABELS,
  CURRENCY_SOURCE_LABELS,
  type BatchDetail,
  type StatementImportStatus,
} from './types'

interface ImportDetailProps {
  batchId: number
  onBack: () => void
}

const STATUS_BADGES: Record<StatementImportStatus, string> = {
  NEEDS_MAPPING: 'badge-warning',
  PREVIEW_READY: 'badge-info',
  COMPLETED: 'badge-positive',
  PARTIALLY_COMPLETED: 'badge-warning',
  UNDONE: 'badge-neutral',
}

function BatchHeader({ batch, back }: { batch: BatchDetail; back: ReactNode }) {
  return (
    <header className="si-batch-header">
      <div className="si-batch-title">
        {back}
        <h1>
          <span className="visually-hidden">Importação de extrato: </span>
          <span className="si-filename">{batch.originalFilename}</span>
        </h1>
        <span className={`badge ${STATUS_BADGES[batch.status]}`}>
          {BATCH_STATUS_LABELS[batch.status]}
        </span>
      </div>
      <dl className="si-batch-meta">
        <DestinationAccountField batch={batch} />
        <div>
          <dt>Moeda dos valores</dt>
          <dd>
            {currencyLabel(batch.currency.effectiveCurrency)}
            <span className="si-currency-source">
              {CURRENCY_SOURCE_LABELS[batch.currency.currencySource]}
            </span>
          </dd>
        </div>
        <div>
          <dt>Formato</dt>
          <dd>{batch.format}</dd>
        </div>
        <div>
          <dt>Enviado em</dt>
          <dd>{formatDate(batch.createdAt.slice(0, 10))}</dd>
        </div>
        {batch.sourceAccountHint && (
          <div>
            <dt>Conta no arquivo</dt>
            <dd>{batch.sourceAccountHint}</dd>
          </div>
        )}
      </dl>
      {batch.fileAlreadyImported && (
        <Callout tone="warning" role="status">
          Este arquivo já foi enviado para esta conta antes. Lançamentos repetidos aparecem
          como duplicatas e não serão importados de novo sem uma decisão explícita.
        </Callout>
      )}
    </header>
  )
}

/** Workbench of one import batch: mapping, preview, confirmation and undo. */
export default function ImportDetail({ batchId, onBack }: ImportDetailProps) {
  const batch = useImportBatch(batchId)

  // Beside the file name once the batch is here; alone while it loads or fails.
  const back = (
    <button type="button" className="btn btn-ghost si-back" onClick={onBack}>
      <ArrowLeft size={16} aria-hidden="true" />
      Voltar ao histórico
    </button>
  )

  return (
    <section aria-label="Detalhe da importação de extrato">
      {batch.data && !batch.isError ? (
        <>
          <BatchHeader batch={batch.data} back={back} />
          {batch.data.status === 'NEEDS_MAPPING' ? (
            <CsvMappingStep batch={batch.data} />
          ) : (
            <ImportPreview batch={batch.data} />
          )}
        </>
      ) : (
        <>
          {back}
          {batch.isPending ? (
            <LoadingCards variant="rows" count={4} />
          ) : batch.isError ? (
            <ErrorState error={batch.error} onRetry={() => batch.refetch()} />
          ) : null}
        </>
      )}
    </section>
  )
}
