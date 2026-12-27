import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { HandCoins, PlusCircle, Undo2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, errorMessage, writeFailure } from '../../components/states'
import { MiniCard } from '../../components/signature'
import { useCategories } from '../shared/api'
import { dotColorByName } from '../transactions/categoryDot'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { formatDate, formatMonth } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import { CardPageLoading } from './CreditCardLoading'
import InvoiceAdjustmentForm from './InvoiceAdjustmentForm'
import InvoiceBreadcrumb from './InvoiceBreadcrumb'
import InvoiceEquation from './InvoiceEquation'
import InvoicePaymentForm from './InvoicePaymentForm'
import {
  useCreateAdjustment,
  useCreditCard,
  useInvoiceDetail,
  usePayInvoice,
  useReverseAdjustment,
  useReversePayment,
} from './api'
import {
  ADJUSTMENT_KIND_LABELS,
  type AdjustmentRequest,
  type InvoiceAdjustmentLine,
  type InvoicePaymentLine,
  type PaymentRequest,
} from './types'
import './credit-cards.css'

// More than 20 characters with no space may not fit its column at the smallest
// window: such a text, and only it, may break inside a word (`.cc-long-word`).
function wrapClass(text: string, className = '') {
  return /\S{21}/.test(text) ? `${className} cc-long-word`.trim() : className || undefined
}

