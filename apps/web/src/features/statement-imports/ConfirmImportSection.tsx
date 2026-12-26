import { useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, Undo2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Money from '../../components/Money'
import { errorMessage } from '../../components/states'
import { currencyLabel } from '../../lib/money'
import { useConfirmImport, useIsSaving, useUndoBatch } from './api'
import Callout from './Callout'
import ImportCurrencyNotice from './ImportCurrencyNotice'
import {
  ITEM_RESULT_LABELS,
  type BatchDetail,
  type ConfirmResponse,
  type ItemResultCode,
} from './types'

interface ConfirmImportSectionProps {
  batch: BatchDetail
  /** Whether the person accepted the account currency for the current destination. */
  acknowledged: boolean
  onAcknowledgedChange: (acknowledged: boolean) => void
}

const RESULT_BADGES: Record<ItemResultCode, string> = {
  SUCCESS: 'badge-positive',
  FAILED: 'badge-negative',
  SKIPPED: 'badge-neutral',
  EXACT_DUPLICATE: 'badge-negative',
  ALREADY_IMPORTED: 'badge-info',
  UNDONE: 'badge-positive',
  ALREADY_UNDONE: 'badge-info',
  BLOCKED: 'badge-warning',
}

/**
 * The moment real transactions are created (or removed): pre-confirmation
 * summary, the confirmation itself, per-item results with visible partial
 * failure, idempotent retry and audited undo. What is about to be imported,
 * what blocks it and the button sit in a bar that stays on screen.
 */
export default function ConfirmImportSection({
  batch,
  acknowledged,
  onAcknowledgedChange,
}: ConfirmImportSectionProps) {
  const confirm = useConfirmImport()
  const undoBatch = useUndoBatch()
  // The import must not overtake a row or account change still on its way.
  const saving = useIsSaving()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [lastRun, setLastRun] = useState<ConfirmResponse | null>(null)

  const totals = batch.totals
  const currency = totals.currency
  const pending = totals.includedPendingCount
  const unmapped = totals.unmappedCategoryCount
  const needsAcknowledgement = batch.currency.currencyAcknowledgementRequired
  const blockedByAcknowledgement = needsAcknowledgement && !acknowledged
  const importing = batch.status === 'PREVIEW_READY' || batch.status === 'PARTIALLY_COMPLETED'
  const confirmable = importing && pending > 0 && unmapped === 0 && !blockedByAcknowledgement
  const hasImported = totals.importedCount > 0
  const disabled = !confirmable || confirm.isPending || saving
  const reasonId = useId()
  const resultRef = useRef<HTMLHeadingElement>(null)
  const revealed = useRef<ConfirmResponse | null>(null)

  // The outcome comes into view by itself. The batch is read again after the
  // run and the rows above change height, so it follows until that lands.
  useEffect(() => {
    if (!lastRun || revealed.current === lastRun) return
    resultRef.current?.focus({ preventScroll: true })
    resultRef.current?.scrollIntoView?.({ block: 'start' })
    if (batch.status === lastRun.batchStatus) revealed.current = lastRun
  }, [lastRun, batch])

  function runConfirm() {
    setConfirmOpen(false)
    confirm.mutate(
      {
        batchId: batch.id,
        acknowledgeAccountCurrency: needsAcknowledgement ? acknowledged : undefined,
      },
      { onSuccess: (response) => setLastRun(response) },
    )
  }

  function runUndoBatch() {
    setUndoOpen(false)
    undoBatch.mutate(
      { batchId: batch.id },
      { onSuccess: (response) => setLastRun(response) },
    )
  }

  function describeItem(itemId: number): string {
    const item = batch.items.find((candidate) => candidate.id === itemId)
    return item?.description ?? `Linha ${item?.sourceIndex ?? itemId}`
  }

  const failedInRun = lastRun?.results.filter((result) => result.result === 'FAILED').length ?? 0

  return (
    <section className="si-confirm" aria-label="Confirmação da importação">
      <h2>Confirmar importação</h2>
      <dl className="si-confirm-summary">
        <div>
          <dt>Conta de destino</dt>
          <dd>{batch.accountName}</dd>
        </div>
        <div>
          <dt>Moeda</dt>
          <dd>{currencyLabel(currency)}</dd>
        </div>
        <div>
          <dt>Excluídos por você</dt>
          <dd>{totals.excludedCount}</dd>
        </div>
        <div>
          <dt>Duplicatas exatas bloqueadas</dt>
          <dd>{totals.exactDuplicateCount}</dd>
        </div>
        <div>
          <dt>Entradas</dt>
          <dd>
            <Money value={totals.pendingIncomeTotal} currency={currency} />
          </dd>
        </div>
        <div>
          <dt>Saídas</dt>
          <dd>
            <Money value={totals.pendingExpenseTotal} currency={currency} />
          </dd>
        </div>
        <div>
          <dt>Efeito na conta</dt>
          <dd>
            <Money value={totals.pendingNetEffect} currency={currency} signed />
          </dd>
        </div>
      </dl>

      {/* One that still needs a yes is asked above the rows instead. */}
      {importing && !needsAcknowledgement && (
        <ImportCurrencyNotice
          currency={batch.currency}
          format={batch.format}
          accountName={batch.accountName}
          acknowledged={acknowledged}
          onAcknowledgedChange={onAcknowledgedChange}
        />
      )}

      {totals.invalidCount > 0 && (
        <Callout tone="warning" role="status">
          {totals.invalidCount === 1
            ? '1 linha inválida não será importada.'
            : `${totals.invalidCount} linhas inválidas não serão importadas.`}
        </Callout>
      )}

      {hasImported && batch.status !== 'UNDONE' && (
        <div className="si-confirm-actions">
          <button
            type="button"
            className="btn btn-danger"
            disabled={undoBatch.isPending}
            onClick={() => setUndoOpen(true)}
          >
            <Undo2 size={16} aria-hidden="true" />
            {undoBatch.isPending ? 'Desfazendo…' : 'Desfazer importação'}
          </button>
        </div>
      )}

      {/* A refused import is said in the bar, while there is one. */}
      {(undoBatch.isError || (confirm.isError && !importing)) && (
        <p className="field-error" role="alert">
          {errorMessage(confirm.isError ? confirm.error : undoBatch.error)}
        </p>
      )}

      {lastRun && (
        <section className="si-results" aria-label="Resultado por lançamento">
          <h3 ref={resultRef} tabIndex={-1}>
            Resultado da operação
            {failedInRun > 0 && (
              <span className="si-failed-note">
              {' '}
                · {failedInRun === 1 ? '1 lançamento falhou' : `${failedInRun} lançamentos falharam`}
              </span>
            )}
          </h3>
          <ul className="si-result-list">
            {lastRun.results.map((result) => (
              <li key={result.itemId}>
                <span className={`badge ${RESULT_BADGES[result.result]}`}>
                  {ITEM_RESULT_LABELS[result.result]}
                </span>
                <span className="si-result-description">{describeItem(result.itemId)}</span>
                <span className="si-result-message">{result.message}</span>
              </li>
            ))}
            {lastRun.results.length === 0 && (
              <li className="si-result-empty">Nenhum lançamento estava pendente.</li>
            )}
          </ul>
          {failedInRun > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={confirm.isPending || saving}
              onClick={() => runConfirm()}
            >
              Tentar novamente os lançamentos com falha
            </button>
          )}
        </section>
      )}

      {importing && (
        <div className="si-bar">
          <div className="si-bar-inner">
            <p className="si-bar-count">
              {pending === 1 ? '1 será importado' : `${pending} serão importados`}
            </p>
            <div className="si-bar-notes" id={reasonId}>
              {blockedByAcknowledgement && pending > 0 && (
                <Callout tone="warning" role="status">
                  Confirme acima que os valores devem ser interpretados em {currency} para liberar
                  a importação.
                </Callout>
              )}
              {unmapped > 0 && (
                <Callout tone="warning" role="status">
                  {unmapped === 1
                    ? '1 lançamento incluído ainda está sem categoria.'
                    : `${unmapped} lançamentos incluídos ainda estão sem categoria.`}{' '}
                  Escolha as categorias (ou exclua as linhas) para liberar a confirmação.
                </Callout>
              )}
              {pending === 0 && unmapped === 0 && (
                <Callout tone="warning" role="status">
                  Nenhum lançamento pronto para importar.
                </Callout>
              )}
              {saving && <p className="si-bar-saving">Salvando alterações…</p>}
              {confirm.isError && (
                <p className="field-error" role="alert">
                  {errorMessage(confirm.error)}
                </p>
              )}
            </div>
            <div className="si-confirm-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => setConfirmOpen(true)}
              >
                <CheckCircle2 size={16} aria-hidden="true" />
                {confirm.isPending
                  ? 'Importando…'
                  : pending === 1
                    ? 'Importar 1 lançamento (cria transação real)'
                    : `Importar ${pending} lançamentos (cria transações reais)`}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Importar lançamentos"
        message={`Serão criadas ${pending === 1 ? '1 transação real' : `${pending} transações reais`} em ${currencyLabel(currency)} na conta ${batch.accountName}, sem conversão. Duplicatas exatas continuam bloqueadas e cada lançamento retorna um resultado individual.`}
        confirmLabel="Criar transações"
        busy={confirm.isPending || saving}
        onConfirm={runConfirm}
        onCancel={() => setConfirmOpen(false)}
      />
      <ConfirmDialog
        open={undoOpen}
        title="Desfazer importação"
        message={`As transações criadas por esta importação serão removidas da conta ${batch.accountName} e o efeito financeiro desaparece. O histórico da importação permanece como registro de auditoria.`}
        confirmLabel="Desfazer importação"
        danger
        busy={undoBatch.isPending}
        onConfirm={runUndoBatch}
        onCancel={() => setUndoOpen(false)}
      />
    </section>
  )
}
