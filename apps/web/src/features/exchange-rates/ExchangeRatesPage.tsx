import { useEffect, useState } from 'react'
import { Ellipsis, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import Dialog from '../../components/Dialog'
import { SaveAnsweredContext, useUnanswered } from '../../components/dialogBusy'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { formatDate } from '../../lib/format'
import { currencyOptions, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import {
  useCreateExchangeRate,
  useDeleteExchangeRate,
  useExchangeRates,
  useLatestExchangeRates,
  useUpdateExchangeRate,
} from './api'
import ImportDialog from './ImportDialog'
import LatestRates from './LatestRates'
import { describeRateFailure } from './messages'
import { summarizePairs, type PairSummary } from './pairs'
import { formatRateFixed, pairLabel } from './rate'
import RateForm from './RateForm'
import type { ExchangeRate, ExchangeRateCreateRequest, ImportResult } from './types'
import './exchange-rates.css'

/**
 * Only the rows that differ from the default carry a mark: a typed-in rate is the
 * norm and says nothing, an imported one says where it came from.
 */
const SOURCE_BADGES: Partial<Record<ExchangeRate['source'], string>> = {
  CSV_IMPORT: 'Importada (CSV)',
}

const describe = (rate: Pick<ExchangeRate, 'from' | 'to' | 'rateDate'>) =>
  `${pairLabel(rate.from, rate.to)} de ${formatDate(rate.rateDate)}`

/** The label of the one action offered when a filter finds nothing. */
function registerLabel(from: CurrencyCode | '', to: CurrencyCode | ''): string {
  if (from && to) {
    return `Registrar cotação ${pairLabel(from, to)}`
  }
  if (from) {
    return `Registrar cotação de ${from}`
  }
  if (to) {
    return `Registrar cotação para ${to}`
  }
  return 'Registrar cotação'
}

/**
 * "Câmbio": the ledger of the user's exchange rates. 1 unit of the first
 * currency is worth the rate in the second, on the date. The screen only shows
 * and sends what the API holds: it converts nothing and applies no rule of its
 * own (how old a quote is, and whether that is too old, come from the API).
 * Online only, like every exchange-rate route.
 */
export default function ExchangeRatesPage() {
  const [from, setFrom] = useState<CurrencyCode | ''>('')
  const [to, setTo] = useState<CurrencyCode | ''>('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(0)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ExchangeRate | null>(null)
  const [formDefaults, setFormDefaults] = useState<{ from?: CurrencyCode; to?: CurrencyCode }>({})
  const [formFromLatest, setFormFromLatest] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState('')

  const list = useExchangeRates({
    from: from || undefined,
    to: to || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    page,
  })
  const latest = useLatestExchangeRates()
  const createMutation = useCreateExchangeRate()
  const updateMutation = useUpdateExchangeRate()
  // Each pends until the ledger is read again; the form is held only until the answer.
  const creating = useUnanswered(createMutation)
  const updating = useUnanswered(updateMutation)
  const deletion = useRecordConfirmation({
    mutation: useDeleteExchangeRate(),
    idOf: (rate: ExchangeRate) => rate.id,
    variablesOf: (rate: ExchangeRate) => rate,
  })
  const deleting = deletion.record

  const { headingRef, emptyActionRef, requestFocus } = useFocusAfterDelete(
    deleting !== null || list.isFetching,
    false,
    // Only then is the list replaced by the error state.
    list.isError && !list.data,
  )

  const data = list.data
  const rows = data?.content ?? []
  const filtering = Boolean(from || to || dateFrom || dateTo)
  const firstUse = data !== undefined && data.totalElements === 0 && !filtering
  const nothingFound = data !== undefined && rows.length === 0 && filtering
  // Deleting the last row of the last page leaves that page empty: step back.
  const pastEnd = data !== undefined && rows.length === 0 && page > 0

  const pairs = summarizePairs(latest.data?.content ?? [])
  // A list that failed to load shows one error, with no half-loaded column beside it.
  const listFailed = list.isError && !data
  const showLatest =
    !firstUse
    && (pairs.length > 0 || (!listFailed && (list.isPending || latest.isPending || latest.isError)))
  // "Atualizar" goes away once its pair is fresh: the focus then needs a place.
  const latestFocus = useFocusAfterDelete(formOpen || latest.isFetching)

  useEffect(() => {
    if (pastEnd) {
      setPage((current) => Math.max(0, current - 1))
    }
  }, [pastEnd])

  function changeFilter(apply: () => void) {
    apply()
    setPage(0)
  }

  function clearFilters() {
    setFrom('')
    setTo('')
    setDateFrom('')
    setDateTo('')
    setPage(0)
  }

  function openCreate(defaults: { from?: CurrencyCode; to?: CurrencyCode } = {}) {
    setEditing(null)
    setFormDefaults(defaults)
    setFormFromLatest(false)
    createMutation.reset()
    updateMutation.reset()
    setNotice('')
    setFormOpen(true)
  }

  function openUpdate(pair: PairSummary) {
    openCreate({ from: pair.from, to: pair.to })
    setFormFromLatest(true)
  }

  function openEdit(rate: ExchangeRate) {
    setEditing(rate)
    setFormFromLatest(false)
    createMutation.reset()
    updateMutation.reset()
    setNotice('')
    setFormOpen(true)
  }

  function handleSubmit(values: ExchangeRateCreateRequest) {
    if (editing) {
      updateMutation.mutate(
        { id: editing.id, request: { rate: values.rate, version: editing.version } },
        {
          onSuccess: (saved) => {
            setFormOpen(false)
            setNotice(`Cotação ${describe(saved)} atualizada.`)
          },
        },
      )
    } else {
      createMutation.mutate(values, {
        onSuccess: (saved) => {
          if (formFromLatest) latestFocus.requestFocus()
          setFormOpen(false)
          setNotice(`Cotação ${describe(saved)} registrada.`)
        },
      })
    }
  }

  function reload() {
    void list.refetch()
    void latest.refetch()
  }

  /** The way out of an outdated or vanished rate: look at the list as it is now. */
  function handleReload() {
    setFormOpen(false)
    setNotice('Cotações recarregadas. Abra a cotação de novo para editar com a versão atual.')
    reload()
  }

  function openDelete(rate: ExchangeRate) {
    setNotice('')
    deletion.open(rate)
  }

  function confirmDelete() {
    deletion.send((_data, sent) => {
      requestFocus()
      setNotice(`Cotação ${describe(sent)} excluída.`)
    })
  }

  function handleImported(result: ImportResult) {
    setNotice(
      `Importação concluída: ${result.created} criadas, ${result.overwritten} substituídas, `
      + `${result.skipped} mantidas.`,
    )
  }

  // Not while the first answer is pending: the invitation of an empty ledger owns
  // both actions, and buttons that appear and vanish are a bad target.
  const actions = firstUse || list.isPending ? undefined : (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setImportOpen(true)}>
        <Upload size={16} aria-hidden="true" />
        Importar CSV
      </button>
      <button type="button" className="btn btn-primary" onClick={() => openCreate()}>
        <Plus size={16} aria-hidden="true" />
        Nova cotação
      </button>
    </>
  )

  const showFilters = filtering || (data !== undefined && data.totalElements > 0)
  const showHead = data !== undefined && !firstUse
  const deleteFailure = deletion.error != null ? describeRateFailure(deletion.error) : null

  // `rows` is exactly what the table lists: it is empty while there is no table.
  const refusals = placeRefusals(
    deletion.lateRefusals,
    rows.map((rate) => rate.id),
  )
  const refusalNote = ({ id, record, error }: Refusal<ExchangeRate>) => (
    <p key={id} role="alert" className="field-error">
      {writeFailure(
        `Não foi possível excluir a cotação ${describe(record)}`,
        `Cotação ${describe(record)}`,
        error,
        describeRateFailure(error).message,
      )}
    </p>
  )

  return (
    <>
      <PageHeader
        title="Câmbio"
        description="As cotações que você registra convertem valores entre moedas. 1 USD → BRL é quanto 1 USD vale em BRL. O que já está gravado não muda."
        actions={actions}
      />

      <p role="status" className="fx-notice">
        {notice}
      </p>

      {refusals.unlisted.map(refusalNote)}

      {/* The latest rates come first in the DOM, so Tab reaches "Atualizar"
          before the history; a wide window places them on the right. */}
      <div className={showLatest ? 'fx-columns fx-columns-split' : 'fx-columns'}>
        {showLatest && (
          <LatestRates
            pairs={pairs}
            partial={
              latest.data !== undefined && latest.data.totalElements > latest.data.content.length
            }
            failed={latest.isError && !list.isPending}
            headingRef={latestFocus.headingRef}
            onRetry={() => void latest.refetch()}
            onUpdate={openUpdate}
          />
        )}

        <section className="fx-list" aria-labelledby={showHead ? 'fx-list-heading' : undefined}>
          {showHead && (
            <div className="fx-list-head">
              {/* The focus target after a delete only while there are rows: with
                  none, the empty state's button takes it. */}
              <h2
                id="fx-list-heading"
                ref={rows.length > 0 ? headingRef : undefined}
                tabIndex={-1}
                className="fx-section-title"
              >
                Cotações registradas
              </h2>
              <p className="fx-count">
                {data.totalElements} {data.totalElements === 1 ? 'cotação' : 'cotações'}
              </p>
            </div>
          )}

          {showFilters && (
            <div className="fx-filters" role="group" aria-label="Filtros da lista">
              <label className="fx-field">
                <span>Origem</span>
                <select
                  className="select"
                  aria-label="Filtrar por moeda de origem"
                  value={from}
                  onChange={(event) =>
                    changeFilter(() =>
                      setFrom(isCurrencyCode(event.target.value) ? event.target.value : ''),
                    )
                  }
                >
                  <option value="">Todas as origens</option>
                  {currencyOptions.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="fx-field">
                <span>Destino</span>
                <select
                  className="select"
                  aria-label="Filtrar por moeda de destino"
                  value={to}
                  onChange={(event) =>
                    changeFilter(() =>
                      setTo(isCurrencyCode(event.target.value) ? event.target.value : ''),
                    )
                  }
                >
                  <option value="">Todos os destinos</option>
                  {currencyOptions.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="fx-field">
                <span>Data inicial</span>
                <input
                  className="input"
                  type="date"
                  value={dateFrom}
                  onChange={(event) => changeFilter(() => setDateFrom(event.target.value))}
                />
              </label>
              <label className="fx-field">
                <span>Data final</span>
                <input
                  className="input"
                  type="date"
                  value={dateTo}
                  onChange={(event) => changeFilter(() => setDateTo(event.target.value))}
                />
              </label>
              {/* When nothing was found the empty state owns "Limpar filtros": the
                  same button twice on one screen is noise. */}
              {filtering && !nothingFound && (
                <button type="button" className="btn btn-ghost fx-clear" onClick={clearFilters}>
                  Limpar filtros
                </button>
              )}
            </div>
          )}

          {list.isPending || pastEnd ? (
            <LoadingCards variant="table" count={4} />
          ) : list.isError && !data ? (
            <ErrorState error={list.error} onRetry={reload} />
          ) : data && rows.length === 0 ? (
            firstUse ? (
              <EmptyState
                title="Nenhuma cotação registrada"
                description="Registre quanto vale uma moeda em outra numa data, por exemplo 1 USD vale 5,43 BRL, ou importe um arquivo CSV com várias cotações."
                action={
                  <span ref={emptyActionRef} className="fx-empty-actions">
                    <button type="button" className="btn btn-primary" onClick={() => openCreate()}>
                      <Plus size={16} aria-hidden="true" />
                      Nova cotação
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setImportOpen(true)}
                    >
                      <Upload size={16} aria-hidden="true" />
                      Importar CSV
                    </button>
                  </span>
                }
              />
            ) : (
              <EmptyState
                title="Nenhuma cotação encontrada"
                description="Nenhuma cotação corresponde aos filtros escolhidos."
                action={
                  <span ref={emptyActionRef} className="fx-empty-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() =>
                        openCreate({ from: from || undefined, to: to || undefined })
                      }
                    >
                      <Plus size={16} aria-hidden="true" />
                      {registerLabel(from, to)}
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={clearFilters}>
                      Limpar filtros
                    </button>
                  </span>
                }
              />
            )
          ) : data ? (
            <>
              <div className="fx-table-wrap" aria-busy={list.isFetching}>
                <table className="data reflow fx-table">
                  <thead>
                    <tr>
                      <th scope="col">Par</th>
                      <th scope="col">Data</th>
                      <th scope="col" className="num">
                        Taxa
                      </th>
                      <th scope="col">
                        <span className="visually-hidden">Ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((rate) => {
                      const badge = SOURCE_BADGES[rate.source]
                      return (
                        <tr key={rate.id}>
                          <td data-label="Par" className="fx-pair">
                            <div className="fx-pair-line">
                              <span>{pairLabel(rate.from, rate.to)}</span>
                              {badge && <span className="badge badge-neutral">{badge}</span>}
                            </div>
                            {refusals.of(rate.id).map(refusalNote)}
                          </td>
                          <td data-label="Data" data-secondary>
                            {formatDate(rate.rateDate)}
                          </td>
                          <td data-label="Taxa" className="num fx-rate">
                            {formatRateFixed(rate.rate)}
                          </td>
                          <td data-actions>
                            <ActionMenu
                              label={`Ações da cotação ${describe(rate)}`}
                              trigger={
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon fx-menu-trigger"
                                  aria-label={`Ações da cotação ${describe(rate)}`}
                                >
                                  <Ellipsis size={20} aria-hidden="true" />
                                </button>
                              }
                              items={[
                                {
                                  label: 'Editar',
                                  icon: <Pencil size={16} aria-hidden="true" />,
                                  onSelect: () => openEdit(rate),
                                },
                                {
                                  label: 'Excluir',
                                  icon: <Trash2 size={16} aria-hidden="true" />,
                                  danger: true,
                                  divided: true,
                                  onSelect: () => openDelete(rate),
                                },
                              ]}
                            />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {data.totalPages > 1 && (
                <nav className="fx-pagination" aria-label="Paginação">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={page === 0}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    Anterior
                  </button>
                  <span className="fx-pagination-info">
                    Página {data.page + 1} de {data.totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={data.page + 1 >= data.totalPages}
                    onClick={() => setPage((value) => value + 1)}
                  >
                    Próxima
                  </button>
                </nav>
              )}
            </>
          ) : null}
        </section>
      </div>

      <Dialog
        open={formOpen}
        title={editing ? 'Editar cotação' : 'Nova cotação'}
        onClose={() => setFormOpen(false)}
      >
        <SaveAnsweredContext.Provider value={!creating && !updating}>
          <RateForm
            editing={editing}
            defaults={formDefaults}
            busy={createMutation.isPending || updateMutation.isPending}
            submitError={editing ? updateMutation.error : createMutation.error}
            onSubmit={handleSubmit}
            onCancel={() => setFormOpen(false)}
            onReload={handleReload}
          />
        </SaveAnsweredContext.Provider>
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the page
          behind a modal is inert, so the reason has to live in the dialog. */}
      <Dialog open={deleting !== null} title="Excluir cotação" onClose={deletion.close} narrow>
        <p className="fx-confirm-message">
          {deleting
            ? `Excluir a cotação ${describe(deleting)}? Essa ação não pode ser desfeita. Valores já gravados em contas e lançamentos não mudam.`
            : null}
        </p>
        {deleteFailure && (
          <p role="alert" className="field-error fx-confirm-error">
            {deleteFailure.message}
          </p>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={deletion.close}
            disabled={deletion.sending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={confirmDelete}
            disabled={deletion.sending || deletion.blocked}
          >
            {deletion.sending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImported}
      />
    </>
  )
}
