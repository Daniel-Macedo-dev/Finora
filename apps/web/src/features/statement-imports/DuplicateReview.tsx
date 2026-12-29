import Dialog from '../../components/Dialog'
import { useSaveHold } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import Money from '../../components/Money'
import { errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { usePatchItem } from './api'
import { DUPLICATE_STATUS_LABELS, type StatementItem } from './types'

interface DuplicateReviewProps {
  batchId: number
  item: StatementItem
  accountName: string
  onClose: () => void
}

function signedAmount(amount: number | null, type: string | null): number | null {
  if (amount === null) {
    return null
  }
  return type === 'EXPENSE' ? -amount : amount
}

/** Why a possible duplicate asks, from what it was matched with. */
function possibleReason({ matchedInvoicePayment, matchedTransaction, postedDate }: StatementItem) {
  if (matchedInvoicePayment) {
    return 'Este valor já saiu desta conta como pagamento da fatura. Se for o mesmo, pule este lançamento; importar contaria a saída duas vezes. Se for outro gasto, confira antes se ele já não foi importado.'
  }
  if (!matchedTransaction) {
    return 'Um lançamento igual já foi importado nesta conta. Decida se este é outro.'
  }
  const shared =
    matchedTransaction.date === postedDate
      ? 'com a mesma data, valor e descrição equivalente'
      : 'com data próxima, mesmo valor e descrição equivalente'
  return `Encontramos uma transação existente ${shared}. Compare os dois lados e decida.`
}

/**
 * Side-by-side review of a possible duplicate: the statement row against
 * the Finora transaction or invoice payment that matched it. The user decides
 * explicitly — skip, or import anyway — and the decision is stored.
 * A row without a bank id that repeats inside the file imports as it is, so
 * the only decision left is to skip it. Exact duplicates, and repeats of a
 * bank id, only explain themselves.
 */
export default function DuplicateReview({
  batchId,
  item,
  accountName,
  onClose,
}: DuplicateReviewProps) {
  const patchItem = usePatchItem()
  const possible = item.duplicateStatus === 'POSSIBLE_DUPLICATE'
  const withinFile = item.duplicateStatus === 'DUPLICATE_WITHIN_FILE'
  const repeatedRow = withinFile && !item.externalId
  // A repeated row already left out, imported or undone has nothing to skip.
  const canSkip =
    possible ||
    (repeatedRow && item.included && item.status !== 'IMPORTED' && item.status !== 'UNDONE')
  const match = item.matchedTransaction
  const payment = item.matchedInvoicePayment
  const { held, unconfirmed } = useSaveHold(patchItem.isPending)

  function decide(patch: { included?: boolean; duplicateOverride?: boolean }) {
    patchItem.mutate({ batchId, itemId: item.id, patch }, { onSuccess: onClose })
  }

  return (
    <Dialog open busy={patchItem.isPending} title="Revisar duplicidade" onClose={onClose} wide>
      <p className="si-intro">
        {possible && possibleReason(item)}
        {item.duplicateStatus === 'EXACT_DUPLICATE' &&
          'Este lançamento tem a mesma identidade de um lançamento já importado nesta conta e não pode ser importado de novo.'}
        {repeatedRow &&
          'Este lançamento aparece mais de uma vez no arquivo. Se foram dois lançamentos de verdade, pode importar todos. Se for repetição, pule este.'}
        {withinFile &&
          !repeatedRow &&
          'Este lançamento se repete dentro do próprio arquivo. Apenas a primeira ocorrência pode ser importada.'}
      </p>

      <div className="si-duplicate-compare">
        <section className="si-duplicate-side" aria-label="Lançamento do extrato">
          <h3 className="si-subtitle">
            Lançamento do extrato{' '}
            <span className="badge badge-warning">
              {DUPLICATE_STATUS_LABELS[item.duplicateStatus]}
            </span>
          </h3>
          <dl className="si-duplicate-facts">
            <div>
              <dt>Data</dt>
              <dd>{formatDate(item.postedDate)}</dd>
            </div>
            <div>
              <dt>Descrição</dt>
              <dd>{item.description ?? '—'}</dd>
            </div>
            <div>
              <dt>Valor</dt>
              <dd>
                <Money
                  value={signedAmount(item.amount, item.type)}
                  currency={item.currency}
                  signed={item.type === 'INCOME'}
                />
              </dd>
            </div>
            <div>
              <dt>Conta de destino</dt>
              <dd>{accountName}</dd>
            </div>
            {item.externalId && (
              <div>
                <dt>Identificador do banco</dt>
                <dd>{item.externalId}</dd>
              </div>
            )}
          </dl>
        </section>

        {match && (
          <section className="si-duplicate-side" aria-label="Transação existente no Finora">
            <h3 className="si-subtitle">Transação existente no Finora</h3>
            <dl className="si-duplicate-facts">
              <div>
                <dt>Data</dt>
                <dd>{formatDate(match.date)}</dd>
              </div>
              <div>
                <dt>Descrição</dt>
                <dd>{match.description}</dd>
              </div>
              <div>
                <dt>Valor</dt>
                <dd>
                  {/* The matched transaction's own currency: duplicate matching
                      is account-scoped, so this agreeing with the item's
                      currency is observable rather than assumed. */}
                  <Money
                    value={signedAmount(match.amount, match.type)}
                    currency={match.currency}
                    signed={match.type === 'INCOME'}
                  />
                </dd>
              </div>
              {match.categoryName && (
                <div>
                  <dt>Categoria</dt>
                  <dd>{match.categoryName}</dd>
                </div>
              )}
            </dl>
          </section>
        )}

        {payment && (
          <section className="si-duplicate-side" aria-label="Pagamento de fatura já registrado">
            <h3 className="si-subtitle">Pagamento de fatura já registrado</h3>
            <dl className="si-duplicate-facts">
              <div>
                <dt>Data</dt>
                <dd>{formatDate(payment.date)}</dd>
              </div>
              <div>
                <dt>Cartão</dt>
                <dd>{payment.cardName}</dd>
              </div>
              <div>
                <dt>Valor</dt>
                <dd>
                  <Money value={-payment.amount} currency={payment.currency} />
                </dd>
              </div>
            </dl>
          </section>
        )}
      </div>

      {patchItem.isError && (
        <p className="field-error" role="alert">
          {errorMessage(patchItem.error)}
        </p>
      )}

      <div className="form-footer">
        {unconfirmed && <UnconfirmedNote />}
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={held}>
          Fechar
        </button>
        {canSkip && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => decide({ included: false })}
            disabled={patchItem.isPending}
          >
            Pular este lançamento
          </button>
        )}
        {possible && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => decide({ duplicateOverride: true, included: true })}
            disabled={patchItem.isPending}
          >
            {patchItem.isPending ? 'Salvando…' : 'Importar mesmo assim'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
