import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, MoreHorizontal, Plus, TrendingDown, TrendingUp } from 'lucide-react'
import ActionMenu from '../../../components/ActionMenu'
import ConfirmDialog from '../../../components/ConfirmDialog'
import Dialog from '../../../components/Dialog'
import FormActions from '../../../components/FormActions'
import FormField from '../../../components/FormField'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../../components/states'
import useFocusAfterDelete from '../../../components/useFocusAfterDelete'
import useRecordConfirmation, { placeRefusals, type Refusal } from '../../../components/useRecordConfirmation'
import { formatDate } from '../../../lib/format'
import { todayIso } from '../../../lib/month'
import { currencyFractionDigits, formatMoney, isBlankAmount, moneyInputText, readMoneyInput, type CurrencyCode } from '../../../lib/money'
import { useCreatePriceSnapshot, useDeletePriceSnapshot, usePriceHistory,
  usePriceHistoryChart, usePriceHistorySummary, useUpdatePriceSnapshot } from '../api'
import { useOfflineOutbox } from '../../../offline/outbox/useOutbox'
import { localId, projectList } from '../../../offline/outbox/projection'
import type { OutboxEntry, ResourceMapping } from '../../../offline/outbox/types'
import type { ParentRef } from '../../../offline/outbox/useOutbox'
import { useOptionalVault } from '../../../offline/VaultProvider'
import { mappedServerId } from '../offlineDetail'
import type { PriceSnapshot, PurchaseOption, PurchaseOptionKind } from '../types'
import { createRequestId } from './requestId'
import '../wishlist.css'
import './priceHistory.css'

const PriceHistoryChart = lazy(() => import('./PriceHistoryChart'))

/** Rows shown before "Ver todas": enough to read the trend without a long list. */
const COLLAPSED_ROWS = 5

/**
 * Client identities for parents that may not exist on the server yet.
 *
 * `itemClientResourceId` is set when the item itself was created offline;
 * `optionClientResourceIds` maps the negative ids the queue gives locally
 * created options back to the identity the server will resolve them by.
 */
export interface OfflineParents {
  itemClientResourceId?: string
  optionClientResourceIds?: Record<number, string>
}

interface Props {
  itemId: number
  options: PurchaseOption[]
  offline?: OfflineParents
  /** The item's currency: every amount in the history is shown in it. */
  currency: CurrencyCode
  /** Told while the observation dialog is open, so the page keeps it mounted. */
  onFormOpenChange?: (open: boolean) => void
}

/**
 * A chosen option as the list offers it now: itself, the server row it became
 * once the queue was sent, or none when it is gone.
 */
function offeredOption(
  chosen: string,
  options: PurchaseOption[],
  mappings: readonly ResourceMapping[],
): string {
  const offers = (id: number | null) => options.some((option) => option.id === id)
  if (!chosen) return ''
  if (offers(Number(chosen))) return chosen
  const sent = mappedServerId(mappings, Number(chosen), 'PURCHASE_OPTION')
  return offers(sent) ? String(sent) : ''
}

/**
 * A saved observation as its queued edit left it. The next save replaces that
 * edit in the queue, so the form starts from it, not from the saved row. A
 * queued payload is the whole record: what it does not carry was cleared.
 */
function withQueuedEdit(
  row: PriceSnapshot,
  entries: readonly OutboxEntry[],
  mappings: readonly ResourceMapping[],
): PriceSnapshot {
  const edits = entries.filter((entry) => entry.operation === 'UPDATE')
  const [projected] = projectList([row], edits, 'PRICE_SNAPSHOT', (saved, entry) => {
    const payload = entry.payload as Partial<PriceSnapshot> & { purchaseOption?: ParentRef }
    const link = payload.purchaseOption
    let purchaseOptionId = link?.serverId ?? null
    if (link?.clientResourceId !== undefined) {
      const sent = mappings.find(
        (mapping) =>
          mapping.resourceType === 'PURCHASE_OPTION' &&
          mapping.clientResourceId === link.clientResourceId,
      )
      purchaseOptionId = sent?.serverId ?? localId(link.clientResourceId)
    }
    return {
      ...saved!,
      purchaseOptionId,
      merchant: payload.merchant ?? saved!.merchant,
      paymentKind: payload.paymentKind ?? saved!.paymentKind,
      basePrice: payload.basePrice ?? saved!.basePrice,
      shipping: payload.shipping ?? 0,
      fees: payload.fees ?? 0,
      installmentCount: payload.installmentCount ?? null,
      installmentAmount: payload.installmentAmount ?? null,
      observedOn: payload.observedOn ?? saved!.observedOn,
      offerUrl: payload.offerUrl ?? null,
      notes: payload.notes ?? null,
    }
  }, mappings)
  return projected.item
}

