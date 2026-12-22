import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { HandCoins, PlusCircle, Undo2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, errorMessage } from '../../components/states'
import { MiniCard } from '../../components/signature'
import { useCategories } from '../shared/api'
import { dotColorByName } from '../transactions/categoryDot'
import { formatDate, formatMonth } from '../../lib/format'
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

export default function InvoiceDetailPage() {
  const params = useParams()
  const cardId = Number(params.cardId)
  const invoiceId = Number(params.invoiceId)

  const card = useCreditCard(cardId)
  const detail = useInvoiceDetail(cardId, invoiceId)
  const categories = useCategories()
  const payMutation = usePayInvoice(cardId, invoiceId)
  const reverseMutation = useReversePayment(cardId, invoiceId)
  const adjustMutation = useCreateAdjustment(cardId, invoiceId)
  const reverseAdjustment = useReverseAdjustment(cardId, invoiceId)

  const [paymentOpen, setPaymentOpen] = useState(false)
  const [reversing, setReversing] = useState<InvoicePaymentLine | null>(null)
  const [adjustmentOpen, setAdjustmentOpen] = useState(false)
  const [reversingAdjustment, setReversingAdjustment] = useState<InvoiceAdjustmentLine | null>(
    null,
  )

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
    payMutation.mutate(request, { onSuccess: () => setPaymentOpen(false) })
  }

  function handleAdjustment(request: AdjustmentRequest) {
    // Same contract as the payment: the dialog closes only on success.
    adjustMutation.mutate(request, { onSuccess: () => setAdjustmentOpen(false) })
  }

  const cardName = card.data?.name ?? 'Cartão'
  // One mutation serves every line: its error belongs to the line it was sent
  // for, and is shown on the page when that confirmation is no longer open.
  const adjustmentFailedHere = reverseAdjustment.variables === reversingAdjustment?.id
  const paymentFailedHere = reverseMutation.variables === reversing?.id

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
        actions={
          <div className="cc-detail-actions">
            <button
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
          </div>
        }
      />

      <InvoiceEquation invoice={invoice} />

      <section className="cc-section" aria-labelledby="cc-lines-heading">
        <h2 id="cc-lines-heading" className="cc-section-title">
          Lançamentos
        </h2>
        {reverseAdjustment.error && !adjustmentFailedHere && (
          <div role="alert" className="field-error">
            {errorMessage(reverseAdjustment.error)}
          </div>
        )}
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
                  {/* The undo lives on the adjustment's title line; the column
                      stays for the table's shape and takes no room. */}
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
                          <span className="cc-desc-text">{line.description}</span>
                          {line.merchant && line.merchant !== line.description && (
                            <span className="cc-merchant">{line.merchant}</span>
                          )}
                          {line.status === 'CANCELLED' && (
                            <span className="badge badge-neutral cc-badge-fit" title="Cancelada">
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
                            style={{ backgroundColor: dotColorByName(line.categoryName, categories.data) }}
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
                    <td data-label="Compra">
                      <div className="cc-desc cc-desc-with-action">
                        <div className="cc-desc-main">
                          <span className="cc-desc-text">{line.description}</span>
                          <span
                            className="badge badge-neutral cc-badge-fit"
                            title={ADJUSTMENT_KIND_LABELS[line.kind]}
                          >
                            {ADJUSTMENT_KIND_LABELS[line.kind]}
                          </span>
                          {line.status === 'REVERSED' && (
                            <span className="badge badge-neutral cc-badge-fit" title="Estornado">
                              Estornado
                            </span>
                          )}
                        </div>
                        {line.status === 'ACTIVE' && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon cc-undo cc-undo-quiet"
                            onClick={() => {
                              // Never reset a mutation still on its way: that detaches
                              // from it, dropping its callbacks and hiding its error.
                              if (!reverseAdjustment.isPending) reverseAdjustment.reset()
                              setReversingAdjustment(line)
                            }}
                            aria-label={`Estornar ajuste ${line.description}`}
                          >
                            <Undo2 size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td data-secondary data-empty data-label="Data da compra" />
                    <td data-secondary data-label="Categoria">
                      <span className="cc-cat" title={line.categoryName ?? 'Ajuste'}>
                        <span
                          className="cc-dot"
                          data-category-mark=""
                          style={{
                            backgroundColor: dotColorByName(line.categoryName ?? 'Ajuste', categories.data),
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
                          line.kind === 'CREDIT' || line.kind === 'REFUND' ? 'positive' : undefined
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
        {reverseMutation.error && !paymentFailedHere && (
          <div role="alert" className="field-error">
            {errorMessage(reverseMutation.error)}
          </div>
        )}
        {data.payments.length === 0 ? (
          <EmptyState
            title="Nenhum pagamento registrado nesta fatura ainda."
            description="O pagamento reduz o saldo da conta escolhida, mas não cria uma nova despesa."
          />
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label="Pagamentos da fatura">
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
                      {payment.accountName}
                    </td>
                    <td data-secondary data-label="Situação">
                      {payment.status === 'REVERSED' ? (
                        <span className="badge badge-neutral">Estornado</span>
                      ) : (
                        <span className="badge badge-positive">Efetuado</span>
                      )}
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
                            if (!reverseMutation.isPending) reverseMutation.reset()
                            setReversing(payment)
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
          reverseAdjustment.error && adjustmentFailedHere
            ? errorMessage(reverseAdjustment.error)
            : `Estornar o ajuste "${reversingAdjustment?.description}"? O total da fatura é recalculado e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={reverseAdjustment.isPending}
        onConfirm={() => {
          if (reversingAdjustment) {
            reverseAdjustment.mutate(reversingAdjustment.id, {
              onSuccess: (_data, lineId) =>
                setReversingAdjustment((current) => (current?.id === lineId ? null : current)),
            })
          }
        }}
        onCancel={() => {
          setReversingAdjustment(null)
          if (!reverseAdjustment.isPending) reverseAdjustment.reset()
        }}
      />

      <ConfirmDialog
        open={reversing !== null}
        title="Estornar pagamento"
        message={
          reverseMutation.error && paymentFailedHere
            ? errorMessage(reverseMutation.error)
            : `Estornar o pagamento de ${formatDate(reversing?.paidOn)}? O valor volta para a conta ${reversing?.accountName}, a fatura volta a ficar em aberto e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={reverseMutation.isPending}
        onConfirm={() => {
          if (reversing) {
            reverseMutation.mutate(reversing.id, {
              onSuccess: (_data, paymentId) =>
                setReversing((current) => (current?.id === paymentId ? null : current)),
            })
          }
        }}
        onCancel={() => {
          setReversing(null)
          if (!reverseMutation.isPending) reverseMutation.reset()
        }}
      />
    </div>
  )
}