export default function InvoiceDetailPage() {
  const params = useParams()
  const cardId = Number(params.cardId)
  const invoiceId = Number(params.invoiceId)

  const card = useCreditCard(cardId)
  const detail = useInvoiceDetail(cardId, invoiceId)
  const categories = useCategories()
  const payMutation = usePayInvoice(cardId, invoiceId)
  const adjustMutation = useCreateAdjustment(cardId, invoiceId)
  const paymentReversal = useRecordConfirmation({
    mutation: useReversePayment(cardId, invoiceId),
    idOf: (payment: InvoicePaymentLine) => payment.id,
    variablesOf: (payment: InvoicePaymentLine) => payment.id,
  })
  const reversing = paymentReversal.record
  const adjustmentReversal = useRecordConfirmation({
    mutation: useReverseAdjustment(cardId, invoiceId),
    idOf: (line: InvoiceAdjustmentLine) => line.id,
    variablesOf: (line: InvoiceAdjustmentLine) => line.id,
  })
  const reversingAdjustment = adjustmentReversal.record

  const [paymentOpen, setPaymentOpen] = useState(false)
  const [adjustmentOpen, setAdjustmentOpen] = useState(false)

  // A full payment removes the button that opened its dialog, before or after the
  // dialog hands focus back to it. Either way the focus moves to the action left
  // beside where it was, never to <body>.
  const adjustButton = useRef<HTMLButtonElement>(null)
  const paidInFull = useRef(false)
  const outstanding = detail.data?.invoice.outstandingAmount
  useEffect(() => {
    if (!paidInFull.current || paymentOpen || outstanding === undefined || outstanding > 0) {
      return
    }
    paidInFull.current = false
    if (document.activeElement === document.body) {
      adjustButton.current?.focus()
    }
  }, [paymentOpen, outstanding])

  if (detail.isPending || detail.isError) {
    return (
      <>
        <InvoiceBreadcrumb cardId={cardId} cardName={card.data?.name ?? 'Cartão'} />
        <PageHeader title="Fatura" />
        {detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
        ) : (
          <CardPageLoading />
        )}
      </>
    )
  }
  const data = detail.data
  if (!data) {
    return null
  }
  const invoice = data.invoice
  // Every amount on this page — summary, installment, adjustment and payment
  // lines — is denominated in the invoice's currency; the lines carry none.
  const currency = invoice.currency
  // The name of the lines table, for its caption and for its scroll region.
  const linesLabel = `Parcelas e ajustes da fatura de ${formatMonth(invoice.referenceMonth)}`

  function handlePayment(request: PaymentRequest) {
    // The dialog only closes on success; a failure keeps the form (and its
    // error message) on screen.
    payMutation.mutate(request, {
      onSuccess: () => {
        paidInFull.current = request.amount >= invoice.outstandingAmount
        setPaymentOpen(false)
      },
    })
  }

  function handleAdjustment(request: AdjustmentRequest) {
    // Same contract as the payment: the dialog closes only on success.
    adjustMutation.mutate(request, { onSuccess: () => setAdjustmentOpen(false) })
  }

  const cardName = card.data?.name ?? 'Cartão'

  const adjustmentRefusals = placeRefusals(
    adjustmentReversal.lateRefusals,
    data.adjustments.map((line) => line.id),
  )
  const adjustmentRefusalNote = ({ id, record, error }: Refusal<InvoiceAdjustmentLine>) => (
    <div key={id} role="alert" className={wrapClass(record.description, 'field-error')}>
      {writeFailure(
        `Não foi possível estornar o ajuste “${record.description}”`,
        `Ajuste “${record.description}”`,
        error,
      )}
    </div>
  )
  const paymentRefusals = placeRefusals(
    paymentReversal.lateRefusals,
    data.payments.map((payment) => payment.id),
  )
  const paymentRefusalNote = ({ id, record, error }: Refusal<InvoicePaymentLine>) => (
    <div key={id} role="alert" className={wrapClass(record.accountName, 'field-error')}>
      {writeFailure(
        `Não foi possível estornar o pagamento de ${formatDate(record.paidOn)} (${record.accountName})`,
        `Pagamento de ${formatDate(record.paidOn)} (${record.accountName})`,
        error,
      )}
    </div>
  )

  return (
    <div className="cc-invoice-page">
      <InvoiceBreadcrumb cardId={cardId} cardName={cardName} />
      <PageHeader
        title={`Fatura de ${formatMonth(invoice.referenceMonth)}`}
        description={
          <span className="cc-identity">
            <MiniCard />
            <span className="cc-identity-name">{cardName}</span>
            {card.data?.lastFourDigits && (
              <span className="cc-identity-last">final {card.data.lastFourDigits}</span>
            )}
          </span>
        }
      />

      <div className="cc-invoice-layout">
        {/* The sum and its buttons come first in the document, so the keyboard
            reaches them before the entries; the stylesheet draws them on the right. */}
        <InvoiceEquation
          invoice={invoice}
          actions={
            <>
              {invoice.outstandingAmount > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    payMutation.reset()
                    setPaymentOpen(true)
                  }}
                >
                  <HandCoins size={16} aria-hidden="true" />
                  Pagar fatura
                </button>
              )}
              <button
                ref={adjustButton}
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  adjustMutation.reset()
                  setAdjustmentOpen(true)
                }}
              >
                <PlusCircle size={16} aria-hidden="true" />
                Novo ajuste
              </button>
            </>
          }
        />

        <div className="cc-invoice-entries">
          <section className="cc-section" aria-labelledby="cc-lines-heading">
            <h2 id="cc-lines-heading" className="cc-section-title">
              Lançamentos
            </h2>
            {adjustmentRefusals.unlisted.map(adjustmentRefusalNote)}
            {data.installments.length === 0 && data.adjustments.length === 0 ? (
              <EmptyState title="Fatura sem lançamentos" />
            ) : (
              <div className="table-wrap" role="region" tabIndex={0} aria-label={linesLabel}>
                <table className="data cc-table cc-lines">
                  <caption className="visually-hidden">{linesLabel}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Compra</th>
                      <th scope="col">Data da compra</th>
                      <th scope="col">Categoria</th>
                      <th scope="col">Parcela</th>
                      <th scope="col" className="num">
                        Valor
                      </th>
                      {/* The undo is in the description cell; beside the sum it is
                          drawn over this column, at the end of its row. */}
                      <th scope="col" className="cc-col-collapsed">
                        <span className="visually-hidden">Ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.installments.map((line) => {
                      return (
                        <tr
                          key={`i-${line.id}`}
                          className={line.status === 'CANCELLED' ? 'cc-row-cancelled' : ''}
                        >
                          <td data-label="Compra">
                            <div className="cc-desc">
                              <span className={wrapClass(line.description, 'cc-desc-text')}>
                                {line.description}
                              </span>
                              {line.merchant && line.merchant !== line.description && (
                                <span className={wrapClass(line.merchant, 'cc-merchant')}>
                                  {line.merchant}
                                </span>
                              )}
                              {line.status === 'CANCELLED' && (
                                <span
                                  className="badge badge-neutral cc-badge-fit"
                                  title="Cancelada"
                                >
                                  Cancelada
                                </span>
                              )}
                            </div>
                          </td>
                          <td data-secondary data-label="Data da compra">
                            {formatDate(line.purchaseDate)}
                          </td>
                          <td data-secondary data-label="Categoria">
                            <span className="cc-cat" title={line.categoryName}>
                              <span
                                className="cc-dot"
                                data-category-mark=""
                                style={{
                                  backgroundColor: dotColorByName(
                                    line.categoryName,
                                    categories.data,
                                  ),
                                }}
                                aria-hidden="true"
                              />
                              <span className="cc-cat-name">{line.categoryName}</span>
                            </span>
                          </td>
                          <td data-secondary data-label="Parcela" className="cc-installment">
                            {line.sequenceNumber}/{line.totalInstallments}
                          </td>
                          <td className="num" data-label="Valor">
                            <Money value={line.amount} currency={currency} />
                          </td>
                          <td data-actions className="cc-col-collapsed" />
                        </tr>
                      )
                    })}
                    {data.adjustments.map((line) => (
                      <tr
                        key={`a-${line.id}`}
                        className={
                          line.status === 'REVERSED'
                            ? 'cc-row-adjustment cc-row-cancelled'
                            : 'cc-row-adjustment'
                        }
                      >
                        {/* An adjustment has no purchase date: its description takes
                            that column too. */}
                        <td data-label="Compra" colSpan={2}>
                          <div className="cc-desc cc-desc-with-action">
                            <div className="cc-desc-main">
                              <span className={wrapClass(line.description, 'cc-desc-text')}>
                                {line.description}
                              </span>
                              <span
                                className="badge badge-neutral cc-badge-fit"
                                title={ADJUSTMENT_KIND_LABELS[line.kind]}
                              >
                                {ADJUSTMENT_KIND_LABELS[line.kind]}
                              </span>
                              {line.status === 'REVERSED' && (
                                <span
                                  className="badge badge-neutral cc-badge-fit"
                                  title="Estornado"
                                >
                                  Estornado
                                </span>
                              )}
                            </div>
                            {line.status === 'ACTIVE' && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon cc-undo cc-undo-quiet"
                                onClick={() => {
                                  adjustmentReversal.open(line)
                                }}
                                aria-label={`Estornar ajuste ${line.description}`}
                              >
                                <Undo2 size={16} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          {adjustmentRefusals.of(line.id).map(adjustmentRefusalNote)}
                        </td>
                        <td data-secondary data-label="Categoria">
                          <span className="cc-cat" title={line.categoryName ?? 'Ajuste'}>
                            <span
                              className="cc-dot"
                              data-category-mark=""
                              style={{
                                backgroundColor: dotColorByName(
                                  line.categoryName ?? 'Ajuste',
                                  categories.data,
                                ),
                              }}
                              aria-hidden="true"
                            />
                            <span className="cc-cat-name">{line.categoryName ?? 'Ajuste'}</span>
                          </span>
                        </td>
                        <td data-secondary data-empty data-label="Parcela" />
                        <td className="num" data-label="Valor">
                          {/* The tone follows the kind the API returns: a credit or a
                              store refund is green, every charge stays neutral. */}
                          <Money
                            value={
                              line.kind === 'CREDIT' || line.kind === 'REFUND'
                                ? -line.amount
                                : line.amount
                            }
                            currency={currency}
                            tone={
                              line.kind === 'CREDIT' || line.kind === 'REFUND'
                                ? 'positive'
                                : undefined
                            }
                          />
                        </td>
                        <td data-actions className="cc-col-collapsed" />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="cc-section" aria-labelledby="cc-payments-heading">
            <h2 id="cc-payments-heading" className="cc-section-title">
              Pagamentos
            </h2>
            {paymentRefusals.unlisted.map(paymentRefusalNote)}
            {data.payments.length === 0 ? (
              <EmptyState
                title="Nenhum pagamento registrado nesta fatura ainda."
                description="O pagamento reduz o saldo da conta escolhida na data dele, mas não cria uma nova despesa."
              />
            ) : (
              <div
                className="table-wrap"
                role="region"
                tabIndex={0}
                aria-label="Pagamentos da fatura"
              >
                <table className="data cc-table">
                  <caption className="visually-hidden">Pagamentos da fatura</caption>
                  <thead>
                    <tr>
                      <th scope="col">Data</th>
                      <th scope="col">Conta</th>
                      <th scope="col">Situação</th>
                      <th scope="col" className="num">
                        Valor
                      </th>
                      <th scope="col">
                        <span className="visually-hidden">Ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((payment) => (
                      <tr
                        key={payment.id}
                        className={payment.status === 'REVERSED' ? 'cc-row-cancelled' : ''}
                      >
                        <td data-label="Data">{formatDate(payment.paidOn)}</td>
                        <td data-secondary data-label="Conta">
                          <span className={wrapClass(payment.accountName)}>
                            {payment.accountName}
                          </span>
                          {paymentRefusals.of(payment.id).map(paymentRefusalNote)}
                        </td>
                        <td data-secondary data-label="Situação">
                          {/* Neutral: green on this page means a credit or a paid invoice. */}
                          <span className="badge badge-neutral">
                            {payment.status === 'REVERSED' ? 'Estornado' : 'Efetuado'}
                          </span>
                        </td>
                        <td className="num" data-label="Valor">
                          <Money value={payment.amount} currency={currency} />
                        </td>
                        <td data-actions>
                          {payment.status === 'COMPLETED' && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon cc-undo-quiet"
                              onClick={() => {
                                paymentReversal.open(payment)
                              }}
                              aria-label={`Estornar pagamento de ${formatDate(payment.paidOn)}`}
                            >
                              <Undo2 size={16} aria-hidden="true" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      <Dialog
        open={paymentOpen}
        title={`Pagar fatura de ${formatMonth(invoice.referenceMonth)}`}
        onClose={() => setPaymentOpen(false)}
        wide
      >
        <InvoicePaymentForm
          invoice={invoice}
          defaultAccountId={card.data?.defaultPaymentAccountId ?? null}
          busy={payMutation.isPending}
          submitError={payMutation.error}
          onSubmit={handlePayment}
          onCancel={() => setPaymentOpen(false)}
        />
      </Dialog>

      <Dialog
        open={adjustmentOpen}
        title="Novo ajuste"
        onClose={() => setAdjustmentOpen(false)}
        wide
      >
        <InvoiceAdjustmentForm
          currency={currency}
          busy={adjustMutation.isPending}
          submitError={adjustMutation.error}
          onSubmit={handleAdjustment}
          onCancel={() => setAdjustmentOpen(false)}
        />
      </Dialog>

      <ConfirmDialog
        open={reversingAdjustment !== null}
        title="Estornar ajuste"
        message={
          adjustmentReversal.error != null
            ? errorMessage(adjustmentReversal.error)
            : `Estornar o ajuste "${reversingAdjustment?.description}"? O total da fatura é recalculado e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={adjustmentReversal.sending}
        blocked={adjustmentReversal.blocked}
        onConfirm={() => adjustmentReversal.send()}
        onCancel={adjustmentReversal.close}
      />

      <ConfirmDialog
        open={reversing !== null}
        title="Estornar pagamento"
        message={
          paymentReversal.error != null
            ? errorMessage(paymentReversal.error)
            : `Estornar o pagamento de ${formatMoney(reversing?.amount, currency)}, feito em ${formatDate(reversing?.paidOn)}? O valor volta para a conta ${reversing?.accountName}, a fatura volta a ficar em aberto e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={paymentReversal.sending}
        blocked={paymentReversal.blocked}
        onConfirm={() => paymentReversal.send()}
        onCancel={paymentReversal.close}
      />
    </div>
  )
}