export default function PriceHistorySection({ itemId, options, offline, currency, onFormOpenChange }: Props) {
  const [page, setPage] = useState(0)
  const [merchant, setMerchant] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [optionFilter, setOptionFilter] = useState('')
  const [paymentKind, setPaymentKind] = useState('')
  const [sort, setSort] = useState<'NEWEST' | 'OLDEST' | 'LOWEST' | 'HIGHEST'>('NEWEST')
  const [showAll, setShowAll] = useState(false)
  const deferredMerchant = useDeferredValue(merchant)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<PriceSnapshot | null>(null)
  const vault = useOptionalVault()
  const mappings = vault?.mappings ?? []
  // The select, the rows and the chart all follow this one.
  const activeOption = offeredOption(optionFilter, options, mappings)
  const dialogOpen = formOpen || editing !== null
  useEffect(() => {
    onFormOpenChange?.(dialogOpen)
    return () => onFormOpenChange?.(false)
  }, [dialogOpen, onFormOpenChange])
  const filters = { merchant: deferredMerchant, from, to, purchaseOptionId: activeOption ? Number(activeOption) : undefined,
    paymentKind: paymentKind ? paymentKind as PurchaseOptionKind : undefined, sort }
  const history = usePriceHistory(itemId, page, filters)
  const summary = usePriceHistorySummary(itemId)
  const chart = usePriceHistoryChart(itemId, filters)
  const removal = useRecordConfirmation({
    mutation: useDeletePriceSnapshot(itemId),
    idOf: (row: PriceSnapshot) => row.id,
    variablesOf: (row: PriceSnapshot) => row,
  })
  const deleting = removal.record
  const { headingRef, requestFocus } = useFocusAfterDelete(deleting !== null || history.isFetching)

  /** A new page or a new filter starts the list collapsed again. */
  function restart(change: () => void) {
    change()
    setPage(0)
    setShowAll(false)
  }

  const rows = history.data?.content ?? []
  const visibleRows = showAll ? rows : rows.slice(0, COLLAPSED_ROWS)
  // A column with nothing in any row is not a column: "Oferta" shows up when some
  // observation has a link.
  const hasOffers = rows.some((row) => row.offerUrl)
  const totalPages = history.data?.totalPages ?? 1
  // A row folded behind "Ver todas" is not on screen either.
  const refusals = placeRefusals(removal.lateRefusals, history.isSuccess ? visibleRows.map((row) => row.id) : [])
  const refusalNote = ({ id, record, error }: Refusal<PriceSnapshot>) => <div key={id} role="alert" className="field-error">
    Não foi possível excluir a observação de “{record.merchant}”: {errorMessage(error)}
  </div>

  return <section id="historico-de-precos" className="wishlist-detail-section price-history" aria-labelledby="price-history-title">
    <div className="wishlist-detail-section-header">
      <div><h2 id="price-history-title" ref={headingRef} tabIndex={-1}>Histórico de preços</h2>
        <p className="price-lede">Observações manuais; opções atuais continuam sendo a fonte da análise.</p></div>
      <button className="btn btn-primary" type="button" onClick={() => setFormOpen(true)}>
        <Plus size={16} aria-hidden="true" /> Registrar preço
      </button>
    </div>

    {summary.isPending ? <LoadingCards count={3} height={90} /> : summary.isError ?
      <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : summary.data &&
      <PriceSummary data={summary.data} currency={currency} />}

    <div className="price-chart-card">
      <h3>Evolução do menor preço observado por dia</h3>
      {chart.isPending ? <LoadingCards count={1} height={220} /> : chart.isError ?
        <ErrorState error={chart.error} onRetry={() => chart.refetch()} /> : chart.data?.points.length ? <>
          <Suspense fallback={<LoadingCards count={1} height={220} />}><PriceHistoryChart data={chart.data} currency={currency} targetPrice={summary.data?.targetPrice ?? null} /></Suspense>
        </> : <p className="panel-empty">Registre preços para visualizar a evolução.</p>}
    </div>

    {refusals.unlisted.map(refusalNote)}

    <div className="price-history-toolbar" lang="pt-BR">
      <label className="form-field price-filter-merchant">Filtrar por loja<input className="input" value={merchant} onChange={(e) => restart(() => setMerchant(e.target.value))} /></label>
      <label className="form-field">De<input className="input" type="date" value={from} onChange={(e) => restart(() => setFrom(e.target.value))} /></label>
      <label className="form-field">Até<input className="input" type="date" value={to} onChange={(e) => restart(() => setTo(e.target.value))} /></label>
      <label className="form-field">Opção<select className="select" value={activeOption} onChange={(e) => restart(() => setOptionFilter(e.target.value))}><option value="">Todas</option>{options.map((option) => <option key={option.id} value={option.id}>{option.merchant}</option>)}</select></label>
      <label className="form-field">Pagamento<select className="select" value={paymentKind} onChange={(e) => restart(() => setPaymentKind(e.target.value))}><option value="">Todos</option><option value="CASH">À vista</option><option value="INSTALLMENT">Parcelado</option></select></label>
      <label className="form-field">Ordenar<select className="select" value={sort} onChange={(e) => restart(() => setSort(e.target.value as typeof sort))}><option value="NEWEST">Mais recentes</option><option value="OLDEST">Mais antigos</option><option value="LOWEST">Menor preço</option><option value="HIGHEST">Maior preço</option></select></label>
    </div>
    {history.isPending ? <LoadingCards count={2} height={90} /> : history.isError ?
      <ErrorState error={history.error} onRetry={() => history.refetch()} /> : !rows.length ?
      <EmptyState title="Nenhum preço observado" description="Registre manualmente um preço ou capture os valores de uma opção atual." /> : <>
      {/* The CSS turns the table parts into blocks and grids below the wide column, so the
          table roles are spelled out to keep them in the accessibility tree; the header row is
          only clipped there, never display:none. Two lines per row there: the store and the
          total, then the date, the payment, the offer and the one actions menu. */}
      <div className="price-table-wrap"><table className="price-table" role="table"><thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Data</th><th scope="col" role="columnheader">Loja</th><th scope="col" role="columnheader">Pagamento</th><th scope="col" role="columnheader">Total</th>
        {hasOffers && <th scope="col" role="columnheader">Oferta</th>}<th scope="col" role="columnheader" className="price-th-actions">Ações</th>
      </tr></thead><tbody role="rowgroup">{visibleRows.map((row) => <tr key={row.id} role="row">
        <td role="cell" className="price-col-date">{formatDate(row.observedOn)}</td>
        <td role="cell" className="price-col-merchant"><span className="price-merchant-name">{row.merchant}</span>{!row.linkedOptionAvailable && row.seriesKey.startsWith('OPTION:') && <small>Opção removida</small>}{row.notes && <small className="price-notes" title={row.notes}>{row.notes}</small>}{refusals.of(row.id).map(refusalNote)}</td>
        <td role="cell" className="price-col-payment">{row.paymentKind === 'CASH' ? 'À vista' : `${row.installmentCount}× ${formatMoney(row.installmentAmount, currency)}`}</td>
        <td role="cell" className="price-col-total">{formatMoney(row.nominalCost, currency)}</td>
        {hasOffers && <td role="cell" className="price-col-offer">{row.offerUrl ? <a href={row.offerUrl} target="_blank" rel="noopener noreferrer" aria-label={`Abrir oferta de ${row.merchant}`}>Ver oferta <ExternalLink size={13} aria-hidden="true" /></a> : '—'}</td>}
        <td role="cell" className="price-col-actions"><ActionMenu label={`Ações da observação de ${row.merchant}`}
          trigger={<button type="button" className="btn btn-ghost btn-icon row-menu-button" aria-label={`Ações da observação de ${row.merchant}`}>
            <MoreHorizontal size={18} aria-hidden="true" />
          </button>}
          items={[
            { label: 'Editar', accessibleName: `Editar observação de ${row.merchant}`, onSelect: () => setEditing(withQueuedEdit(row, vault?.entries ?? [], mappings)) },
            { label: 'Excluir', accessibleName: `Excluir observação de ${row.merchant}`, danger: true, onSelect: () => removal.open(row) },
          ]} /></td>
      </tr>)}</tbody></table></div>
      {rows.length > COLLAPSED_ROWS && <button type="button" className="btn btn-ghost price-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
        {showAll ? 'Mostrar menos' : `Ver todas (${rows.length})`}</button>}
      {totalPages > 1 && <nav className="price-pagination" aria-label="Paginação do histórico"><button className="btn btn-secondary" disabled={page === 0} onClick={() => { setPage(page - 1); setShowAll(false) }}>Anterior</button>
        <span>Página {page + 1} de {totalPages}</span><button className="btn btn-secondary" disabled={page + 1 >= totalPages} onClick={() => { setPage(page + 1); setShowAll(false) }}>Próxima</button></nav>}
    </>}

    <SnapshotDialog key={`${editing?.id ?? 'new'}-${formOpen}`} itemId={itemId} options={options} offline={offline} currency={currency} open={formOpen || editing !== null} initial={editing} onClose={() => { setFormOpen(false); setEditing(null) }} />
    <ConfirmDialog open={deleting !== null} title="Excluir observação" message={removal.error != null ? errorMessage(removal.error) : `Excluir a observação de ${deleting?.merchant ?? ''} em ${deleting ? formatDate(deleting.observedOn) : ''}? A opção atual não será alterada.`}
      confirmLabel="Excluir observação" danger busy={removal.sending} blocked={removal.blocked} onCancel={removal.close} onConfirm={() => removal.send(requestFocus)} />
  </section>
}

