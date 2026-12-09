import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Plus, Pencil, ShoppingCart, Tag, Trash2 } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import WishlistItemForm from './WishlistItemForm'
import PurchaseOptionForm from './PurchaseOptionForm'
import ExecutePurchaseForm from './ExecutePurchaseDialog'
import AnalysisPanel from './AnalysisPanel'
import PriceHistorySection from './price-history/PriceHistorySection'
import LocalPriceHistory from './price-history/LocalPriceHistory'
import CaptureOptionPriceDialog from './price-history/CaptureOptionPriceDialog'
import { useOptionalVault } from '../../offline/VaultProvider'
import { UNSUPPORTED_OFFLINE_MESSAGE } from '../../offline/outbox/useOutbox'
import PendingBadge from '../offline-sync/PendingBadge'
import { localId } from '../../offline/outbox/projection'
import {
  findLocalItemEntry,
  localItemDetail,
  mappedServerId,
  projectOptions,
  settingsBaseCurrency,
} from './offlineDetail'
import {
  useAddOption,
  useDeleteOption,
  useDeleteWishlistItem,
  useExecutePurchase,
  usePurchaseAnalysis,
  useUpdateOption,
  useUpdateWishlistItem,
  useWishlistItem,
} from './api'
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type PurchaseOption,
  type PurchaseOptionRequest,
  type WishlistItemRequest,
} from './types'
import './wishlist.css'

