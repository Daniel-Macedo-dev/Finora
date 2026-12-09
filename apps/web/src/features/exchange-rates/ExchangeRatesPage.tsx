import { useEffect, useRef, useState } from 'react'
import { Pencil, Plus, Trash2, Upload } from 'lucide-react'
import Dialog from '../../components/Dialog'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import { currencyOptions, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import {
  useCreateExchangeRate,
  useDeleteExchangeRate,
  useExchangeRates,
  useUpdateExchangeRate,
} from './api'
import ImportDialog from './ImportDialog'
import { describeRateFailure } from './messages'
import { formatRate, pairLabel } from './rate'
import RateForm from './RateForm'
import type { ExchangeRate, ExchangeRateCreateRequest, ImportResult } from './types'
import './exchange-rates.css'

const SOURCE_LABELS: Record<ExchangeRate['source'], string> = {
  MANUAL: 'Manual',
  CSV_IMPORT: 'Importada (CSV)',
}

const describe = (rate: Pick<ExchangeRate, 'from' | 'to' | 'rateDate'>) =>
  `${pairLabel(rate.from, rate.to)} de ${formatDate(rate.rateDate)}`

/**
 * "Câmbio": the ledger of the user's exchange rates. 1 unit of the first
 * currency is worth the rate in the second, on the date. The screen only shows
 * and sends what the API holds: it converts nothing and applies no rule of its
 * own. Online only, like every exchange-rate route.
 */
export default function ExchangeRatesPage() {
  const [from, setFrom] = useState<CurrencyCode | ''>('')
  const [to, setTo] = useState<CurrencyCode | ''>('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(0)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ExchangeRate | null>(null)
  const [deleting, setDeleting] = useState<ExchangeRate | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState('')

  const list = useExchangeRates({
    from: from || undefined,
    to: to || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    page,
  })
  const createMutation = useCreateExchangeRate()
  const updateMutation = useUpdateExchangeRate()
  const deleteMutation = useDeleteExchangeRate()

  const headingRef = useRef<HTMLHeadingElement>(null)
  const emptyActionRef = useRef<HTMLSpanElement>(null)
  const focusAfterDelete = useRef(false)

  const data = list.data
  const rows = data?.content ?? []
  const filtering = Boolean(from || to || dateFrom || dateTo)
  const firstUse = data !== undefined && data.totalElements === 0 && !filtering
  // Deleting the last row of the last page leaves that page empty: step back.
  const pastEnd = data !== undefined && rows.length === 0 && page > 0

  useEffect(() => {
    if (pastEnd) {
      setPage((current) => Math.max(0, current - 1))
    }
  }, [pastEnd])

  // The row that held the focus is gone once the list refreshes, which would drop
  // the keyboard on <body>: it moves to the list title (or the empty-state action).
  useEffect(() => {
    if (!focusAfterDelete.current || list.isFetching) {
      return
    }
    const target = headingRef.current ?? emptyActionRef.current?.querySelector('button')
    if (target) {
      target.focus()
      focusAfterDelete.current = false
    }
  })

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

  function openCreate() {
    setEditing(null)
    createMutation.reset()
    updateMutation.reset()
    setNotice('')
    setFormOpen(true)
  }

  function openEdit(rate: ExchangeRate) {
    setEditing(rate)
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
          setFormOpen(false)
          setNotice(`Cotação ${describe(saved)} registrada.`)
        },
      })
    }
  }

  /** The way out of an outdated or vanished rate: look at the list as it is now. */
  function handleReload() {
    setFormOpen(false)
    setNotice('Cotações recarregadas. Abra a cotação de novo para editar com a versão atual.')
    void list.refetch()
  }

  function openDelete(rate: ExchangeRate) {
    deleteMutation.reset()
    setNotice('')
    setDeleting(rate)
  }

  function closeDelete() {
    deleteMutation.reset()
    setDeleting(null)
  }

  function confirmDelete() {
    if (!deleting || deleteMutation.isPending) {
      return
    }
    const target = deleting
    deleteMutation.mutate(target, {
      onSuccess: () => {
        focusAfterDelete.current = true
        setDeleting(null)
        setNotice(`Cotação ${describe(target)} excluída.`)
      },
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
      <button type="button" className="btn btn-primary" onClick={openCreate}>
        <Plus size={16} aria-hidden="true" />
        Nova cotação
      </button>
    </>
  )

  const showFilters = filtering || (data !== undefined && data.totalElements > 0)
  const deleteFailure = deleteMutation.isError ? describeRateFailure(deleteMutation.error) : null

  return (
    <>
      <PageHeader
        title="Câmbio"
        description="Cotações que você registra para converter valores entre moedas. 1 USD → BRL significa que 1 USD vale a taxa em BRL. Nada do que já está gravado em contas ou lançamentos muda."
        actions={actions}
      />

      <p role="status" className="fx-notice">
        {notice}
      </p>

      {showFilters && (
        <div className="fx-filters" role="group" aria-label="Filtros da lista">
          <select
            className="select fx-filter"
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
          <select
            className="select fx-filter"
            aria-label="Filtrar por moeda de destino"
            value={to}
            onChange={(event) =>
              changeFilter(() => setTo(isCurrencyCode(event.target.value) ? event.target.value : ''))
            }
          >
            <option value="">Todos os destinos</option>
            {currencyOptions.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
          <label className="fx-date-filter">
            <span>Data inicial</span>
            <input
              className="input"
              type="date"
              value={dateFrom}
              onChange={(event) => changeFilter(() => setDateFrom(event.target.value))}
            />
          </label>
          <label className="fx-date-filter">
            <span>Data final</span>
            <input
              className="input"
              type="date"
              value={dateTo}
              onChange={(event) => changeFilter(() => setDateTo(event.target.value))}
            />
          </label>
          {filtering && (
            <button type="button" className="btn btn-ghost" onClick={clearFilters}>
              Limpar filtros
            </button>
          )}
        </div>
      )}

      {list.isPending || pastEnd ? (
        <LoadingCards variant="table" count={4} />
      ) : list.isError && !data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : data && rows.length === 0 ? (
        firstUse ? (
          <EmptyState
            title="Nenhuma cotação registrada"
            description="Registre quanto vale uma moeda em outra numa data, por exemplo 1 USD vale 5,43 BRL, ou importe um arquivo CSV com várias cotações."
            action={
              <span ref={emptyActionRef} className="fx-empty-actions">
                <button type="button" className="btn btn-primary" onClick={openCreate}>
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
              <button type="button" className="btn btn-secondary" onClick={clearFilters}>
                Limpar filtros
              </button>
            }
          />
        )
      ) : data ? (
        <section className="fx-list" aria-labelledby="fx-list-heading">
          <h2 id="fx-list-heading" ref={headingRef} tabIndex={-1} className="fx-list-title">
            Cotações registradas
          </h2>
          <div className="card table-wrap fx-table-card" aria-busy={list.isFetching}>
            <table className="data reflow">
              <thead>
                <tr>
                  <th scope="col">Par</th>
                  <th scope="col">Data</th>
                  <th scope="col">Origem</th>
                  <th scope="col" className="num">
                    Taxa
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((rate) => (
                  <tr key={rate.id}>
                    <td data-label="Par" className="fx-pair">
                      {pairLabel(rate.from, rate.to)}
                    </td>
                    <td data-label="Data" data-secondary>
                      {formatDate(rate.rateDate)}
                    </td>
                    <td data-label="Origem" data-secondary>
                      <span className="badge badge-neutral">{SOURCE_LABELS[rate.source]}</span>
                    </td>
                    <td data-label="Taxa" className="num">
                      {`1 ${rate.from} = ${formatRate(rate.rate)} ${rate.to}`}
                    </td>
                    <td data-actions>
                      <div className="fx-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => openEdit(rate)}
                          aria-label={`Editar cotação ${describe(rate)}`}
                        >
                          <Pencil size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => openDelete(rate)}
                          aria-label={`Excluir cotação ${describe(rate)}`}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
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
        </section>
      ) : null}

      <Dialog
        open={formOpen}
        title={editing ? 'Editar cotação' : 'Nova cotação'}
        onClose={() => setFormOpen(false)}
      >
        <RateForm
          editing={editing}
          busy={createMutation.isPending || updateMutation.isPending}
          submitError={editing ? updateMutation.error : createMutation.error}
          onSubmit={handleSubmit}
          onCancel={() => setFormOpen(false)}
          onReload={handleReload}
        />
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the page
          behind a modal is inert, so the reason has to live in the dialog. */}
      <Dialog open={deleting !== null} title="Excluir cotação" onClose={closeDelete}>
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
            onClick={closeDelete}
            disabled={deleteMutation.isPending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={confirmDelete}
            disabled={deleteMutation.isPending}
          >
            {deleteMutation.isPending ? 'Aguarde…' : 'Excluir'}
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