export function PriceSummary({ data, currency }: { data: import('../types').PriceHistorySummary; currency: CurrencyCode }) {
  const change = data.percentageChange
  return <><div className="price-kpis">
    <div className="card"><span>Último preço observado</span><strong>{data.latestObservedBestCost === null ? '—' : formatMoney(data.latestObservedBestCost, currency)}</strong></div>
    <div className="card"><span>Menor preço registrado</span><strong>{data.historicalMinimum === null ? '—' : formatMoney(data.historicalMinimum, currency)}</strong></div>
    <div className="card"><span>Média histórica</span><strong>{data.historicalAverage === null ? '—' : formatMoney(data.historicalAverage, currency)}</strong></div>
    <div className="card"><span>Observações</span><strong>{data.observationCount}</strong></div>
  </div>{change !== null && <p className="price-trend">{change < 0 ? <TrendingDown aria-hidden="true" /> : <TrendingUp aria-hidden="true" />}
    {change < 0 ? 'Preço diminuiu' : change > 0 ? 'Preço aumentou' : 'Preço sem alteração'} {Math.abs(change).toLocaleString('pt-BR')}% em relação à observação comparável anterior.</p>}
    {data.targetReached !== null && <p className={`price-target ${data.targetReached ? 'reached' : ''}`}>{data.targetReached ? 'Preço alvo atingido' : `Preço alvo ainda não atingido${data.distanceToTarget !== null ? ` · faltam ${formatMoney(data.distanceToTarget, currency)}` : ''}`}{data.latestObservedBestCost === null ? ' · com base na melhor opção atual' : ''}</p>}</>
}

