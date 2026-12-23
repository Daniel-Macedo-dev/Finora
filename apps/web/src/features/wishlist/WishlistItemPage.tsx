import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  CheckCircle2,
  Plus,
  Pencil,
  ShoppingCart,
  Tag,
  Trash2,
} from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { formatDate } from '../../lib/format'
import { formatMoney, isCurrencyCode } from '../../lib/money'
import { mayBeOnServer, observedBaseCurrency } from '../../offline/outbox/queue'
import WishlistItemForm from './WishlistItemForm'
import PurchaseOptionForm from './PurchaseOptionForm'
import ExecutePurchaseForm from './ExecutePurchaseDialog'
import AnalysisPanel from './AnalysisPanel'
import PriceHistorySection from './price-history/PriceHistorySection'
import LocalPriceHistory from './price-history/LocalPriceHistory'
import CaptureOptionPriceDialog from './price-history/CaptureOptionPriceDialog'
import { useOptionalVault } from '../../offline/VaultProvider'
import {
  isQueued,
  LocalRecordError,
  UNSUPPORTED_OFFLINE_MESSAGE,
} from '../../offline/outbox/useOutbox'
import PendingBadge from '../offline-sync/PendingBadge'
import { localId } from '../../offline/outbox/projection'
import type { OutboxEntry } from '../../offline/outbox/types'
import { useActiveSection } from '../settings/useActiveSection'
import type { Category } from '../shared/types'
import { findBestOption, targetState } from './itemVerdict'
import {
  findLocalItemEntry,
  localItemDetail,
  mappedServerId,
  projectItem,
  projectOptions,
  settingsBaseCurrency,
} from './offlineDetail'
import {
  useAddOption,
  useDeleteOption,
  useDeleteWishlistItem,
  useExecutePurchase,
  usePriceHistorySummary,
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

/** The four anchors of the page, in page order: the jump links and the scroll-spy share them. */
const SECTIONS = [
  { id: 'resumo', label: 'Resumo' },
  { id: 'opcoes-de-compra', label: 'Opções de compra' },
  { id: 'historico-de-precos', label: 'Histórico de preços' },
  { id: 'analise-de-compra', label: 'Análise de compra' },
] as const
const SECTION_IDS = SECTIONS.map((section) => section.id)
const NO_SECTIONS: readonly string[] = []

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
  const queuedEntry = findLocalItemEntry(entries, itemId)

  const [editOpen, setEditOpen] = useState(false)
  const [optionFormOpen, setOptionFormOpen] = useState(false)
  const [priceFormOpen, setPriceFormOpen] = useState(false)
  const formOpen = editOpen || optionFormOpen || priceFormOpen

  /**
   * The queue can be sent while a form is open over a queued item. Swapping the
   * page then would take the typed text with it, so what the form was opened
   * over stays until it closes; saving goes to the server item by then.
   */
  const [held, setHeld] = useState<{ entry: OutboxEntry; entries: OutboxEntry[] } | null>(null)
  if (formOpen && queuedEntry && held?.entry !== queuedEntry) {
    setHeld({ entry: queuedEntry, entries })
  } else if (!formOpen && held) {
    setHeld(null)
  }
  const kept =
    formOpen && !queuedEntry && held && localId(held.entry.clientResourceId) === itemId
      ? held
      : null
  const localEntry = queuedEntry ?? kept?.entry ?? null
  const localEntries = kept?.entries ?? entries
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
  // Same query as the history section: it is the server's word on the best option
  // and on the target, so the first screen can say both without recomputing them.
  const summary = usePriceHistorySummary(itemId, !isLocalItem && Number.isInteger(itemId) && itemId > 0)

  // The sections only exist once the item has loaded. The hook measures when its list
  // changes (and on resize and scroll), so it is given the list only from the moment the
  // sections are on the page: measured while the page is still a loading state, it would
  // find none and stay unmarked until the first scroll.
  const sectionsDrawn = isLocalItem || (item.data !== undefined && syncedId === null)
  const [activeSection, chooseSection] = useActiveSection(sectionsDrawn ? SECTION_IDS : NO_SECTIONS)
  const sectionsNav = useRef<HTMLElement>(null)
  // On a phone the links are one scrolling row: keep the current one in it.
  useEffect(() => {
    const nav = sectionsNav.current
    const link = nav?.querySelector<HTMLElement>('a[aria-current="location"]')
    if (!nav || !link) return
    const start = link.offsetLeft
    const end = start + link.offsetWidth
    if (start < nav.scrollLeft || end > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = Math.max(0, start - (nav.clientWidth - link.offsetWidth) / 2)
    }
  }, [activeSection])

  const updateItem = useUpdateWishlistItem()
  const itemDeletion = useRecordConfirmation({
    mutation: useDeleteWishlistItem(),
    idOf: (target: { id: number; name: string; version?: number }) => target.id,
    variablesOf: (target: { id: number; name: string; version?: number }) => target,
  })
  const addOption = useAddOption(itemId, localEntry?.clientResourceId)
  const updateOption = useUpdateOption(itemId)
  const optionDeletion = useRecordConfirmation({
    mutation: useDeleteOption(itemId),
    idOf: (option: PurchaseOption) => option.id,
    variablesOf: (option: PurchaseOption) => option,
  })
  const deletingOption = optionDeletion.record
  // Cancelling an option that is only queued also removes the new price
  // observations on it, sent ones by a deletion queued behind them: the
  // confirmation says so.
  const cancelled = entries.find(
    (entry) =>
      entry.resourceType === 'PURCHASE_OPTION'
      && entry.operation === 'CREATE'
      && localId(entry.clientResourceId) === deletingOption?.id,
  )
  const pricesGoingToo = cancelled === undefined
    ? []
    : entries.filter(
        (entry) =>
          entry.resourceType === 'PRICE_SNAPSHOT'
          && entry.operation === 'CREATE'
          && entry.dependencies.includes(cancelled.clientResourceId),
      )

  const executePurchase = useExecutePurchase(itemId)

  const [editingOption, setEditingOption] = useState<PurchaseOption | null>(null)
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

  // A local id the queue no longer answers to is an item that is not here: the
  // empty state below says so and leads back to the list, with nothing to retry.
  // With a form open, what was already read stays on screen under it.
  if (
    !isLocalItem &&
    item.isError &&
    !(formOpen && item.data) &&
    !(item.error instanceof LocalRecordError)
  ) {
    return <ErrorState error={item.error} onRetry={() => item.refetch()} />
  }

  // A queued item has no currency of its own yet; the server will give it the
  // base currency, which is what the cached settings say. Once sent under an open
  // form, it has the one its entry was stamped with, wherever the base is now.
  const categories = queryClient.getQueryData<Category[]>(['categories', 'EXPENSE'])
  // A server item is drawn with its queued edit laid over it, named by its state.
  const edited =
    !localEntry && item.data ? projectItem(item.data, entries, categories, vault?.mappings) : null
  const data = localEntry
    ? localItemDetail(
        localEntries,
        localEntry,
        kept?.entry.baseCurrency ?? settingsBaseCurrency(queryClient.getQueryData(['settings'])),
        categories,
      )
    : edited?.item
  const syncState = localEntry ? 'CREATED' : (edited?.pending ?? null)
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
    : projectOptions(data.options, entries, itemId, vault?.mappings)

  const optionRefusals = placeRefusals(
    optionDeletion.lateRefusals,
    optionRows.map((row) => row.item.id),
  )
  const optionRefusalNote = ({ id, record, error }: Refusal<PurchaseOption>) => (
    <div key={id} role="alert" className="field-error">
      Não foi possível excluir a opção de “{record.merchant}”: {errorMessage(error)}
    </div>
  )

  // The option form is told the currency whenever something names it: once the
  // queue is sent, the queued entry it would look it up in is gone. A sent item
  // was given the currency its entry was stamped with. The base is only taken
  // from settings that were read, never from the reais the page draws meanwhile,
  // and the queued item's own stamp then wins over it.
  const chosenCurrency = (localEntry?.payload as { currency?: unknown } | undefined)?.currency
  const readBase = observedBaseCurrency(queryClient.getQueryData(['settings']))
  const optionCurrency = !localEntry
    ? data.currency
    : isCurrencyCode(chosenCurrency)
      ? chosenCurrency
      : (kept?.entry.baseCurrency ??
        (readBase ? (localEntry.baseCurrency ?? readBase) : undefined))

  /** Negative option id → the identity the server will resolve it by. */
  const optionClientResourceIds: Record<number, string> = {}
  for (const entry of localEntries) {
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

  const summaryData = summary.data
  const bestOption = isLocalItem ? null : findBestOption(data.options, summaryData)
  const target = isLocalItem ? null : targetState(summaryData, data.currency)

  return (
    <div className="wishlist-item-page">
      <Link to="/wishlist" className="btn btn-ghost wishlist-back">
        <ArrowLeft size={16} aria-hidden="true" />
        Lista de desejos
      </Link>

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
            {/* Quiet on purpose: the confirmation dialog carries the solid red. */}
            <button
              type="button"
              className="btn btn-ghost wishlist-delete"
              onClick={() =>
                itemDeletion.open({ id: itemId, name: data.name, version: data.version })
              }
            >
              <Trash2 size={15} aria-hidden="true" />
              Excluir
            </button>
          </>
        }
      />

      {/* A refusal that arrives after the confirmation was closed. */}
      {itemDeletion.lateRefusals.map(({ id, record, error }) => (
        <div key={id} role="alert" className="field-error">
          Não foi possível excluir “{record.name}”: {errorMessage(error)}
        </div>
      ))}

      {(bestOption || target) && (
        <div className="wishlist-verdict">
          {/* Two sentences on two lines: the target sentence names its own figure
              (the last observed price), so it never reads as describing the best
              option's cost. */}
          {bestOption && (
            <p className="wishlist-verdict-best">
              Melhor opção: <strong>{bestOption.merchant}</strong>,{' '}
              <Money value={bestOption.nominalCost} currency={data.currency} />.
            </p>
          )}
          {target && (
            <p
              className={`wishlist-verdict-target${target.reached ? ' wishlist-verdict-reached' : ''}`}
            >
              {target.reached && <CheckCircle2 size={15} aria-hidden="true" />}
              {target.text}
            </p>
          )}
        </div>
      )}

      <nav ref={sectionsNav} className="wishlist-sections" aria-label="Seções do item">
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            aria-current={activeSection === section.id ? 'location' : undefined}
            onClick={() => chooseSection(section.id)}
          >
            {section.label}
          </a>
        ))}
      </nav>

      <div className="wishlist-detail-layout">
        {/* The item's facts: first in the source so a phone reads them first,
            moved to a rail beside the sections on a wide screen. */}
        <section id="resumo" className="wishlist-detail-facts" aria-labelledby="item-summary-title">
          <h2 id="item-summary-title" className="wishlist-detail-facts-title">
            Resumo
          </h2>
          <dl>
            {syncState && (
              <div>
                <dt>Sincronização</dt>
                <dd>
                  <PendingBadge state={syncState} />
                </dd>
              </div>
            )}
            <div>
              <dt>Status</dt>
              <dd>{STATUS_LABELS[data.status]}</dd>
            </div>
            <div>
              <dt>Prioridade</dt>
              <dd>{PRIORITY_LABELS[data.priority]}</dd>
            </div>
            {data.category?.name && (
              <div>
                <dt>Categoria</dt>
                <dd>{data.category.name}</dd>
              </div>
            )}
            {data.referencePrice !== null && (
              <div>
                <dt>Preço de referência</dt>
                <dd>
                  <Money value={data.referencePrice} currency={data.currency} />
                </dd>
              </div>
            )}
            {data.targetPrice !== null && (
              <div>
                <dt>Preço alvo</dt>
                <dd>
                  <Money value={data.targetPrice} currency={data.currency} />
                </dd>
              </div>
            )}
            {data.desiredDate && (
              <div>
                <dt>Data desejada</dt>
                <dd>{formatDate(data.desiredDate)}</dd>
              </div>
            )}
          </dl>
        </section>

        <div className="wishlist-detail-main">
          <section
            id="opcoes-de-compra"
            className="wishlist-detail-section"
            aria-label="Opções de compra"
          >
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

            {optionRefusals.unlisted.map(optionRefusalNote)}

            {optionRows.length === 0 ? (
              <EmptyState
                title="Nenhuma opção de compra cadastrada"
                description="Cadastre as ofertas que você encontrou (à vista e parcelado) para o Finora comparar custos, valor presente e impacto no seu caixa."
              />
            ) : (
              <ul className="option-list">
                {optionRows.map(({ item: option, pending }) => (
                  <li key={option.id} className="option-row">
                    <div className="option-info">
                      <span className="option-merchant">
                        {option.merchant}
                        {!pending && bestOption?.id === option.id && (
                          <>
                            {' '}
                            <span className="badge badge-positive option-best">
                              <CheckCircle2 size={13} aria-hidden="true" />
                              Melhor opção
                            </span>
                          </>
                        )}
                        {pending && (
                          <>
                            {' '}
                            <PendingBadge state={pending} />
                          </>
                        )}
                      </span>
                      <span className="option-terms">
                        {option.kind === 'CASH'
                          ? `À vista · ${formatMoney(option.basePrice, data.currency)}`
                          : `${option.installmentCount}× de ${formatMoney(option.installmentAmount, data.currency)} · total ${formatMoney(option.basePrice, data.currency)}`}
                        {option.shipping > 0 &&
                          ` · frete ${formatMoney(option.shipping, data.currency)}`}
                        {option.fees > 0 && ` · taxas ${formatMoney(option.fees, data.currency)}`}
                        {option.creditCardName && ` · cartão ${option.creditCardName}`}
                      </span>
                      {option.notes && <span className="option-notes">{option.notes}</span>}
                      {optionRefusals.of(option.id).map(optionRefusalNote)}
                    </div>
                    <div className="option-cost">
                      <span className="option-cost-label">Custo total</span>
                      <Money value={option.nominalCost} currency={data.currency} />
                    </div>
                    <div className="option-actions">
                      <div className="option-actions-main">
                        {/* Capturing copies whatever the option holds right now,
                            which is not what an offline user observed. */}
                        <button
                          type="button"
                          className="btn btn-ghost"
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
                      </div>
                      <div className="option-actions-icons">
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
                          onClick={() => optionDeletion.open(option)}
                          aria-label={`Excluir opção de ${option.merchant}`}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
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
              entries={localEntries}
              itemClientResourceId={localEntry.clientResourceId}
              currency={data.currency}
              onFormOpenChange={setPriceFormOpen}
            />
          ) : (
            <PriceHistorySection
              itemId={itemId}
              options={optionRows.map((row) => row.item)}
              offline={offlineParents}
              currency={data.currency}
              onFormOpenChange={setPriceFormOpen}
            />
          )}

          <section
            id="analise-de-compra"
            className="wishlist-detail-section"
            aria-label="Análise de compra"
          >
            <div className="wishlist-detail-section-header">
              <h2>Análise de compra</h2>
            </div>
            {isLocalItem ? (
              <p className="wishlist-note">
                A análise é calculada pelo servidor e ficará disponível assim que este item for
                sincronizado.
              </p>
            ) : !hasOptions ? (
              <p className="wishlist-note">
                A análise aparece assim que houver pelo menos uma opção de compra cadastrada.
              </p>
            ) : analysis.isPending ? (
              <LoadingCards count={2} height={120} />
            ) : analysis.isError ? (
              <ErrorState error={analysis.error} onRetry={() => analysis.refetch()} />
            ) : (
              <AnalysisPanel analysis={analysis.data} />
            )}
          </section>
        </div>
      </div>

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
          currency={optionCurrency}
          busy={optionBusy}
          submitError={editingOption ? updateOption.error : addOption.error}
          onSubmit={handleOptionSubmit}
          onCancel={() => setOptionFormOpen(false)}
        />
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here.
          The dialog stays open on a refusal and the item stays on screen. */}
      <Dialog open={itemDeletion.record !== null} title="Excluir item" onClose={itemDeletion.close}>
        <p className="wishlist-confirm-text">
          {`Excluir "${data.name}", todas as opções e todas as observações do histórico de preços?`}
        </p>
        {itemDeletion.error != null && (
          <div role="alert" className="field-error wishlist-confirm-error">
            {errorMessage(itemDeletion.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={itemDeletion.close}
            disabled={itemDeletion.sending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              // A deleted item must not be where "back" leads; a delete that is
              // only queued leaves the item, and the history, as they were.
              itemDeletion.send((result) =>
                navigate('/wishlist', { replace: !isQueued(result) }),
              )
            }
            disabled={itemDeletion.sending || itemDeletion.blocked}
          >
            {itemDeletion.sending ? 'Aguarde…' : 'Excluir'}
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

      <Dialog open={deletingOption !== null} title="Excluir opção" onClose={optionDeletion.close}>
        <p className="wishlist-confirm-text">
          {`Excluir a opção de ${deletingOption?.merchant}?`}
          {pricesGoingToo.length > 0
            && (pricesGoingToo.some(mayBeOnServer)
              ? ' As observações de preço novas ligadas a ela também serão removidas, inclusive as já enviadas sem resposta.'
              : ' As observações de preço ligadas a ela que ainda não foram enviadas também serão removidas.')}
        </p>
        {optionDeletion.error != null && (
          <div role="alert" className="field-error wishlist-confirm-error">
            {errorMessage(optionDeletion.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={optionDeletion.close}
            disabled={optionDeletion.sending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => optionDeletion.send()}
            disabled={optionDeletion.sending || optionDeletion.blocked}
          >
            {optionDeletion.sending ? 'Aguarde…' : 'Excluir'}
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
    </div>
  )
}
