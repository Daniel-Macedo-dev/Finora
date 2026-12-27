import { useState } from 'react'
import { AlertOctagon, AlertTriangle } from 'lucide-react'
import Dialog, { DialogCancelButton } from '../../components/Dialog'
import { useSaveHold } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import Money from '../../components/Money'
import { errorMessage } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import { INVOICE_STATUS_LABELS } from '../credit-cards/types'
import { useCreditCards } from '../credit-cards/api'
import CardSelect from '../credit-cards/CardSelect'
import { useConversionPreview, useConvertLegacy } from './api'
import DateTextInput from './DateTextInput'
import {
  isConvertible,
  NOT_CONVERTIBLE_MESSAGE,
  type ConversionInventoryItem,
  type ConversionPreview,
} from './types'

/**
 * `label` is the short name the stepper shows (five of them must fit one line in
 * the dialog); `title` is the full name, kept as the tooltip.
 */
const STEPS = [
  { label: 'Origem', title: 'Origem' },
  { label: 'Cartão', title: 'Cartão e compra' },
  { label: 'Parcelas', title: 'Parcelas e faturas' },
  { label: 'Impacto', title: 'Impacto financeiro' },
  { label: 'Confirmar', title: 'Confirmação' },
]

interface LegacyConversionWizardProps {
  source: ConversionInventoryItem
  /** Whether the list behind the dialog still brings the record. */
  listed?: boolean
  onClose: () => void
  onConverted: (conversionId: number) => void
}

/**
 * Assisted single conversion. Steps 3-5 render the backend's deterministic
 * preview verbatim — installment schedule, invoice cycles, limit effect and
 * monthly redistribution are never recomputed in the client — and
 * confirmation stays disabled while the preview reports blockers.
 */