/** One message per field of the dialog; absent means the field is fine. */
type SnapshotErrors = Partial<Record<'merchant' | 'basePrice' | 'shipping' | 'fees' | 'count' | 'amount' | 'observedOn' | 'offerUrl', string>>

/** The fields in the order the dialog shows them: the first wrong one takes the focus. */
const SNAPSHOT_FIELD_ORDER = ['merchant', 'basePrice', 'shipping', 'fees', 'count', 'amount', 'observedOn', 'offerUrl'] as const

/**
 * An amount typed the way a Brazilian types it ("15,50", "1.234,56"), read by the same
 * rule as every other money field. Blank is fine unless it is required.
 */
function amountError(raw: string, currency: CurrencyCode, required: boolean, missing: string): string | undefined {
  if (isBlankAmount(raw)) return required ? missing : undefined
  const reading = readMoneyInput(raw, currency)
  if (reading.error !== undefined) return reading.error
  if (required ? reading.value <= 0 : reading.value < 0) return required ? missing : 'O valor não pode ser negativo.'
  return undefined
}

/** The amount in a field already checked by `amountError`; blank reads as null. */
function amountValue(raw: string, currency: CurrencyCode): number | null {
  return readMoneyInput(raw, currency).value ?? null
}

function isWebLink(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

/** A stored zero is shown as an empty field, so every amount shows the same "0,00" placeholder. */
function blankZero(value: number | null | undefined, currency: CurrencyCode): string {
  return value ? moneyInputText(value, currency) : ''
}

export function SnapshotDialog({ itemId, options, offline, currency, open, initial, onClose }: { itemId: number; options: PurchaseOption[]; offline?: OfflineParents; currency: CurrencyCode; open: boolean; initial: PriceSnapshot | null; onClose: () => void }) {
  const outbox = useOfflineOutbox()
  const requestId = useRef<string | null>(null)
  const linked = initial?.purchaseOptionId ?? null
  const [optionId, setOptionId] = useState<string>(linked?.toString() ?? '')
  const create = useCreatePriceSnapshot(itemId, {
    itemClientResourceId: offline?.itemClientResourceId,
    optionClientResourceId: optionId
      ? offline?.optionClientResourceIds?.[Number(optionId)]
      : undefined,
  })
  const update = useUpdatePriceSnapshot(itemId)
  const mappings = useOptionalVault()?.mappings ?? []
  const selected = options.find((o) => o.id === Number(optionId))
  // A chosen option the list does not offer is still what will be saved (sent
  // and not read yet, say), so it stays on screen, under the name it had.
  const offered = offeredOption(optionId, options, mappings)
  const unlisted = offered ? '' : optionId
  const [chosenName, setChosenName] = useState(selected?.merchant)
  const [merchant, setMerchant] = useState(initial?.merchant ?? selected?.merchant ?? '')
  const [kind, setKind] = useState<PurchaseOptionKind>(initial?.paymentKind ?? selected?.kind ?? 'CASH')
  // Amounts are text, in the way they are typed: "1234,50", decimal comma.
  const [basePrice, setBasePrice] = useState(moneyInputText(initial?.basePrice ?? selected?.basePrice, currency))
  const [shipping, setShipping] = useState(blankZero(initial?.shipping ?? selected?.shipping, currency))
  const [fees, setFees] = useState(blankZero(initial?.fees ?? selected?.fees, currency))
  const [count, setCount] = useState(String(initial?.installmentCount ?? selected?.installmentCount ?? ''))
  const [amount, setAmount] = useState(moneyInputText(initial?.installmentAmount ?? selected?.installmentAmount, currency))
  const [observedOn, setObservedOn] = useState(() => initial?.observedOn ?? todayIso())
  const [offerUrl, setOfferUrl] = useState(initial?.offerUrl ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [updateOption, setUpdateOption] = useState(false)
  const [errors, setErrors] = useState<SnapshotErrors>({})
  const fields = useRef<Partial<Record<(typeof SNAPSHOT_FIELD_ORDER)[number], HTMLInputElement | null>>>({})
  const busy = create.isPending || update.isPending
  // Yen has no decimals, so its keypad has no decimal separator.
  const moneyInputMode = currencyFractionDigits(currency) === 0 ? 'numeric' : 'decimal'
  // One placeholder for every amount, in the currency's own digits.
  const moneyPlaceholder = currencyFractionDigits(currency) === 0 ? '0' : '0,00'

  /** Typing in a field withdraws that field's message; the others stay until submit. */
  function clearError(field: keyof SnapshotErrors) {
    setErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }
  function bind(field: (typeof SNAPSHOT_FIELD_ORDER)[number]) {
    return (element: HTMLInputElement | null) => { fields.current[field] = element }
  }

  function choose(value: string) { setOptionId(value); setErrors({}); const option = options.find((o) => o.id === Number(value)); if (option) { setChosenName(option.merchant); setMerchant(option.merchant); setKind(option.kind); setBasePrice(moneyInputText(option.basePrice, currency)); setShipping(blankZero(option.shipping, currency)); setFees(blankZero(option.fees, currency)); setCount(String(option.installmentCount ?? '')); setAmount(moneyInputText(option.installmentAmount, currency)) } }

  function submit(event: FormEvent) {
    event.preventDefault()
    const found: SnapshotErrors = {}
    if (!merchant.trim()) found.merchant = 'Informe a loja.'
    found.basePrice = amountError(basePrice, currency, true, 'Informe o preço.')
    found.shipping = amountError(shipping, currency, false, '')
    found.fees = amountError(fees, currency, false, '')
    if (kind === 'INSTALLMENT') {
      const parts = Number(count)
      if (!count || !Number.isInteger(parts) || parts < 1 || parts > 120) found.count = 'Informe de 1 a 120 parcelas.'
      found.amount = amountError(amount, currency, true, 'Informe o valor da parcela.')
    }
    if (!observedOn) found.observedOn = 'Informe a data.'
    if (offerUrl.trim() && !isWebLink(offerUrl.trim())) found.offerUrl = 'Informe o link completo, começando com https://.'
    for (const key of Object.keys(found) as Array<keyof SnapshotErrors>) if (!found[key]) delete found[key]
    const first = SNAPSHOT_FIELD_ORDER.find((field) => found[field])
    if (first) {
      setErrors(found)
      // The message sits under the field, so focus and message are in the same place.
      const element = fields.current[first]
      element?.focus({ preventScroll: true })
      // Not every environment lays out (jsdom does not): bring it into view when it can.
      element?.scrollIntoView?.({ block: 'center' })
      return
    }
    setErrors({})
    // A queued option is passed on under its local id: the hook decides, so the link is never dropped unsaid.
    const common = { purchaseOptionId: optionId ? Number(optionId) : null, merchant: merchant.trim(), paymentKind: kind, basePrice: amountValue(basePrice, currency) ?? 0, shipping: amountValue(shipping, currency) ?? 0, fees: amountValue(fees, currency) ?? 0, installmentCount: kind === 'INSTALLMENT' ? Number(count) : null, installmentAmount: kind === 'INSTALLMENT' ? amountValue(amount, currency) : null, observedOn, offerUrl: offerUrl.trim() || null, notes: notes || null }
    if (initial) update.mutate({ id: initial.id, request: common, version: initial.version }, { onSuccess: onClose })
    else { requestId.current ??= createRequestId(); create.mutate({ ...common, clientRequestId: requestId.current, updateLinkedOption: updateOption }, { onSuccess: onClose }) }
  }

  const serverError = create.isError || update.isError ? errorMessage(create.error ?? update.error) : null
  // lang="pt-BR": what we can control for the date field. A native date input paints
  // dd/mm/aaaa or mm/dd/aaaa from the browser's own UI locale, which no attribute
  // overrides; the value sent is always the ISO yyyy-MM-dd.
  return <Dialog open={open} title={initial ? 'Editar observação' : 'Registrar preço'} onClose={onClose} wide><form lang="pt-BR" className="price-dialog-form wishlist-form" noValidate onSubmit={submit}>
    <FormField label="Associar a uma opção atual"><select className="select" value={offered || unlisted} onChange={(e) => choose(e.target.value)}><option value="">Sem associação</option>{options.map((o) => <option key={o.id} value={o.id}>{o.merchant} · {formatMoney(o.nominalCost, currency)}</option>)}{unlisted && <option value={unlisted}>{chosenName ?? 'Opção vinculada'} · fora da lista atual</option>}</select></FormField>
    <div className="price-form-grid"><FormField label="Loja" error={errors.merchant}><input ref={bind('merchant')} className="input" required maxLength={150} value={merchant} onChange={(e) => { setMerchant(e.target.value); clearError('merchant') }} /></FormField><FormField label="Pagamento"><select className="select" value={kind} onChange={(e) => setKind(e.target.value as PurchaseOptionKind)}><option value="CASH">À vista</option><option value="INSTALLMENT">Parcelado</option></select></FormField>
      <FormField label="Preço" error={errors.basePrice}><input ref={bind('basePrice')} className="input" required inputMode={moneyInputMode} type="text" autoComplete="off" placeholder={moneyPlaceholder} value={basePrice} onChange={(e) => { setBasePrice(e.target.value); clearError('basePrice') }} /></FormField><FormField label="Frete" error={errors.shipping}><input ref={bind('shipping')} className="input" inputMode={moneyInputMode} type="text" autoComplete="off" placeholder={moneyPlaceholder} value={shipping} onChange={(e) => { setShipping(e.target.value); clearError('shipping') }} /></FormField><FormField label="Taxas" error={errors.fees}><input ref={bind('fees')} className="input" inputMode={moneyInputMode} type="text" autoComplete="off" placeholder={moneyPlaceholder} value={fees} onChange={(e) => { setFees(e.target.value); clearError('fees') }} /></FormField>
      {kind === 'INSTALLMENT' && <><FormField label="Parcelas" error={errors.count}><input ref={bind('count')} className="input" required type="number" min="1" max="120" value={count} onChange={(e) => { setCount(e.target.value); clearError('count') }} /></FormField><FormField label="Valor da parcela" error={errors.amount}><input ref={bind('amount')} className="input" required inputMode={moneyInputMode} type="text" autoComplete="off" placeholder={moneyPlaceholder} value={amount} onChange={(e) => { setAmount(e.target.value); clearError('amount') }} /></FormField></>}<FormField label="Data" error={errors.observedOn}><input ref={bind('observedOn')} className="input" required type="date" value={observedOn} onChange={(e) => { setObservedOn(e.target.value); clearError('observedOn') }} /></FormField></div>
    <FormField label="Link da oferta" error={errors.offerUrl}><input ref={bind('offerUrl')} className="input" type="url" placeholder="https://" value={offerUrl} onChange={(e) => { setOfferUrl(e.target.value); clearError('offerUrl') }} /></FormField><FormField label="Observações"><textarea className="textarea" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></FormField>
    {/* Updating the linked option copies values into a resource whose server
        state nobody can see from here, so it stays online-only. */}
    {!initial && optionId && !outbox.enabled && <label className="price-update-option"><input type="checkbox" checked={updateOption} onChange={(e) => setUpdateOption(e.target.checked)} /> Salvar no histórico e atualizar a opção atual</label>}
    {outbox.enabled && <p className="price-lede">A observação ficará na fila e será enviada ao servidor quando a conexão voltar. A opção atual não será alterada.</p>}
    {/* The actions stay in view while the fields scroll (wishlist.css), so a refusal
        from the server is shown here, beside them. */}
    <div className="wishlist-form-foot">
      {serverError && <p className="form-error" role="alert">{serverError}</p>}
      <FormActions busy={busy} submitLabel={updateOption ? 'Salvar e atualizar opção' : 'Salvar no histórico'} onCancel={onClose} />
    </div>
  </form></Dialog>
}
