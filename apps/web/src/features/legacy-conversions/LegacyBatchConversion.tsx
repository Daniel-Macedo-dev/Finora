import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import Dialog, { DialogCancelButton } from '../../components/Dialog'
import { useSaveHold } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import Money from '../../components/Money'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import { formatDate, formatMonth } from '../../lib/format'
import { sendAsMutation } from '../../offline/connection'
import { useCreditCards } from '../credit-cards/api'
import CardSelect from '../credit-cards/CardSelect'
import { useBatchConvert } from './api'
import DateTextInput from './DateTextInput'
import {
  BATCH_ITEM_STATUS_LABELS,
  isConvertible,
  NOT_CONVERTIBLE_MESSAGE,
  type BatchItemResult,
  type BatchItemStatus,
  type ConversionInventoryItem,
  type ConversionPreview,
} from './types'

const RESULT_BADGES: Record<BatchItemStatus, string> = {
  SUCCESS: 'badge-positive',
  ALREADY_CONVERTED: 'badge-info',
  FAILED: 'badge-negative',
  SKIPPED: 'badge-neutral',
}

interface ItemPlan {
  /** The record as last seen, from the list or from a preview. */
  source: ConversionInventoryItem
  cardId: string
  /** What the person typed as effective date; null follows the record's date. */
  typedDate: string | null
  installments: string
  /** The record's date or amount changed since the row was ticked. */
  changed: boolean
  /** Why the row asks to be calculated again, when its date and amount do not say. */
  outdated: string | null
  /** How many times the list has voided the calculation. */
  voided: number
  /** Backend-computed schedule for this item; null until previewed. */
  preview: {
    firstInvoiceMonth: string
    convertible: boolean
    blockerMessage: string | null
  } | null
  previewError: string | null
  result: BatchItemResult | null
}

const effectiveDate = (item: ItemPlan) => item.typedDate ?? item.source.date

const sameRecord = (a: ConversionInventoryItem, b: { date: string; amount: number }) =>
  a.date === b.date && a.amount === b.amount

/** Whether a calculation asked for `sent` still describes the row. */
const sameInputs = (item: ItemPlan, sent: ItemPlan) =>
  item.cardId === sent.cardId &&
  item.installments === sent.installments &&
  item.typedDate === sent.typedDate &&
  item.voided === sent.voided

/**
 * Takes the listed record. What was calculated no longer stands when the date or
 * amount differ, when the row stops or starts being convertible, or when the
 * list stops bringing it.
 */
function followRecord(
  item: ItemPlan,
  listed: ConversionInventoryItem | undefined,
  wasListed: boolean,
): ItemPlan {
  const voided = {
    ...item,
    preview: null,
    previewError: null,
    outdated:
      item.preview || item.previewError
        ? 'A lista mudou. Calcule as faturas de novo.'
        : item.outdated,
    voided: item.voided + 1,
  }
  if (!listed) return wasListed ? voided : item
  const changed = !sameRecord(item.source, listed)
  if (!changed && isConvertible(item.source) === isConvertible(listed)) {
    return { ...item, source: listed }
  }
  // A new date or amount has its own sentence.
  if (changed) return { ...voided, source: listed, changed, outdated: null }
  return { ...voided, source: listed }
}

interface LegacyBatchConversionProps {
  sources: ConversionInventoryItem[]
  /** The list behind the dialog, so that its rows follow a refresh. */
  listed?: ConversionInventoryItem[]
  onClose: () => void
  onFinished: () => void
}

/**
 * Assisted batch conversion over the independent per-item API. Each selected
 * source keeps its own card, date and installment count; the backend preview
 * resolves each item's first invoice before confirmation, and one item's
 * failure never hides another's success. Retry re-submits only failed items
 * that are still eligible.
 */
