import { lazy, Suspense, useDeferredValue, useRef, useState } from 'react'
import { ExternalLink, Pencil, Plus, Trash2, TrendingDown, TrendingUp } from 'lucide-react'
import ConfirmDialog from '../../../components/ConfirmDialog'
import Dialog from '../../../components/Dialog'
import FormActions from '../../../components/FormActions'
import { EmptyState, ErrorState, LoadingCards } from '../../../components/states'
import { formatDate } from '../../../lib/format'
import { todayIso } from '../../../lib/month'
import { currencyFractionDigits, formatMoney, type CurrencyCode } from '../../../lib/money'
import { useCreatePriceSnapshot, useDeletePriceSnapshot, usePriceHistory,
  usePriceHistoryChart, usePriceHistorySummary, useUpdatePriceSnapshot } from '../api'
import { useOfflineOutbox } from '../../../offline/outbox/useOutbox'
import type { PriceSnapshot, PurchaseOption, PurchaseOptionKind } from '../types'
import { createRequestId } from './requestId'
import './priceHistory.css'

const PriceHistoryChart = lazy(() => import('./PriceHistoryChart'))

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
}

export default function PriceHistorySection({ itemId, options, offline, currency }: Props) {
  const [page, setPage] = useState(0)
  const [merchant, setMerchant] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [optionFilter, setOptionFilter] = useState('')
  const [paymentKind, setPaymentKind] = useState('')
  const [sort, setSort] = useState<'NEWEST' | 'OLDEST' | 'LOWEST' | 'HIGHEST'>('NEWEST')
  const deferredMerchant = useDeferredValue(merchant)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<PriceSnapshot | null>(null)
  const [deleting, setDeleting] = useState<PriceSnapshot | null>(null)
  const filters = { merchant: deferredMerchant, from, to, purchaseOptionId: optionFilter ? Number(optionFilter) : undefined,
    paymentKind: paymentKind ? paymentKind as PurchaseOptionKind : undefined, sort }
  const history = usePriceHistory(itemId, page, filters)
  const summary = usePriceHistorySummary(itemId)
  const chart = usePriceHistoryChart(itemId, filters)
  const remove = useDeletePriceSnapshot(itemId)

  return <section id="historico-de-precos" className="wishlist-detail-section price-history" aria-labelledby="price-history-title">
    <div className="wishlist-detail-section-header">
      <div><h2 id="price-history-title">Histórico de preços</h2>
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
          <Suspense fallback={<LoadingCards count={1} height={220} />}><PriceHistoryChart data={chart.data} currency={currency} /></Suspense>
        </> : <p className="panel-empty">Registre preços para visualizar a evolução.</p>}
    </div>

    <div className="price-history-toolbar">
      <label className="form-field price-filter-merchant">Filtrar por loja<input className="input" value={merchant} onChange={(e) => { setMerchant(e.target.value); setPage(0) }} /></label>
      <label className="form-field">De<input className="input" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0) }} /></label>
      <label className="form-field">Até<input className="input" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0) }} /></label>
      <label className="form-field">Opção<select className="select" value={optionFilter} onChange={(e) => { setOptionFilter(e.target.value); setPage(0) }}><option value="">Todas</option>{options.map((option) => <option key={option.id} value={option.id}>{option.merchant}</option>)}</select></label>
      <label className="form-field">Pagamento<select className="select" value={paymentKind} onChange={(e) => { setPaymentKind(e.target.value); setPage(0) }}><option value="">Todos</option><option value="CASH">À vista</option><option value="INSTALLMENT">Parcelado</option></select></label>
      <label className="form-field">Ordenar<select className="select" value={sort} onChange={(e) => { setSort(e.target.value as typeof sort); setPage(0) }}><option value="NEWEST">Mais recentes</option><option value="OLDEST">Mais antigos</option><option value="LOWEST">Menor preço</option><option value="HIGHEST">Maior preço</option></select></label>
    </div>
    {history.isPending ? <LoadingCards count={2} height={90} /> : history.isError ?
      <ErrorState error={history.error} onRetry={() => history.refetch()} /> : !history.data?.content.length ?
      <EmptyState title="Nenhum preço observado" description="Registre manualmente um preço ou capture os valores de uma opção atual." /> : <>
      {/* The CSS turns the table parts into blocks and grids below the wide column, so the
          table roles are spelled out to keep them in the accessibility tree; the header row is
          only clipped there, never display:none. */}
      <div className="price-table-wrap"><table className="price-table" role="table"><thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Data</th><th scope="col" role="columnheader">Loja</th><th scope="col" role="columnheader">Pagamento</th><th scope="col" role="columnheader">Total</th><th scope="col" role="columnheader">Oferta</th><th scope="col" role="columnheader">Ações</th>
      </tr></thead><tbody role="rowgroup">{history.data.content.map((row) => <tr key={row.id} role="row">
        <td role="cell" className="price-col-date">{formatDate(row.observedOn)}</td><td role="cell" className="price-col-merchant">{row.merchant}{!row.linkedOptionAvailable && row.seriesKey.startsWith('OPTION:') && <small>Opção removida</small>}{row.notes && <small className="price-notes">{row.notes}</small>}</td>
        <td role="cell" className="price-col-payment">{row.paymentKind === 'CASH' ? 'À vista' : `${row.installmentCount}× ${formatMoney(row.installmentAmount, currency)}`}</td>
        <td role="cell" className="price-col-total">{formatMoney(row.nominalCost, currency)}</td><td role="cell" className="price-col-offer">{row.offerUrl ? <a href={row.offerUrl} target="_blank" rel="noopener noreferrer" aria-label={`Abrir oferta de ${row.merchant}`}>Ver oferta <ExternalLink size={13} aria-hidden="true" /></a> : '—'}</td>
        <td role="cell" className="price-col-actions"><div className="price-row-actions"><button className="btn btn-ghost btn-icon" aria-label={`Editar observação de ${row.merchant}`} onClick={() => setEditing(row)}><Pencil size={15} aria-hidden="true" /></button>
          <button className="btn btn-ghost btn-icon" aria-label={`Excluir observação de ${row.merchant}`} onClick={() => setDeleting(row)}><Trash2 size={15} aria-hidden="true" /></button></div></td>
      </tr>)}</tbody></table></div>
      <nav className="price-pagination" aria-label="Paginação do histórico"><button className="btn btn-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>Página {page + 1} de {history.data.totalPages}</span><button className="btn btn-secondary" disabled={page + 1 >= history.data.totalPages} onClick={() => setPage(page + 1)}>Próxima</button></nav>
    </>}

    <SnapshotDialog key={`${editing?.id ?? 'new'}-${formOpen}`} itemId={itemId} options={options} offline={offline} currency={currency} open={formOpen || editing !== null} initial={editing} onClose={() => { setFormOpen(false); setEditing(null) }} />
    <ConfirmDialog open={deleting !== null} title="Excluir observação" message={`Excluir a observação de ${deleting?.merchant ?? ''} em ${deleting ? formatDate(deleting.observedOn) : ''}? A opção atual não será alterada.`}
      confirmLabel="Excluir observação" danger busy={remove.isPending} onCancel={() => setDeleting(null)} onConfirm={() => deleting && remove.mutate(deleting, { onSuccess: () => setDeleting(null) })} />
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
  const selected = options.find((o) => o.id === Number(optionId))
  const [merchant, setMerchant] = useState(initial?.merchant ?? selected?.merchant ?? '')
  const [kind, setKind] = useState<PurchaseOptionKind>(initial?.paymentKind ?? selected?.kind ?? 'CASH')
  const [basePrice, setBasePrice] = useState(String(initial?.basePrice ?? selected?.basePrice ?? ''))
  const [shipping, setShipping] = useState(String(initial?.shipping ?? selected?.shipping ?? 0))
  const [fees, setFees] = useState(String(initial?.fees ?? selected?.fees ?? 0))
  const [count, setCount] = useState(String(initial?.installmentCount ?? selected?.installmentCount ?? ''))
  const [amount, setAmount] = useState(String(initial?.installmentAmount ?? selected?.installmentAmount ?? ''))
  const [observedOn, setObservedOn] = useState(() => initial?.observedOn ?? todayIso())
  const [offerUrl, setOfferUrl] = useState(initial?.offerUrl ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [updateOption, setUpdateOption] = useState(false)
  const busy = create.isPending || update.isPending
  // The smallest unit of the item's currency: 1 for yen, 0.01 for reais and dollars.
  const moneyStep = String(1 / 10 ** currencyFractionDigits(currency))
  // Yen has no decimals, so its keypad has no decimal separator.
  const moneyInputMode = currencyFractionDigits(currency) === 0 ? 'numeric' : 'decimal'
  function choose(value: string) { setOptionId(value); const option = options.find((o) => o.id === Number(value)); if (option) { setMerchant(option.merchant); setKind(option.kind); setBasePrice(String(option.basePrice)); setShipping(String(option.shipping)); setFees(String(option.fees)); setCount(String(option.installmentCount ?? '')); setAmount(String(option.installmentAmount ?? '')) } }
  return <Dialog open={open} title={initial ? 'Editar observação' : 'Registrar preço'} onClose={onClose} wide><form className="price-dialog-form" onSubmit={(e) => { e.preventDefault(); const common = { purchaseOptionId: optionId && Number(optionId) > 0 ? Number(optionId) : null, merchant, paymentKind: kind, basePrice: Number(basePrice), shipping: Number(shipping || 0), fees: Number(fees || 0), installmentCount: kind === 'INSTALLMENT' ? Number(count) : null, installmentAmount: kind === 'INSTALLMENT' ? Number(amount) : null, observedOn, offerUrl: offerUrl || null, notes: notes || null }; if (initial) update.mutate({ id: initial.id, request: common, version: initial.version }, { onSuccess: onClose }); else { requestId.current ??= createRequestId(); create.mutate({ ...common, clientRequestId: requestId.current, updateLinkedOption: updateOption }, { onSuccess: onClose }) } }}>
    <label className="form-field">Associar a uma opção atual<select className="select" value={optionId} onChange={(e) => choose(e.target.value)}><option value="">Sem associação</option>{options.map((o) => <option key={o.id} value={o.id}>{o.merchant} · {formatMoney(o.nominalCost, currency)}</option>)}</select></label>
    <div className="price-form-grid"><label className="form-field">Loja<input className="input" required maxLength={150} value={merchant} onChange={(e) => setMerchant(e.target.value)} /></label><label className="form-field">Pagamento<select className="select" value={kind} onChange={(e) => setKind(e.target.value as PurchaseOptionKind)}><option value="CASH">À vista</option><option value="INSTALLMENT">Parcelado</option></select></label>
      <label className="form-field">Preço<input className="input" required inputMode={moneyInputMode} type="number" min={moneyStep} step={moneyStep} value={basePrice} onChange={(e) => setBasePrice(e.target.value)} /></label><label className="form-field">Frete<input className="input" inputMode={moneyInputMode} type="number" min="0" step={moneyStep} value={shipping} onChange={(e) => setShipping(e.target.value)} /></label><label className="form-field">Taxas<input className="input" inputMode={moneyInputMode} type="number" min="0" step={moneyStep} value={fees} onChange={(e) => setFees(e.target.value)} /></label>
      {kind === 'INSTALLMENT' && <><label className="form-field">Parcelas<input className="input" required type="number" min="1" max="120" value={count} onChange={(e) => setCount(e.target.value)} /></label><label className="form-field">Valor da parcela<input className="input" required inputMode={moneyInputMode} type="number" min={moneyStep} step={moneyStep} value={amount} onChange={(e) => setAmount(e.target.value)} /></label></>}<label className="form-field">Data<input className="input" required type="date" value={observedOn} onChange={(e) => setObservedOn(e.target.value)} /></label></div>
    <label className="form-field">Link da oferta<input className="input" type="url" placeholder="https://" value={offerUrl} onChange={(e) => setOfferUrl(e.target.value)} /></label><label className="form-field">Observações<textarea className="textarea" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
    {/* Updating the linked option copies values into a resource whose server
        state nobody can see from here, so it stays online-only. */}
    {!initial && optionId && !outbox.enabled && <label className="price-update-option"><input type="checkbox" checked={updateOption} onChange={(e) => setUpdateOption(e.target.checked)} /> Salvar no histórico e atualizar a opção atual</label>}
    {outbox.enabled && <p className="price-lede">A observação ficará na fila e será enviada ao servidor quando a conexão voltar. A opção atual não será alterada.</p>}
    {(create.isError || update.isError) && <p className="form-error" role="alert">{(create.error ?? update.error)?.message}</p>}<FormActions busy={busy} submitLabel={updateOption ? 'Salvar e atualizar opção' : 'Salvar no histórico'} onCancel={onClose} />
  </form></Dialog>
}
