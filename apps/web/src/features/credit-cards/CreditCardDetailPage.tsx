import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronDown,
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
import { EmptyState, ErrorState, LoadingCards, errorMessage, writeFailure } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { formatDate, formatMonth } from '../../lib/format'
import CardUtilization from './CardUtilization'
import { CardPageLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import CreditPurchaseForm from './CreditPurchaseForm'
import InvoiceStrip from './InvoiceStrip'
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
  type PurchaseRequest,
} from './types'
import './credit-cards.css'
import './card-pages.css'

/** The "Faturas" heading, with room at its end for the way to an overdue month. */
function invoicesHeading(action?: React.ReactNode) {
  return (
    <div className="cc-months-head">
      <h2 id="cc-invoices-heading" className="cc-section-title">
        Faturas
      </h2>
      {action}
    </div>
  )
}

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
  const updateCard = useUpdateCreditCard()
  const createPurchase = useCreatePurchase(cardId)
  const updatePurchase = useUpdatePurchase(cardId)
  const archival = useRecordConfirmation({
    mutation: useArchiveCreditCard(),
    idOf: (target: { id: number; name: string; archive: boolean }) => target.id,
    variablesOf: (target: { id: number; name: string; archive: boolean }) => ({
      id: target.id,
      archive: target.archive,
    }),
  })
  const deletion = useRecordConfirmation({
    mutation: useDeleteCreditCard(),
    idOf: (target: { id: number; name: string }) => target.id,
    variablesOf: (target: { id: number; name: string }) => target.id,
  })
  const cancellation = useRecordConfirmation({
    mutation: useCancelPurchase(cardId),
    idOf: (purchase: CardPurchase) => purchase.id,
    variablesOf: (purchase: CardPurchase) => purchase.id,
  })
  const cancelling = cancellation.record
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

  function handleDelete() {
    // On refusal (e.g. the card is in use) the dialog stays open and shows the
    // server's reason; only a successful delete leaves this page.
    deletion.send(() =>
      navigate('/credit-cards', { replace: true, state: { focusAfterDelete: true } }),
    )
  }

  const invoiceList = invoices.data ?? []
  const purchaseData = purchases.data
  const brandLabel = CARD_BRAND_LABELS[data.brand]
  const digits = data.lastFourDigits ? `•••• ${data.lastFourDigits}` : ''
  const identity = [data.issuer?.trim(), brandLabel, digits].filter(Boolean).join(' ')

  const purchaseRefusals = placeRefusals(
    cancellation.lateRefusals,
    purchases.isSuccess ? purchases.data.content.map((purchase) => purchase.id) : [],
  )
  const purchaseRefusalNote = ({ id, record, error }: Refusal<CardPurchase>) => (
    <div key={id} role="alert" className="field-error">
      {writeFailure(`Não foi possível cancelar “${record.description}”`, `“${record.description}”`, error)}
    </div>
  )

  return (
    <>
      <header className="cc-head">
        <Link to="/credit-cards" className="cc-back-link">
          <ArrowLeft size={16} aria-hidden="true" />
          Cartões
        </Link>
        <div className="cc-head-card">
          <h1 className="page-title">{data.name}</h1>
          <p className="cc-head-identity">
            <span>{identity}</span>
            <span>
              Fecha dia {data.closingDay}, vence dia {data.dueDay}
            </span>
          </p>
        </div>
        <CardUtilization limit={data.limit} currency={data.currency} />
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
                onSelect: () => {
                  // Nothing of an attempt that is over; one still out keeps showing.
                  if (!updateCard.isPending) updateCard.reset()
                  setEditOpen(true)
                },
              },
              {
                label: data.archived ? 'Desarquivar' : 'Arquivar',
                icon: data.archived ? (
                  <ArchiveRestore size={16} aria-hidden="true" />
                ) : (
                  <Archive size={16} aria-hidden="true" />
                ),
                onSelect: () =>
                  archival.open({ id: cardId, name: data.name, archive: !data.archived }),
              },
              {
                label: 'Excluir cartão',
                icon: <Trash2 size={16} aria-hidden="true" />,
                danger: true,
                divided: true,
                onSelect: () => deletion.open({ id: cardId, name: data.name }),
              },
            ]}
          />
        </div>
      </header>

      {deletion.lateRefusals.map(({ id, record, error }) => (
        <div key={id} role="alert" className="field-error">
          {writeFailure(`Não foi possível excluir o cartão “${record.name}”`, `“${record.name}”`, error)}
        </div>
      ))}
      {archival.lateRefusals.map(({ id, record, error }) => (
        <div key={id} role="alert" className="field-error">
          {writeFailure(
            `Não foi possível ${record.archive ? 'arquivar' : 'desarquivar'} o cartão “${record.name}”`,
            `“${record.name}”`,
            error,
          )}
        </div>
      ))}

      {data.archived && (
        <p className="cc-archived-note" role="status">
          <span className="badge badge-neutral">Encerrado</span>
          Este cartão está arquivado: o histórico permanece, mas ele não aceita novas compras.
        </p>
      )}

      <section className="cc-section cc-page-section" aria-labelledby="cc-invoices-heading">
        {invoices.isSuccess && invoiceList.length > 0 ? (
          <InvoiceStrip
            key={cardId}
            cardId={cardId}
            invoices={invoiceList}
            nextDueId={data.nextDueInvoice?.id}
            overdueSlot={invoicesHeading}
          />
        ) : (
          <>
            {invoicesHeading()}
            {invoices.isPending ? (
              <LoadingCards variant="table" count={2} />
            ) : invoices.isError ? (
              <ErrorState error={invoices.error} onRetry={() => invoices.refetch()} />
            ) : (
              <EmptyState
                title="Nenhuma fatura ainda"
                description="A primeira compra cria a fatura do ciclo correspondente."
              />
            )}
          </>
        )}
      </section>

      <section className="cc-section cc-page-section cc-purchases" aria-labelledby="cc-purchases-heading">
        <div className="cc-purchases-head">
          <h2
            id="cc-purchases-heading"
            ref={purchasesHeadingRef}
            tabIndex={-1}
            className="cc-section-title"
          >
            Compras
          </h2>
          <p className="cc-cycle-note">
            Compras feitas hoje entram na fatura de {formatMonth(data.currentCycle.referenceMonth)}{' '}
            (fecha em {formatDate(data.currentCycle.closingDate)}, vence em{' '}
            {formatDate(data.currentCycle.dueDate)}).
          </p>
        </div>
        {purchaseRefusals.unlisted.map(purchaseRefusalNote)}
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
                        {purchaseRefusals.of(purchase.id).map(purchaseRefusalNote)}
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
                              onClick={() => cancellation.open(purchase)}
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
          cancellation.error != null
            ? errorMessage(cancellation.error)
            : `Cancelar "${cancelling?.description}"? As parcelas deixam de contar nas faturas e o limite é liberado. O registro permanece no histórico.`
        }
        confirmLabel="Cancelar compra"
        danger
        busy={cancellation.sending}
        blocked={cancellation.blocked}
        onConfirm={() => cancellation.send(requestFocus)}
        onCancel={cancellation.close}
      />

      <ConfirmDialog
        open={deletion.record !== null}
        title="Excluir cartão"
        message={
          deletion.error != null
            ? errorMessage(deletion.error)
            : `Excluir o cartão "${data.name}"? A exclusão é definitiva. Cartões com compras ou faturas não podem ser excluídos; arquive-os para manter o histórico.`
        }
        confirmLabel="Excluir"
        danger
        busy={deletion.sending}
        blocked={deletion.blocked}
        onConfirm={handleDelete}
        onCancel={deletion.close}
      />

      <ConfirmDialog
        open={archival.record !== null}
        title={data.archived ? 'Desarquivar cartão' : 'Arquivar cartão'}
        message={
          archival.error != null
            ? errorMessage(archival.error)
            : data.archived
              ? 'O cartão voltará a aceitar novas compras.'
              : 'O cartão deixa de aceitar novas compras; faturas e histórico permanecem. Cartões com saldo em aberto não podem ser arquivados.'
        }
        confirmLabel={data.archived ? 'Desarquivar' : 'Arquivar'}
        busy={archival.sending}
        blocked={archival.blocked}
        onConfirm={() => archival.send()}
        onCancel={archival.close}
      />
    </>
  )
}