export default function LegacyBatchConversion({
  sources,
  listed,
  onClose,
  onFinished,
}: LegacyBatchConversionProps) {
  const [items, setItems] = useState<ItemPlan[]>(() =>
    sources.map((source) => ({
      source,
      cardId: '',
      typedDate: null,
      installments: '1',
      changed: false,
      outdated: null,
      voided: 0,
      preview: null,
      previewError: null,
      result: null,
    })),
  )
  const [previewing, setPreviewing] = useState(false)
  const [finished, setFinished] = useState(false)

  const queryClient = useQueryClient()
  const cards = useCreditCards()
  const batch = useBatchConvert()
  const { held, unconfirmed } = useSaveHold(batch.isPending)

  // Once sent, the rows stay as they were sent: a retry repeats those values.
  const [seenList, setSeenList] = useState(listed)
  if (listed !== seenList && !batch.isPending && !finished) {
    setSeenList(listed)
    setItems((current) =>
      current.map((item) => {
        const isRow = (entry: ConversionInventoryItem) =>
          entry.transactionId === item.source.transactionId
        return followRecord(item, listed?.find(isRow), seenList?.some(isRow) ?? false)
      }),
    )
  }

  // A row that can no longer be converted asks for nothing and is never sent.
  const open = items.filter((item) => isConvertible(item.source))
  const allConfigured = open.every(
    (item) => item.cardId !== '' && effectiveDate(item) !== '' && Number(item.installments) >= 1,
  )
  const previewed = open.every((item) => item.preview !== null || item.previewError !== null)
  const convertibleItems = open.filter((item) => item.preview?.convertible)

  function updateItem(transactionId: number, changes: Partial<ItemPlan>) {
    setItems((current) =>
      current.map((item) =>
        item.source.transactionId === transactionId
          ? // Any parameter change invalidates that item's computed schedule.
            { ...item, ...changes, preview: null, previewError: null }
          : item,
      ),
    )
  }

  /**
   * One row's calculation. The preview is the truth for the record's date and
   * amount; where the effective date follows a new date, it is asked again.
   */
  async function calculate(
    item: ItemPlan,
  ): Promise<Pick<ItemPlan, 'source' | 'changed' | 'preview' | 'previewError'>> {
    const ask = (date: string) =>
      sendAsMutation(queryClient, () =>
        api.post<ConversionPreview>('/legacy-conversions/preview', {
          transactionId: item.source.transactionId,
          cardId: Number(item.cardId),
          effectivePurchaseDate: date,
          installmentCount: Number(item.installments),
        }),
      )
    let { source, changed } = item
    try {
      let date = effectiveDate(item)
      let preview = await ask(date)
      while (!sameRecord(source, preview.source)) {
        source = { ...source, date: preview.source.date, amount: preview.source.amount }
        changed = true
        const next = effectiveDate({ ...item, source })
        if (next !== date) {
          date = next
          preview = await ask(date)
        }
      }
      return {
        source,
        changed,
        preview: {
          firstInvoiceMonth: preview.firstInvoiceMonth,
          convertible: preview.convertible,
          blockerMessage: preview.blockers[0]?.message ?? null,
        },
        previewError: null,
      }
    } catch (error) {
      return { source, changed, preview: null, previewError: errorMessage(error) }
    }
  }

  /** Resolves every item's deterministic first invoice through the backend. */
  async function previewAll() {
    setPreviewing(true)
    const answers = await Promise.all(
      open
        .filter((item) => !item.preview)
        .map(async (sent) => ({ sent, answer: await calculate(sent) })),
    )
    // The rows may have been edited meanwhile: each answer is for its own values.
    setItems((current) =>
      current.map((item) => {
        const match = answers.find(
          ({ sent }) => sent.source.transactionId === item.source.transactionId,
        )
        if (!match) return item
        if (!sameInputs(item, match.sent)) {
          return {
            ...item,
            preview: null,
            previewError: null,
            outdated: 'Os dados mudaram durante o cálculo. Calcule as faturas de novo.',
          }
        }
        // The answer speaks for the date and amount; the rest of the record is the list's.
        const { source, changed, ...calculated } = match.answer
        return {
          ...item,
          ...calculated,
          source: { ...item.source, date: source.date, amount: source.amount },
          changed: item.changed || changed,
          outdated: null,
        }
      }),
    )
    setPreviewing(false)
  }

  function submit(only?: Set<number>) {
    const payload = convertibleItems.filter((item) =>
      only ? only.has(item.source.transactionId) : true,
    )
    if (payload.length === 0) {
      return
    }
    batch.mutate(
      {
        items: payload.map((item) => ({
          transactionId: item.source.transactionId,
          cardId: Number(item.cardId),
          effectivePurchaseDate: effectiveDate(item),
          installmentCount: Number(item.installments),
          firstInvoiceMonth: item.preview!.firstInvoiceMonth,
        })),
      },
      {
        onSuccess: (response) => {
          setItems((current) =>
            current.map((item) => {
              const result = response.results.find(
                (entry) => entry.transactionId === item.source.transactionId,
              )
              return result ? { ...item, result } : item
            }),
          )
          setFinished(true)
          onFinished()
        },
      },
    )
  }

  function retryFailed() {
    const failed = new Set(
      items
        .filter((item) => item.result?.status === 'FAILED')
        .map((item) => item.source.transactionId),
    )
    submit(failed)
  }

  const failedCount = items.filter((item) => item.result?.status === 'FAILED').length

  return (
    <Dialog open title="Converter em lote" onClose={onClose} busy={batch.isPending} wide>
      {!finished ? (
        <>
          <p className="lc-note lc-note-first">
            Configure cada transação individualmente: cartão, data efetiva e parcelas não
            precisam ser iguais. Depois calcule as faturas para confirmar — cada item é
            processado de forma independente.
          </p>
          <ul className="lc-batch-list">
            {items.map((item) => (
              <li key={item.source.transactionId} className="lc-batch-item">
                <div className="lc-batch-item-head">
                  <strong>{item.source.description}</strong>
                  <span>
                    {formatDate(item.source.date)} ·{' '}
                    <Money
                      value={-item.source.amount}
                      currency={item.source.currency}
                      signed
                    />
                  </span>
                </div>
                <div className="lc-batch-item-controls">
                  <FormField label="Cartão">
                    <CardSelect
                      cards={cards.data ?? []}
                      value={item.cardId}
                      requiredCurrency={item.source.currency}
                      onChange={(cardId) => updateItem(item.source.transactionId, { cardId })}
                    />
                  </FormField>
                  <FormField label="Data efetiva">
                    <DateTextInput
                      kind="date"
                      value={effectiveDate(item)}
                      onChange={(typedDate) =>
                        updateItem(item.source.transactionId, { typedDate })
                      }
                    />
                  </FormField>
                  <FormField label="Parcelas">
                    <input
                      className="input"
                      type="number"
                      min="1"
                      max="120"
                      value={item.installments}
                      onChange={(event) =>
                        updateItem(item.source.transactionId, {
                          installments: event.target.value,
                        })
                      }
                    />
                  </FormField>
                </div>
                {item.changed && isConvertible(item.source) && (
                  <p className="lc-message lc-message-warning" role="status">
                    {item.preview
                      ? 'A transação mudou: confira o valor e a data.'
                      : 'A transação mudou. Calcule as faturas.'}
                  </p>
                )}
                {item.outdated && !item.preview && isConvertible(item.source) && (
                  <p className="lc-message lc-message-warning" role="status">
                    {item.outdated}
                  </p>
                )}
                {!isConvertible(item.source) && (
                  <p className="lc-message lc-message-blocker" role="alert">
                    {item.source.stateMessage ?? NOT_CONVERTIBLE_MESSAGE}
                  </p>
                )}
                {item.preview && isConvertible(item.source) && (
                  <p className="lc-batch-status" role="status">
                    {item.preview.convertible ? (
                      <>Primeira fatura: {formatMonth(item.preview.firstInvoiceMonth)}</>
                    ) : (
                      <span className="lc-message lc-message-blocker">
                        Bloqueada: {item.preview.blockerMessage ?? 'não pode ser convertida.'}
                      </span>
                    )}
                  </p>
                )}
                {item.previewError && isConvertible(item.source) && (
                  <p className="lc-message lc-message-blocker" role="alert">
                    {item.previewError}
                  </p>
                )}
              </li>
            ))}
          </ul>

          {batch.isError && (
            <div role="alert" className="field-error">
              {errorMessage(batch.error)}
            </div>
          )}

          <div className="lc-wizard-footer" style={unconfirmed ? { flexWrap: 'wrap' } : undefined}>
            {unconfirmed && <UnconfirmedNote />}
            <DialogCancelButton onCancel={onClose} disabled={held} />
            <span className="lc-wizard-footer-advance">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={previewAll}
                disabled={open.length === 0 || !allConfigured || previewing}
              >
                {previewing ? 'Calculando…' : 'Calcular faturas'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => submit()}
                disabled={
                  !previewed || previewing || convertibleItems.length === 0 || batch.isPending
                }
              >
                {batch.isPending
                  ? 'Convertendo…'
                  : `Converter ${convertibleItems.length} ${
                      convertibleItems.length === 1 ? 'transação' : 'transações'
                    }`}
              </button>
            </span>
          </div>
        </>
      ) : (
        <>
          <p role="status">
            Resultado do lote — cada item foi processado de forma independente; falhas não
            desfazem os sucessos.
          </p>
          <ul className="lc-batch-list">
            {items.map((item) => (
              <li key={item.source.transactionId} className="lc-batch-item">
                <div className="lc-batch-item-head">
                  <strong>{item.source.description}</strong>
                  {item.result ? (
                    <span className={`badge ${RESULT_BADGES[item.result.status]}`}>
                      {BATCH_ITEM_STATUS_LABELS[item.result.status]}
                    </span>
                  ) : (
                    <span className="badge badge-neutral">Não enviada</span>
                  )}
                </div>
                {item.result?.status === 'FAILED' && item.result.message && (
                  <p className="lc-message lc-message-blocker">
                    {item.result.message}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="lc-wizard-footer" style={unconfirmed ? { flexWrap: 'wrap' } : undefined}>
            {unconfirmed && <UnconfirmedNote />}
            <DialogCancelButton onCancel={onClose} disabled={held}>
              Fechar
            </DialogCancelButton>
            {failedCount > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={retryFailed}
                disabled={batch.isPending}
              >
                {batch.isPending
                  ? 'Reenviando…'
                  : `Tentar novamente ${failedCount} ${failedCount === 1 ? 'falha' : 'falhas'}`}
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  )
}
