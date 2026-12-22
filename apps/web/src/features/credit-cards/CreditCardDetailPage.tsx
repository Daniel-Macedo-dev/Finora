import { useId, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import { formatDate, formatMonth } from '../../lib/format'
import CardUtilization, { CardMark } from './CardUtilization'
import { CardPageLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import CreditPurchaseForm from './CreditPurchaseForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import {
  useArchiveCreditCard,
  useCancelPurchase,
  useCardInvoices,
  useCardPurchases,
  useCreatePurchase,
  useCreditCard,
  useDeleteCreditCard,
  useUpdateCreditCard,
  useUpdatePurchase,
} from './api'
import {
  CARD_BRAND_LABELS,
  type CardPurchase,
  type CreditCardRequest,
  type InvoiceSummary,
  type PurchaseRequest,
} from './types'
import './credit-cards.css'

/* ---------- invoices: featured, overdue, future, history ---------- */

/**
 * Display-only grouping of what the API sent: the group an invoice falls in
 * follows its `status`. No amount is added up here; every row shows the
 * outstanding amount the API gave for that invoice.
 */
function groupInvoices(invoices: InvoiceSummary[]) {
  const featured =
    invoices.find((invoice) => invoice.status === 'OPEN') ??
    invoices.find((invoice) => invoice.status === 'CLOSED' || invoice.status === 'PARTIALLY_PAID') ??
    null
  const rest = invoices.filter((invoice) => invoice !== featured)
  return {
    featured,
    overdue: rest.filter((invoice) => invoice.status === 'OVERDUE'),
    upcoming: rest.filter((invoice) => invoice.status === 'UPCOMING'),
    history: rest.filter((invoice) => invoice.status !== 'OVERDUE' && invoice.status !== 'UPCOMING'),
  }
}

type InvoiceTableKind = 'history' | 'overdue' | 'future'

/**
 * An invoice table in the shared reflow contract (a table from 640, stacked rows
 * below). The overdue one keeps only month, due date and what is owed; the
 * future one leaves out the status, which the group already says.
 */
function InvoiceTable({
  cardId,
  invoices,
  kind,
  label,
}: {
  cardId: number
  invoices: InvoiceSummary[]
  kind: InvoiceTableKind
  label: string
}) {
  const full = kind !== 'overdue'
  return (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={label}>
      <table className="data cc-table">
        <caption className="visually-hidden">{label}</caption>
        <thead>
          <tr>
            <th scope="col">Mês</th>
            {full && <th scope="col">Fechamento</th>}
            <th scope="col">Vencimento</th>
            {kind === 'history' && <th scope="col">Status</th>}
            {full && (
              <th scope="col" className="num">
                Total
              </th>
            )}
            <th scope="col" className="num">
              Em aberto
            </th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((invoice) => (
            <tr key={invoice.id}>
              <td data-label="Mês">
                <Link
                  to={`/credit-cards/${cardId}/invoices/${invoice.id}`}
                  className="cc-month-link"
                >
                  {formatMonth(invoice.referenceMonth)}
                </Link>
              </td>
              {full && (
                <td data-secondary data-label="Fechamento" data-show-label>
                  {formatDate(invoice.closingDate)}
                </td>
              )}
              <td data-secondary data-label="Vencimento" data-show-label>
                {formatDate(invoice.dueDate)}
              </td>
              {kind === 'history' && (
                <td data-secondary data-label="Status">
                  <InvoiceStatusBadge status={invoice.status} />
                </td>
              )}
              {full && (
                <td data-secondary className="cc-total-cell" data-label="Total" data-show-label>
                  <Money value={invoice.invoiceTotal} currency={invoice.currency} />
                </td>
              )}
              <td className="num cc-open-cell" data-label="Em aberto" data-show-label>
                <Money
                  value={invoice.outstandingAmount}
                  currency={invoice.currency}
                  className={kind === 'overdue' ? 'cc-owed' : ''}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The invoice the page leads with: month, dates, status and what is still owed. */
function FeaturedInvoice({ cardId, invoice }: { cardId: number; invoice: InvoiceSummary }) {
  const headingId = useId()
  return (
    <article className="cc-featured" aria-labelledby={headingId}>
      <div className="cc-featured-main">
        <p className="cc-featured-kicker">
          {invoice.status === 'OPEN' ? 'Fatura atual' : 'Próxima a pagar'}
        </p>
        <h3 id={headingId} className="cc-featured-title">
          <Link
            to={`/credit-cards/${cardId}/invoices/${invoice.id}`}
            className="cc-featured-link"
          >
            {formatMonth(invoice.referenceMonth)}
            <ChevronRight size={20} aria-hidden="true" />
          </Link>
        </h3>
        <p className="cc-featured-dates">
          Fecha em {formatDate(invoice.closingDate)} · vence em {formatDate(invoice.dueDate)}
        </p>
        <InvoiceStatusBadge status={invoice.status} />
      </div>
      <div className="cc-featured-amount">
        <p className="cc-figure-label">Em aberto</p>
        <Money
          value={invoice.outstandingAmount}
          currency={invoice.currency}
          className="t-figure cc-featured-figure"
        />
        <p className="cc-featured-total">
          Total da fatura <Money value={invoice.invoiceTotal} currency={invoice.currency} />
        </p>
      </div>
    </article>
  )
}

/**
 * The invoices of a card, in the order a person acts on them: the open one
 * first, what is overdue under its own heading, the history, and the future
 * ones folded away behind a disclosure (closed by default, unless they are all
 * there is to show).
 */
function CardInvoices({ cardId, invoices }: { cardId: number; invoices: InvoiceSummary[] }) {
  const groups = groupInvoices(invoices)
  const futureId = useId()
  const onlyFuture =
    !groups.featured && groups.overdue.length === 0 && groups.history.length === 0
  // The default is decided once, from the first list this block is shown with,
  // and never re-derived: a refetch that brings a paid invoice must not fold the
  // disclosure under the reader (or make the page jump). Only a click toggles it.
  const [futureOpen, setFutureOpen] = useState(onlyFuture)
  const hasOthers =
    groups.featured !== null || groups.overdue.length > 0 || groups.upcoming.length > 0

  return (
    <div className="cc-invoices">
      {groups.featured && <FeaturedInvoice cardId={cardId} invoice={groups.featured} />}

      {groups.overdue.length > 0 && (
        <div className="cc-group">
          <h3 className="cc-group-title">Vencidas ({groups.overdue.length})</h3>
          <InvoiceTable
            cardId={cardId}
            invoices={groups.overdue}
            kind="overdue"
            label="Faturas vencidas do cartão"
          />
        </div>
      )}

      {groups.history.length > 0 && (
        <div className="cc-group">
          {hasOthers && <h3 className="cc-group-title">Histórico</h3>}
          <InvoiceTable
            cardId={cardId}
            invoices={groups.history}
            kind="history"
            label="Faturas do cartão"
          />
        </div>
      )}

      {groups.upcoming.length > 0 && (
        <div className="cc-group">
          <h3 className="cc-group-title">
            <button
              type="button"
              className="cc-disclosure"
              aria-expanded={futureOpen}
              aria-controls={futureOpen ? futureId : undefined}
              onClick={() => setFutureOpen((open) => !open)}
            >
              <ChevronDown size={16} aria-hidden="true" className="cc-disclosure-chevron" />
              Faturas futuras ({groups.upcoming.length})
            </button>
          </h3>
          {futureOpen && (
            <div id={futureId}>
              <InvoiceTable
                cardId={cardId}
                invoices={groups.upcoming}
                kind="future"
                label="Faturas futuras do cartão"
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------- the page ---------- */

export default function CreditCardDetailPage() {
  const params = useParams()
  const cardId = Number(params.cardId)
  const navigate = useNavigate()

  const card = useCreditCard(cardId)
  const invoices = useCardInvoices(cardId)
  const [purchasePage, setPurchasePage] = useState(0)
  const purchases = useCardPurchases(cardId, purchasePage)

  const [editOpen, setEditOpen] = useState(false)
  const [purchaseFormOpen, setPurchaseFormOpen] = useState(false)
  const [editingPurchase, setEditingPurchase] = useState<CardPurchase | null>(null)
  const [cancelling, setCancelling] = useState<CardPurchase | null>(null)
  const [archiveConfirm, setArchiveConfirm] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(false)

  const updateCard = useUpdateCreditCard()
  const archiveCard = useArchiveCreditCard()
  const deleteCard = useDeleteCreditCard()
  const createPurchase = useCreatePurchase(cardId)
  const updatePurchase = useUpdatePurchase(cardId)
  const cancelPurchase = useCancelPurchase(cardId)
  // A cancelled purchase stays listed but loses its row's buttons.
  const { headingRef: purchasesHeadingRef, requestFocus } = useFocusAfterDelete(
    cancelling !== null || purchases.isFetching,
  )

  // The header stays through loading and failure so the page never loses its
  // title or its way back; the body is shaped like the loaded page.
  if (card.isPending || card.isError) {
    return (
      <>
        <PageHeader
          title="Cartão"
          actions={
            <Link to="/credit-cards" className="btn btn-secondary">
              <ArrowLeft size={16} aria-hidden="true" />
              Cartões
            </Link>
          }
        />
        {card.isError ? (
          <ErrorState error={card.error} onRetry={() => card.refetch()} />
        ) : (
          <CardPageLoading />
        )}
      </>
    )
  }
  const data = card.data
  if (!data) {
    return null
  }

  function openNewPurchase() {
    setEditingPurchase(null)
    createPurchase.reset()
    updatePurchase.reset()
    setPurchaseFormOpen(true)
  }

  function openEditPurchase(purchase: CardPurchase) {
    setEditingPurchase(purchase)
    createPurchase.reset()
    updatePurchase.reset()
    setPurchaseFormOpen(true)
  }

  function handlePurchaseSubmit(request: PurchaseRequest) {
    const onSuccess = () => {
      setPurchaseFormOpen(false)
      setEditingPurchase(null)
    }
    if (editingPurchase) {
      updatePurchase.mutate({ purchaseId: editingPurchase.id, request }, { onSuccess })
    } else {
      createPurchase.mutate(request, { onSuccess })
    }
  }

  function handleCardSubmit(request: CreditCardRequest) {
    updateCard.mutate({ id: cardId, request }, { onSuccess: () => setEditOpen(false) })
  }

  function handleArchive() {
    archiveCard.mutate(
      { id: cardId, archive: !data!.archived },
      {
        onSuccess: () => setArchiveConfirm(false),
        onError: () => undefined,
      },
    )
  }

  function handleDelete() {
    // On refusal (e.g. the card is in use) the dialog stays open and shows the
    // server's reason; only a successful delete leaves this page.
    deleteCard.mutate(cardId, {
      onSuccess: () =>
        navigate('/credit-cards', { replace: true, state: { focusAfterDelete: true } }),
    })
  }

  // A refusal that arrives after its confirmation was closed is shown on the page.
  const lateDeleteError = deleteConfirm ? null : deleteCard.error
  const lateArchiveError = archiveConfirm ? null : archiveCard.error
  // One mutation serves every row: its error belongs to the purchase it was sent for.
  const cancelFailedHere = cancelPurchase.variables === cancelling?.id

  const invoiceList = invoices.data ?? []
  const purchaseData = purchases.data
  const brandLabel = CARD_BRAND_LABELS[data.brand]
  const issuerName = data.issuer?.trim() ?? ''
  const digits = data.lastFourDigits ? `•••• ${data.lastFourDigits}` : ''
  // With an issuer, the name line is the issuer and the brand moves down beside
  // the digits; without one the brand is the name line.
  const identityName = issuerName || brandLabel
  const identityMeta = [issuerName ? brandLabel : '', digits].filter(Boolean).join(' ')

  return (
    <>
      <p className="cc-back">
        <Link to="/credit-cards" className="cc-back-link">
          <ArrowLeft size={16} aria-hidden="true" />
          Cartões
        </Link>
      </p>

      <PageHeader
        title={data.name}
        description={`Fecha dia ${data.closingDay} · vence dia ${data.dueDay}`}
        actions={
          <div className="cc-detail-actions">
            {!data.archived && (
              <button type="button" className="btn btn-primary" onClick={openNewPurchase}>
                <Plus size={16} aria-hidden="true" />
                Nova compra
              </button>
            )}
            <ActionMenu
              label="Ações do cartão"
              trigger={
                <button type="button" className="btn btn-secondary cc-menu-trigger">
                  Mais ações
                  <ChevronDown size={16} aria-hidden="true" className="cc-menu-chevron" />
                </button>
              }
              items={[
                {
                  label: 'Editar',
                  icon: <Pencil size={16} aria-hidden="true" />,
                  onSelect: () => setEditOpen(true),
                },
                {
                  label: data.archived ? 'Desarquivar' : 'Arquivar',
                  icon: data.archived ? (
                    <ArchiveRestore size={16} aria-hidden="true" />
                  ) : (
                    <Archive size={16} aria-hidden="true" />
                  ),
                  onSelect: () => {
                    // Never reset a mutation still on its way: that detaches from
                    // it, dropping its mutate() callbacks and hiding its error.
                    if (!archiveCard.isPending) archiveCard.reset()
                    setArchiveConfirm(true)
                  },
                },
                {
                  label: 'Excluir cartão',
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  divided: true,
                  onSelect: () => {
                    if (!deleteCard.isPending) deleteCard.reset()
                    setDeleteConfirm(true)
                  },
                },
              ]}
            />
          </div>
        }
      />

      {lateDeleteError && (
        <div role="alert" className="field-error">
          {errorMessage(lateDeleteError)}
        </div>
      )}
      {lateArchiveError && (
        <div role="alert" className="field-error">
          {errorMessage(lateArchiveError)}
        </div>
      )}

      {data.archived && (
        <p className="cc-archived-note" role="status">
          <span className="badge badge-neutral">Encerrado</span>
          Este cartão está arquivado: o histórico permanece, mas ele não aceita novas compras.
        </p>
      )}

      <section className="cc-section cc-limit" aria-labelledby="cc-limit-heading">
        <h2 id="cc-limit-heading" className="cc-section-title">
          Limite
        </h2>
        <div className="cc-limit-body">
          <div className="cc-identity">
            <CardMark card={data} muted={data.archived} />
            <div className="cc-identity-text">
              <p className="cc-identity-name">{identityName}</p>
              {identityMeta && <p className="cc-identity-meta">{identityMeta}</p>}
            </div>
          </div>
          <CardUtilization limit={data.limit} currency={data.currency} />
        </div>
        <p className="cc-cycle-note">
          Compras feitas hoje entram na fatura de {formatMonth(data.currentCycle.referenceMonth)}{' '}
          (fecha em {formatDate(data.currentCycle.closingDate)}, vence em{' '}
          {formatDate(data.currentCycle.dueDate)}).
        </p>
      </section>

      <section className="cc-section" aria-labelledby="cc-invoices-heading">
        <h2 id="cc-invoices-heading" className="cc-section-title">
          Faturas
        </h2>
        {invoices.isPending ? (
          <LoadingCards variant="table" count={3} />
        ) : invoices.isError ? (
          <ErrorState error={invoices.error} onRetry={() => invoices.refetch()} />
        ) : invoiceList.length === 0 ? (
          <EmptyState
            title="Nenhuma fatura ainda"
            description="A primeira compra cria a fatura do ciclo correspondente."
          />
        ) : (
          <CardInvoices key={cardId} cardId={cardId} invoices={invoiceList} />
        )}
      </section>

      <section className="cc-section" aria-labelledby="cc-purchases-heading">
        <h2
          id="cc-purchases-heading"
          ref={purchasesHeadingRef}
          tabIndex={-1}
          className="cc-section-title"
        >
          Compras
        </h2>
        {cancelPurchase.error && !cancelFailedHere && (
          <div role="alert" className="field-error">
            {errorMessage(cancelPurchase.error)}
          </div>
        )}
        {purchases.isPending ? (
          <LoadingCards variant="table" count={3} />
        ) : purchases.isError ? (
          <ErrorState error={purchases.error} onRetry={() => purchases.refetch()} />
        ) : purchaseData && purchaseData.content.length === 0 ? (
          <EmptyState
            title="Nenhuma compra registrada"
            description="Registre a primeira compra deste cartão."
            action={
              !data.archived ? (
                <button type="button" className="btn btn-primary" onClick={openNewPurchase}>
                  <Plus size={16} aria-hidden="true" />
                  Nova compra
                </button>
              ) : undefined
            }
          />
        ) : purchaseData ? (
          <>
            <div className="table-wrap" role="region" tabIndex={0} aria-label="Compras do cartão">
              <table className="data cc-table">
                <caption className="visually-hidden">Compras do cartão</caption>
                <thead>
                  <tr>
                    <th scope="col">Data</th>
                    <th scope="col">Descrição</th>
                    <th scope="col">Categoria</th>
                    <th scope="col">Parcelas</th>
                    <th scope="col" className="num">
                      Total
                    </th>
                    <th scope="col">
                      <span className="visually-hidden">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {purchaseData.content.map((purchase) => (
                    <tr
                      key={purchase.id}
                      className={purchase.status === 'CANCELLED' ? 'cc-row-cancelled' : ''}
                    >
                      <td data-secondary data-label="Data">
                        {formatDate(purchase.purchaseDate)}
                      </td>
                      <td data-label="Descrição">
                        <div className="cc-desc">
                          <span className="cc-desc-text">{purchase.description}</span>
                          {purchase.status === 'CANCELLED' && (
                            <span className="badge badge-neutral cc-badge-fit" title="Cancelada">
                              Cancelada
                            </span>
                          )}
                        </div>
                      </td>
                      <td data-secondary data-label="Categoria">
                        <span
                          className="badge badge-neutral cc-badge-fit"
                          title={purchase.category.name}
                        >
                          {purchase.category.name}
                        </span>
                      </td>
                      <td data-secondary data-label="Parcelas" data-show-label>
                        {purchase.installmentCount}×
                      </td>
                      <td className="num" data-label="Total" data-show-label>
                        {/* A purchase carries no currency of its own: it is the card's. */}
                        <Money value={purchase.totalAmount} currency={data.currency} />
                      </td>
                      <td data-actions>
                        {purchase.status === 'ACTIVE' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => openEditPurchase(purchase)}
                              aria-label={`Editar ${purchase.description}`}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => {
                                if (!cancelPurchase.isPending) cancelPurchase.reset()
                                setCancelling(purchase)
                              }}
                              aria-label={`Cancelar ${purchase.description}`}
                            >
                              <XCircle size={16} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {purchaseData.totalPages > 1 && (
              <nav className="cc-pagination" aria-label="Paginação de compras">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={purchasePage === 0}
                  onClick={() => setPurchasePage((value) => value - 1)}
                >
                  Anterior
                </button>
                <span className="cc-pagination-info">
                  Página {purchaseData.page + 1} de {purchaseData.totalPages}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={purchaseData.page + 1 >= purchaseData.totalPages}
                  onClick={() => setPurchasePage((value) => value + 1)}
                >
                  Próxima
                </button>
              </nav>
            )}
          </>
        ) : null}
      </section>

      <Dialog open={editOpen} title="Editar cartão" onClose={() => setEditOpen(false)} wide>
        <CreditCardForm
          key={data.id}
          initial={data}
          busy={updateCard.isPending}
          submitError={updateCard.error}
          onSubmit={handleCardSubmit}
          onCancel={() => setEditOpen(false)}
        />
      </Dialog>

      <Dialog
        open={purchaseFormOpen}
        title={editingPurchase ? 'Editar compra' : 'Nova compra no cartão'}
        onClose={() => setPurchaseFormOpen(false)}
        wide
      >
        <CreditPurchaseForm
          key={editingPurchase?.id ?? 'new'}
          card={data}
          initial={editingPurchase ?? undefined}
          busy={createPurchase.isPending || updatePurchase.isPending}
          submitError={editingPurchase ? updatePurchase.error : createPurchase.error}
          onSubmit={handlePurchaseSubmit}
          onCancel={() => setPurchaseFormOpen(false)}
        />
      </Dialog>

      <ConfirmDialog
        open={cancelling !== null}
        title="Cancelar compra"
        message={
          cancelPurchase.error && cancelFailedHere
            ? errorMessage(cancelPurchase.error)
            : `Cancelar "${cancelling?.description}"? As parcelas deixam de contar nas faturas e o limite é liberado. O registro permanece no histórico.`
        }
        confirmLabel="Cancelar compra"
        danger
        busy={cancelPurchase.isPending}
        onConfirm={() => {
          if (cancelling) {
            cancelPurchase.mutate(cancelling.id, {
              onSuccess: (_data, purchaseId) => {
                requestFocus()
                setCancelling((current) => (current?.id === purchaseId ? null : current))
                cancelPurchase.reset()
              },
            })
          }
        }}
        onCancel={() => {
          setCancelling(null)
          if (!cancelPurchase.isPending) cancelPurchase.reset()
        }}
      />

      <ConfirmDialog
        open={deleteConfirm}
        title="Excluir cartão"
        message={
          deleteCard.error
            ? errorMessage(deleteCard.error)
            : `Excluir o cartão "${data.name}"? A exclusão é definitiva. Cartões com compras ou faturas não podem ser excluídos; arquive-os para manter o histórico.`
        }
        confirmLabel="Excluir"
        danger
        busy={deleteCard.isPending}
        onConfirm={handleDelete}
        onCancel={() => {
          setDeleteConfirm(false)
          if (!deleteCard.isPending) deleteCard.reset()
        }}
      />

      <ConfirmDialog
        open={archiveConfirm}
        title={data.archived ? 'Desarquivar cartão' : 'Arquivar cartão'}
        message={
          archiveCard.error
            ? errorMessage(archiveCard.error)
            : data.archived
              ? 'O cartão voltará a aceitar novas compras.'
              : 'O cartão deixa de aceitar novas compras; faturas e histórico permanecem. Cartões com saldo em aberto não podem ser arquivados.'
        }
        confirmLabel={data.archived ? 'Desarquivar' : 'Arquivar'}
        busy={archiveCard.isPending}
        onConfirm={handleArchive}
        onCancel={() => {
          setArchiveConfirm(false)
          if (!archiveCard.isPending) archiveCard.reset()
        }}
      />
    </>
  )
}