export default function WishlistItemPage() {
  const params = useParams<{ id: string }>()
  const navigate = useNavigate()
  const itemId = Number(params.id)

  const vault = useOptionalVault()
  const queryClient = useQueryClient()
  const entries = vault?.entries ?? []
  /**
   * An item created offline has no server id, so the list gives it a negative
   * one. That id has to lead somewhere: this page is where purchase options and
   * price observations are added, and both are supposed to be able to name a
   * parent that only exists in the queue.
   */
  const localEntry = findLocalItemEntry(entries, itemId)
  const isLocalItem = localEntry !== null

  /**
   * Once replay assigns the real id, follow it.
   *
   * Without this, someone who stayed on this page while the queue drained would
   * be left addressing a local id that no longer refers to anything, and the
   * successful synchronization would look like the item had been lost.
   */
  const syncedId = mappedServerId(vault?.mappings ?? [], itemId)
  useEffect(() => {
    if (!isLocalItem && syncedId !== null) {
      navigate(`/wishlist/${syncedId}`, { replace: true })
    }
  }, [isLocalItem, navigate, syncedId])

  const item = useWishlistItem(itemId, !isLocalItem && syncedId === null)
  const hasOptions = (item.data?.options.length ?? 0) > 0
  const analysis = usePurchaseAnalysis(itemId, hasOptions && !isLocalItem)

  const updateItem = useUpdateWishlistItem()
  const deleteItem = useDeleteWishlistItem()
  const addOption = useAddOption(itemId, localEntry?.clientResourceId)
  const updateOption = useUpdateOption(itemId)
  const deleteOption = useDeleteOption(itemId)

  const executePurchase = useExecutePurchase(itemId)

  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [optionFormOpen, setOptionFormOpen] = useState(false)
  const [editingOption, setEditingOption] = useState<PurchaseOption | null>(null)
  const [deletingOption, setDeletingOption] = useState<PurchaseOption | null>(null)
  const [executingOption, setExecutingOption] = useState<PurchaseOption | null>(null)
  const [capturingOption, setCapturingOption] = useState<PurchaseOption | null>(null)

  if (!Number.isInteger(itemId)) {
    return (
      <EmptyState
        title="Item não encontrado"
        action={
          <Link className="btn btn-secondary" to="/wishlist">
            Voltar para a lista
          </Link>
        }
      />
    )
  }

  if (!isLocalItem && (item.isPending || syncedId !== null)) {
    return <LoadingCards count={3} height={120} />
  }

  if (!isLocalItem && item.isError) {
    return <ErrorState error={item.error} onRetry={() => item.refetch()} />
  }

  // A queued item has no currency of its own yet; the server will give it the
  // base currency, which is what the cached settings say.
  const data = localEntry
    ? localItemDetail(
        entries,
        localEntry,
        settingsBaseCurrency(queryClient.getQueryData(['settings'])),
      )
    : item.data
  if (!data) {
    return (
      <EmptyState
        title="Item não encontrado"
        action={
          <Link className="btn btn-secondary" to="/wishlist">
            Voltar para a lista
          </Link>
        }
      />
    )
  }

  // Server-backed rows carry whatever the queue holds for them; a local item's
  // options come straight out of the queue and are all pending by definition.
  const optionRows = localEntry
    ? data.options.map((option) => ({ item: option, pending: 'CREATED' as const }))
    : projectOptions(data.options, entries, itemId)

  /** Negative option id → the identity the server will resolve it by. */
  const optionClientResourceIds: Record<number, string> = {}
  for (const entry of entries) {
    if (entry.resourceType === 'PURCHASE_OPTION' && entry.operation === 'CREATE') {
      optionClientResourceIds[localId(entry.clientResourceId)] = entry.clientResourceId
    }
  }
  const offlineParents = {
    itemClientResourceId: localEntry?.clientResourceId,
    optionClientResourceIds,
  }

  function handleUpdate(request: WishlistItemRequest) {
    updateItem.mutate(
      { id: itemId, request, version: item.data?.version },
      { onSuccess: () => setEditOpen(false) },
    )
  }

  function openDeleteItem() {
    deleteItem.reset()
    setDeleteOpen(true)
  }

  function closeDeleteItem() {
    deleteItem.reset()
    setDeleteOpen(false)
  }

  function openDeleteOption(option: PurchaseOption) {
    deleteOption.reset()
    setDeletingOption(option)
  }

  function closeDeleteOption() {
    deleteOption.reset()
    setDeletingOption(null)
  }

  function handleOptionSubmit(request: PurchaseOptionRequest) {
    const onSuccess = () => {
      setOptionFormOpen(false)
      setEditingOption(null)
    }
    if (editingOption) {
      updateOption.mutate(
        { optionId: editingOption.id, request, version: editingOption.version },
        { onSuccess },
      )
    } else {
      addOption.mutate(request, { onSuccess })
    }
  }

  const optionBusy = addOption.isPending || updateOption.isPending

  return (
    <>
      <div style={{ marginBottom: 'var(--space-3)' }}>
        <Link to="/wishlist" className="btn btn-ghost">
          <ArrowLeft size={16} aria-hidden="true" />
          Lista de desejos
        </Link>
      </div>

      <PageHeader
        title={data.name}
        description={data.notes ?? undefined}
        actions={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                updateItem.reset()
                setEditOpen(true)
              }}
            >
              <Pencil size={15} aria-hidden="true" />
              Editar item
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={openDeleteItem}
            >
              <Trash2 size={15} aria-hidden="true" />
              Excluir
            </button>
          </>
        }
      />

      <div className="wishlist-detail-facts card">
        {isLocalItem && (
          <div>
            <span className="stat-footnote">Sincronização</span>
            <p>
              <PendingBadge state="CREATED" />
            </p>
          </div>
        )}
        <div>
          <span className="stat-footnote">Status</span>
          <p>{STATUS_LABELS[data.status]}</p>
        </div>
        <div>
          <span className="stat-footnote">Prioridade</span>
          <p>{PRIORITY_LABELS[data.priority]}</p>
        </div>
        {data.category && (
          <div>
            <span className="stat-footnote">Categoria</span>
            <p>{data.category.name}</p>
          </div>
        )}
        {data.referencePrice !== null && (
          <div>
            <span className="stat-footnote">Preço de referência</span>
            <p>{formatMoney(data.referencePrice, data.currency)}</p>
          </div>
        )}
        {data.targetPrice !== null && (
          <div>
            <span className="stat-footnote">Preço alvo</span>
            <p>{formatMoney(data.targetPrice, data.currency)}</p>
          </div>
        )}
        {data.desiredDate && (
          <div>
            <span className="stat-footnote">Data desejada</span>
            <p>{formatDate(data.desiredDate)}</p>
          </div>
        )}
      </div>

      <section className="wishlist-detail-section" aria-label="Opções de compra">
        <div className="wishlist-detail-section-header">
          <h2>Opções de compra</h2>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setEditingOption(null)
              addOption.reset()
              updateOption.reset()
              setOptionFormOpen(true)
            }}
          >
            <Plus size={16} aria-hidden="true" />
            Nova opção
          </button>
        </div>

        {optionRows.length === 0 ? (
          <EmptyState
            title="Nenhuma opção de compra cadastrada"
            description="Cadastre as ofertas que você encontrou (à vista e parcelado) para o Finora comparar custos, valor presente e impacto no seu caixa."
          />
        ) : (
          <ul className="option-list">
            {optionRows.map(({ item: option, pending }) => (
              <li key={option.id} className="card option-row">
                <div className="option-info">
                  <span className="option-merchant">
                    {option.merchant}
                    {pending && (
                      <>
                        {' '}
                        <PendingBadge state={pending} />
                      </>
                    )}
                  </span>
                  <span className="stat-footnote">
                    {option.kind === 'CASH'
                      ? `À vista · ${formatMoney(option.basePrice, data.currency)}`
                      : `${option.installmentCount}× de ${formatMoney(option.installmentAmount, data.currency)} · total ${formatMoney(option.basePrice, data.currency)}`}
                    {option.shipping > 0 && ` · frete ${formatMoney(option.shipping, data.currency)}`}
                    {option.fees > 0 && ` · taxas ${formatMoney(option.fees, data.currency)}`}
                    {option.creditCardName && ` · cartão ${option.creditCardName}`}
                  </span>
                  {option.notes && <span className="option-notes">{option.notes}</span>}
                </div>
                <div className="option-cost">
                  <span className="stat-footnote">Custo total</span>
                  <Money value={option.nominalCost} currency={data.currency} />
                </div>
                <div className="option-actions">
                  {/* Capturing copies whatever the option holds right now,
                      which is not what an offline user observed. */}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    data-offline-blocked="true"
                    // An option that only exists in the queue has no server
                    // values to capture, and no id to capture them against.
                    disabled={option.id < 0}
                    title={option.id < 0 ? UNSUPPORTED_OFFLINE_MESSAGE : undefined}
                    onClick={() => setCapturingOption(option)}
                  >
                    <Tag size={15} aria-hidden="true" />
                    Registrar preço atual
                  </button>
                  {/* Executing a purchase creates real financial records across
                      several domains; it stays online-only. */}
                  {data.status !== 'PURCHASED' && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-offline-blocked="true"
                      disabled={option.id < 0 || isLocalItem}
                      title={
                        option.id < 0 || isLocalItem ? UNSUPPORTED_OFFLINE_MESSAGE : undefined
                      }
                      onClick={() => {
                        executePurchase.reset()
                        setExecutingOption(option)
                      }}
                    >
                      <ShoppingCart size={15} aria-hidden="true" />
                      Comprar
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    onClick={() => {
                      setEditingOption(option)
                      addOption.reset()
                      updateOption.reset()
                      setOptionFormOpen(true)
                    }}
                    aria-label={`Editar opção de ${option.merchant}`}
                  >
                    <Pencil size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    onClick={() => openDeleteOption(option)}
                    aria-label={`Excluir opção de ${option.merchant}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {localEntry ? (
        <LocalPriceHistory
          itemId={itemId}
          options={data.options}
          offline={offlineParents}
          entries={entries}
          itemClientResourceId={localEntry.clientResourceId}
          currency={data.currency}
        />
      ) : (
        <PriceHistorySection
          itemId={itemId}
          options={optionRows.map((row) => row.item)}
          offline={offlineParents}
          currency={data.currency}
        />
      )}

      <section className="wishlist-detail-section" aria-label="Análise de compra">
        <div className="wishlist-detail-section-header">
          <h2>Análise de compra</h2>
        </div>
        {isLocalItem ? (
          <p className="panel-empty card" style={{ padding: 'var(--space-4)' }}>
            A análise é calculada pelo servidor e ficará disponível assim que este item for
            sincronizado.
          </p>
        ) : !hasOptions ? (
          <p className="panel-empty card" style={{ padding: 'var(--space-4)' }}>
            A análise aparece assim que houver pelo menos uma opção de compra cadastrada.
          </p>
        ) : analysis.isPending ? (
          <LoadingCards count={2} height={120} />
        ) : analysis.isError ? (
          <ErrorState error={analysis.error} onRetry={() => analysis.refetch()} />
        ) : (
          <div className="card">
            <AnalysisPanel analysis={analysis.data} />
          </div>
        )}
      </section>

      <Dialog open={editOpen} title="Editar item" onClose={() => setEditOpen(false)} wide>
        <WishlistItemForm
          key={data.id}
          initial={data}
          busy={updateItem.isPending}
          submitError={updateItem.error}
          onSubmit={handleUpdate}
          onCancel={() => setEditOpen(false)}
        />
      </Dialog>

      <Dialog
        open={optionFormOpen}
        title={editingOption ? `Editar opção — ${editingOption.merchant}` : 'Nova opção de compra'}
        onClose={() => setOptionFormOpen(false)}
        wide
      >
        <PurchaseOptionForm
          key={editingOption?.id ?? 'new'}
          initial={editingOption ?? undefined}
          busy={optionBusy}
          submitError={editingOption ? updateOption.error : addOption.error}
          onSubmit={handleOptionSubmit}
          onCancel={() => setOptionFormOpen(false)}
        />
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here.
          The dialog stays open on a refusal and the item stays on screen. */}
      <Dialog open={deleteOpen} title="Excluir item" onClose={closeDeleteItem}>
        <p style={{ color: 'var(--ink-secondary)', marginBottom: 'var(--space-4)' }}>
          {`Excluir "${data.name}", todas as opções e todas as observações do histórico de preços?`}
        </p>
        {deleteItem.isError && (
          <div role="alert" className="field-error" style={{ marginBottom: 'var(--space-4)' }}>
            {errorMessage(deleteItem.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDeleteItem}
            disabled={deleteItem.isPending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              deleteItem.mutate(
                { id: itemId, name: data.name, version: data.version },
                { onSuccess: () => navigate('/wishlist') },
              )
            }
            disabled={deleteItem.isPending}
          >
            {deleteItem.isPending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>

      <Dialog
        open={executingOption !== null}
        title={executingOption ? `Comprar — ${executingOption.merchant}` : 'Comprar'}
        onClose={() => setExecutingOption(null)}
        wide
      >
        {executingOption && (
          <ExecutePurchaseForm
            key={executingOption.id}
            option={executingOption}
            currency={data.currency}
            busy={executePurchase.isPending}
            submitError={executePurchase.error}
            onSubmit={(request) =>
              executePurchase.mutate(request, {
                onSuccess: () => setExecutingOption(null),
              })
            }
            onCancel={() => setExecutingOption(null)}
          />
        )}
      </Dialog>

      <Dialog open={deletingOption !== null} title="Excluir opção" onClose={closeDeleteOption}>
        <p style={{ color: 'var(--ink-secondary)', marginBottom: 'var(--space-4)' }}>
          {`Excluir a opção de ${deletingOption?.merchant}?`}
        </p>
        {deleteOption.isError && (
          <div role="alert" className="field-error" style={{ marginBottom: 'var(--space-4)' }}>
            {errorMessage(deleteOption.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDeleteOption}
            disabled={deleteOption.isPending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              deletingOption &&
              deleteOption.mutate(deletingOption, {
                onSuccess: () => setDeletingOption(null),
              })
            }
            disabled={deleteOption.isPending}
          >
            {deleteOption.isPending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>

      <CaptureOptionPriceDialog
        key={capturingOption?.id ?? 'closed'}
        itemId={itemId}
        option={capturingOption}
        currency={data.currency}
        onClose={() => setCapturingOption(null)}
      />
    </>
  )
}
