import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { HandCoins, PlusCircle, Undo2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, errorMessage } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import { CardPageLoading } from './CreditCardLoading'
import InvoiceAdjustmentForm from './InvoiceAdjustmentForm'
import InvoiceBreadcrumb from './InvoiceBreadcrumb'
import InvoicePaymentForm from './InvoicePaymentForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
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

  return (
    <>
      <InvoiceBreadcrumb cardId={cardId} cardName={cardName} />
      <PageHeader
        title={`Fatura de ${formatMonth(invoice.referenceMonth)}`}
        description={`Fecha em ${formatDate(invoice.closingDate)} · vence em ${formatDate(invoice.dueDate)}`}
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

      <section className="cc-section cc-invoice-summary" aria-labelledby="cc-invoice-heading">
        <h2 id="cc-invoice-heading" className="visually-hidden">
          Resumo da fatura
        </h2>
        <div className="cc-hero">
          <span className="cc-figure-label">Em aberto</span>
          <InvoiceStatusBadge status={invoice.status} />
          <Money
            value={invoice.outstandingAmount}
            currency={currency}
            className="cc-hero-figure"
          />
        </div>
        <dl className="cc-invoice-figures">
          <div>
            <dt className="cc-figure-label">Compras</dt>
            <dd>
              <Money value={invoice.purchaseTotal} currency={currency} />
            </dd>
          </div>
          <div>
            <dt className="cc-figure-label">Ajustes</dt>
            <dd>
              <Money value={invoice.adjustmentsNet} currency={currency} />
            </dd>
          </div>
          <div>
            <dt className="cc-figure-label">Total da fatura</dt>
            <dd>
              <Money value={invoice.invoiceTotal} currency={currency} />
            </dd>
          </div>
          <div>
            <dt className="cc-figure-label">Pago</dt>
            <dd>
              <Money value={invoice.amountPaid} currency={currency} />
            </dd>
          </div>
        </dl>
      </section>

      <section className="cc-section" aria-labelledby="cc-lines-heading">
        <h2 id="cc-lines-heading" className="cc-section-title">
          Lançamentos
        </h2>
        {data.installments.length === 0 && data.adjustments.length === 0 ? (
          <EmptyState title="Fatura sem lançamentos" />
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={linesLabel}>
            <table className="data cc-table">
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
                  const text = `${line.description}${line.merchant ? ` · ${line.merchant}` : ''}`
                  return (
                    <tr
                      key={`i-${line.id}`}
                      className={line.status === 'CANCELLED' ? 'cc-row-cancelled' : ''}
                    >
                      <td data-label="Compra">
                        <div className="cc-desc">
                          <span className="cc-desc-text">{text}</span>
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
                        <span
                          className="badge badge-neutral cc-badge-fit"
                          title={line.categoryName}
                        >
                          {line.categoryName}
                        </span>
                      </td>
                      <td data-secondary data-label="Parcela" data-show-label>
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
                    className={line.status === 'REVERSED' ? 'cc-row-cancelled' : ''}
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
                            className="btn btn-ghost btn-icon cc-undo"
                            onClick={() => {
                              reverseAdjustment.reset()
                              setReversingAdjustment(line)
                            }}
                            aria-label={`Estornar ajuste ${line.description}`}
                          >
                            <Undo2 size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td data-secondary data-empty data-label="Data da compra">
                      —
                    </td>
                    <td
                      data-secondary
                      data-label="Categoria"
                      data-empty={line.categoryName ? undefined : ''}
                    >
                      {line.categoryName ? (
                        <span
                          className="badge badge-neutral cc-badge-fit"
                          title={line.categoryName}
                        >
                          {line.categoryName}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td data-secondary data-empty data-label="Parcela">
                      —
                    </td>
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
                        className={
                          line.kind === 'CREDIT' || line.kind === 'REFUND' ? 'cc-credit' : ''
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
        {data.payments.length === 0 ? (
          <EmptyState
            title="Nenhum pagamento registrado"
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
                          className="btn btn-ghost btn-icon"
                          onClick={() => {
                            reverseMutation.reset()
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
          reverseAdjustment.error
            ? errorMessage(reverseAdjustment.error)
            : `Estornar o ajuste "${reversingAdjustment?.description}"? O total da fatura é recalculado e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={reverseAdjustment.isPending}
        onConfirm={() => {
          if (reversingAdjustment) {
            reverseAdjustment.mutate(reversingAdjustment.id, {
              onSuccess: () => setReversingAdjustment(null),
            })
          }
        }}
        onCancel={() => {
          setReversingAdjustment(null)
          reverseAdjustment.reset()
        }}
      />

      <ConfirmDialog
        open={reversing !== null}
        title="Estornar pagamento"
        message={
          reverseMutation.error
            ? errorMessage(reverseMutation.error)
            : `Estornar o pagamento de ${formatDate(reversing?.paidOn)}? O valor volta para a conta ${reversing?.accountName}, a fatura volta a ficar em aberto e o registro permanece no histórico.`
        }
        confirmLabel="Estornar"
        danger
        busy={reverseMutation.isPending}
        onConfirm={() => {
          if (reversing) {
            reverseMutation.mutate(reversing.id, {
              onSuccess: () => setReversing(null),
            })
          }
        }}
        onCancel={() => {
          setReversing(null)
          reverseMutation.reset()
        }}
      />
    </>
  )
}