export default function LegacyConversionWizard({
  source,
  listed = true,
  onClose,
  onConverted,
}: LegacyConversionWizardProps) {
  const [step, setStep] = useState(0)
  const [cardId, setCardId] = useState('')
  /** What the person typed as effective date; null follows the record's date. */
  const [typedDate, setTypedDate] = useState<string | null>(null)
  const [installments, setInstallments] = useState('1')
  /** The date and amount as last seen, from the list or from a preview. */
  const [record, setRecord] = useState({ date: source.date, amount: source.amount })
  const [seenSource, setSeenSource] = useState(source)
  const [seenListed, setSeenListed] = useState(listed)
  const [changed, setChanged] = useState(false)

  const cards = useCreditCards()
  const preview = useConversionPreview()
  const convert = useConvertLegacy()
  const { held, unconfirmed } = useSaveHold(convert.isPending)

  const effectiveDate = typedDate ?? record.date
  const activeCards = (cards.data ?? []).filter((card) => !card.archived)
  const result = preview.data ?? null
  const parametersReady = cardId !== '' && effectiveDate !== '' && Number(installments) >= 1

  // The wizard's own confirmation makes the list drop or refuse the record.
  const settled = convert.isPending || convert.isSuccess
  const refused = !settled && !isConvertible(source)
  const unlisted = !settled && !listed

  /**
   * Takes a date and amount that differ from `known`, unless the record has
   * moved on from it meanwhile. Returns what was taken, or null when equal.
   */
  function follow(next: { date: string; amount: number }, known: typeof record) {
    if (next.date === known.date && next.amount === known.amount) return null
    const seen = { date: next.date, amount: next.amount }
    setRecord((current) => (current === known ? seen : current))
    setChanged(true)
    return seen
  }

  // Another date or amount, a release or leaving the list voids the calculation.
  if (!settled && (source !== seenSource || listed !== seenListed)) {
    setSeenSource(source)
    setSeenListed(listed)
    const moved = follow(source, record)
    const released = isConvertible(source) && !isConvertible(seenSource)
    if (moved || released || (seenListed && !listed)) setStep((current) => Math.min(current, 1))
  }

  function fetchPreview(date = effectiveDate, known = record) {
    preview.mutate(
      {
        transactionId: source.transactionId,
        cardId: Number(cardId),
        effectivePurchaseDate: date,
        installmentCount: Number(installments),
      },
      {
        // Only the latest request reports here: a late answer is not applied.
        onSuccess: (answer) => {
          const seen = follow(answer.source, known)
          if (seen && typedDate === null && seen.date !== date) fetchPreview(seen.date, seen)
        },
      },
    )
  }

  function goToStep(next: number) {
    // Entering the preview steps always refetches: the parameters may have
    // changed and stale numbers must never be confirmed.
    if (next === 2 && step < 2) {
      fetchPreview()
    }
    setStep(next)
  }

  function handleConfirm() {
    if (refused || !result || !result.convertible) {
      return
    }
    convert.mutate(
      {
        transactionId: source.transactionId,
        cardId: result.card.cardId,
        effectivePurchaseDate: effectiveDate,
        installmentCount: result.installmentCount,
        firstInvoiceMonth: result.firstInvoiceMonth,
      },
      { onSuccess: (conversion) => onConverted(conversion.id) },
    )
  }

  const previewBody = preview.isPending ? (
    <p role="status">Calculando pré-visualização…</p>
  ) : preview.isError ? (
    <div role="alert" className="field-error">
      {errorMessage(preview.error)}
    </div>
  ) : null

  /**
   * All the preview's messages of one kind in a single notice. The text of each
   * is the API's, shown as it came; only the heading above them is the page's.
   */
  function messages(items: ConversionPreview['warnings'], tone: 'warning' | 'blocker') {
    if (items.length === 0) {
      return null
    }
    const blocker = tone === 'blocker'
    const Icon = blocker ? AlertOctagon : AlertTriangle
    const title = blocker
      ? items.length === 1
        ? 'Impede a conversão'
        : 'Impedem a conversão'
      : items.length === 1
        ? 'Ponto de atenção'
        : 'Pontos de atenção'
    return (
      <div className={`lc-notice lc-notice-${tone}`} role={blocker ? 'alert' : undefined}>
        <p className="lc-notice-title">
          <Icon size={16} aria-hidden="true" />
          {title}
        </p>
        <ul className="lc-notice-list">
          {items.map((message) => (
            <li key={message.code}>{message.message}</li>
          ))}
        </ul>
      </div>
    )
  }

  return (
    <Dialog
      open
      title={`Converter crédito legado`}
      onClose={onClose}
      busy={convert.isPending}
      // The fields of a step leave the screen with it: the choices say it.
      dirty={cardId !== '' || effectiveDate !== source.date || installments !== '1'}
      wide
    >
      <ol className="lc-stepper" aria-label="Etapas da conversão">
        {STEPS.map((entry, index) => (
          <li
            key={entry.label}
            className={`lc-step ${index === step ? 'lc-step-current' : ''} ${
              index < step ? 'lc-step-done' : ''
            }`}
            aria-current={index === step ? 'step' : undefined}
            title={entry.title}
          >
            <span className="lc-step-label">{entry.label}</span>
          </li>
        ))}
      </ol>

      {refused && (
        <p className="lc-message lc-message-blocker" role="alert">
          {source.stateMessage ?? NOT_CONVERTIBLE_MESSAGE}
        </p>
      )}
      {unlisted && !refused && (
        <p className="lc-message lc-message-warning" role="status">
          A transação saiu da lista: confira os dados antes de confirmar.
        </p>
      )}
      {changed && !refused && (
        <p className="lc-message lc-message-warning" role="status">
          A transação mudou: confira o valor e a data.
        </p>
      )}

      {step === 0 && (
        <>
          <dl className="lc-source-facts">
            <div>
              <dt>Descrição</dt>
              <dd>{source.description}</dd>
            </div>
            <div>
              <dt>Valor histórico</dt>
              <dd>
                <Money value={-record.amount} currency={source.currency} signed />
              </dd>
            </div>
            <div>
              <dt>Data original</dt>
              <dd>{formatDate(record.date)}</dd>
            </div>
            <div>
              <dt>Categoria</dt>
              <dd>{source.category.name}</dd>
            </div>
            {source.accountName && (
              <div>
                <dt>Conta vinculada</dt>
                <dd>{source.accountName}</dd>
              </div>
            )}
          </dl>
          <p className="lc-note">
            Estes dados são imutáveis: a transação original permanece no histórico como registro
            de auditoria e deixa de contar nas somas enquanto a conversão estiver ativa.
          </p>
        </>
      )}

      {step === 1 && (
        <form
          className="form-grid"
          onSubmit={(event) => {
            event.preventDefault()
            if (parametersReady && !refused) {
              goToStep(2)
            }
          }}
        >
          <FormField label="Cartão que receberá a compra">
            <CardSelect
              cards={cards.data ?? []}
              value={cardId}
              onChange={setCardId}
              requiredCurrency={source.currency}
              required
            />
          </FormField>
          {(cards.data ?? []).some((card) => card.currency !== source.currency) && (
            <p className="lc-note">
              A compra original é em {source.currency}: só cartões em {source.currency} podem
              recebê-la. Cartões em outra moeda aparecem desativados, porque o Finora não converte
              valores entre moedas.
            </p>
          )}
          <FormField
            label="Data efetiva da compra"
            hint="Normalmente a data original; define em qual fatura a compra entra."
          >
            <DateTextInput
              kind="date"
              required
              value={effectiveDate}
              onChange={setTypedDate}
            />
          </FormField>
          <FormField label="Número de parcelas">
            <input
              className="input"
              type="number"
              min="1"
              max="120"
              required
              value={installments}
              onChange={(event) => setInstallments(event.target.value)}
            />
          </FormField>
          {activeCards.length === 0 && !cards.isPending && (
            <p className="lc-note" role="alert">
              Você ainda não tem um cartão ativo. Cadastre um cartão em Cartões antes de
              converter.
            </p>
          )}
        </form>
      )}

      {step === 2 && (
        <>
          {previewBody}
          {result && (
            <>
              <p>
                {result.installmentCount === 1
                  ? 'A compra entra em 1 parcela na fatura abaixo.'
                  : `A compra entra em ${result.installmentCount} parcelas, começando na fatura de ${formatMonth(result.firstInvoiceMonth)}.`}
              </p>
              {messages(result.blockers, 'blocker')}
              <div
                className="lc-table-host lc-table-host-dialog table-wrap"
                role="region"
                tabIndex={0}
                aria-label="Parcelas e faturas da conversão"
              >
                <table className="data lc-table">
                  <caption className="visually-hidden">Parcelas e faturas da conversão</caption>
                  <thead>
                    <tr>
                      <th scope="col">Parcela</th>
                      <th scope="col" className="num">
                        Valor
                      </th>
                      <th scope="col">Fatura</th>
                      <th scope="col">Fechamento</th>
                      <th scope="col">Vencimento</th>
                      <th scope="col">Situação da fatura</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.installments.map((installment) => (
                      <tr key={installment.sequenceNumber}>
                        <td data-label="Parcela">
                          {installment.sequenceNumber}/{installment.totalInstallments}
                        </td>
                        <td className="num" data-label="Valor">
                          <Money value={installment.amount} currency={result.currency} />
                        </td>
                        <td data-secondary data-label="Fatura" data-show-label>
                          {formatMonth(installment.invoiceMonth)}
                        </td>
                        <td data-secondary data-label="Fechamento" data-show-label>
                          {formatDate(installment.closingDate)}
                        </td>
                        <td data-secondary data-label="Vencimento" data-show-label>
                          {formatDate(installment.dueDate)}
                        </td>
                        <td data-secondary data-label="Situação da fatura" data-show-label>
                          {installment.invoiceExists && installment.invoiceStatus
                            ? INVOICE_STATUS_LABELS[installment.invoiceStatus]
                            : 'Será criada'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {messages(result.warnings, 'warning')}
            </>
          )}
        </>
      )}

      {step === 3 && (
        <>
          {previewBody}
          {result && (
            <>
              {messages(result.blockers, 'blocker')}
              <div className="lc-impact-grid">
                <div className="card stat-card">
                  <span className="stat-label">Limite disponível antes</span>
                  <span className="stat-value">
                    <Money
                      value={result.limit.availableBefore}
                      currency={result.limit.currency}
                    />
                  </span>
                </div>
                <div className="card stat-card">
                  <span className="stat-label">Limite disponível depois</span>
                  {typeof result.limit.availableAfter !== 'number' ? (
                    <span className="lc-stat-reason">
                      Não calculado: o cartão é em {result.limit.currency} e a compra é em{' '}
                      {result.currency}. Sem cotação, o Finora não desconta a compra do limite.
                    </span>
                  ) : (
                    <span className="stat-value">
                      <Money
                        value={result.limit.availableAfter}
                        currency={result.limit.currency}
                      />
                    </span>
                  )}
                </div>
              </div>

              <h3 className="lc-subtitle">Redistribuição mensal da despesa</h3>
              <div
                className="lc-table-host lc-table-host-dialog table-wrap"
                role="region"
                tabIndex={0}
                aria-label="Redistribuição mensal da despesa"
              >
                <table className="data lc-table">
                  <thead>
                    <tr>
                      <th scope="col">Mês</th>
                      <th scope="col" className="num">
                        Variação da despesa
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.monthlyExpenseShift.map((shift) => (
                      <tr key={shift.month}>
                        <td data-label="Mês">{formatMonth(shift.month)}</td>
                        <td className="num" data-label="Variação da despesa">
                          <Money value={shift.delta} currency={result.currency} signed />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="lc-note">
                Orçamentos da categoria {result.source.category.name} passam a considerar as
                parcelas nos meses das faturas.
              </p>

              <h3 className="lc-subtitle">Caixa e previsão</h3>
              <p>{result.cashFlow.explanation}</p>
              <p>{result.forecastExplanation}</p>
              {messages(result.warnings, 'warning')}
            </>
          )}
        </>
      )}

      {step === 4 && result && (
        <>
          <dl className="lc-source-facts">
            <div>
              <dt>Origem</dt>
              <dd>{result.source.description}</dd>
            </div>
            <div>
              <dt>Valor total</dt>
              <dd>
                <Money value={result.totalAmount} currency={result.currency} />
              </dd>
            </div>
            <div>
              <dt>Cartão</dt>
              <dd>{result.card.name}</dd>
            </div>
            <div>
              <dt>Data efetiva</dt>
              <dd>{formatDate(effectiveDate)}</dd>
            </div>
            <div>
              <dt>Parcelas</dt>
              <dd>{result.installmentCount}×</dd>
            </div>
            <div>
              <dt>Primeira fatura</dt>
              <dd>{formatMonth(result.firstInvoiceMonth)}</dd>
            </div>
          </dl>
          <p className="lc-note">
            Ao confirmar, uma compra real será criada no cartão {result.card.name} com as
            parcelas acima, e a transação original deixará de contar nas somas — sem nunca
            contar duas vezes. Você pode estornar a conversão enquanto nenhuma fatura da compra
            tiver pagamento concluído.
          </p>
          {messages(result.blockers, 'blocker')}
          {convert.isError && (
            <div role="alert" className="field-error">
              {errorMessage(convert.error)}
            </div>
          )}
        </>
      )}

      <div className="lc-wizard-footer" style={unconfirmed ? { flexWrap: 'wrap' } : undefined}>
        {unconfirmed && <UnconfirmedNote />}
        <DialogCancelButton
          onCancel={step === 0 ? onClose : () => goToStep(step - 1)}
          goesBack={step > 0}
          // "Cancelar" follows the hold; "Voltar" waits for the answer.
          disabled={step === 0 ? held : convert.isPending}
        >
          {step === 0 ? 'Cancelar' : 'Voltar'}
        </DialogCancelButton>
        <span className="lc-wizard-footer-advance">
          {step < 4 ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => goToStep(step + 1)}
              disabled={
                refused ||
                (step >= 1 && !parametersReady) ||
                (step >= 2 && (preview.isPending || !result))
              }
            >
              Avançar
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirm}
              disabled={
                refused || !result || !result.convertible || convert.isPending || preview.isPending
              }
            >
              {convert.isPending
                ? 'Convertendo…'
                : 'Confirmar e criar compra real no cartão'}
            </button>
          )}
        </span>
      </div>
    </Dialog>
  )
}
