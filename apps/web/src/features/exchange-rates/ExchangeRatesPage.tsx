import { useEffect, useId, useState, type ReactNode } from 'react'
import { cn } from 'cn'
import { Ellipsis, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import DateField from '../../components/DateField'
import Dialog from '../../components/Dialog'
import { SaveAnsweredContext, useUnanswered } from '../../components/dialogBusy'
import PageHeader from '../../components/PageHeader'
import Pagination from '../../components/Pagination'
import Section from '../../components/Section'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import { AlertDialogDescription, AlertDialogFooter } from '../../components/ui/alert-dialog'
import { Badge } from '../../components/ui/badge'
import { Button, buttonVariants } from '../../components/ui/button'
import { Field, FieldError, FieldLabel } from '../../components/ui/field'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table'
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

/** A long label wraps inside its button, which grows with it. */
const WRAPS = 'h-auto min-h-8 py-1 whitespace-normal'

const HEAD = 'text-sm text-muted-foreground'

/** Below 640px the shared reflow stacks a row, and the cells give up their room. */
const CELL = 'bg-transparent max-sm:px-0 max-sm:py-px max-sm:whitespace-normal'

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

function CurrencyFilter({
  label,
  name,
  all,
  value,
  onChange,
}: {
  label: string
  name: string
  all: string
  value: CurrencyCode | ''
  onChange: (value: CurrencyCode | '') => void
}) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id} className="font-normal text-muted-foreground">
        {label}
      </FieldLabel>
      <NativeSelect
        id={id}
        aria-label={name}
        value={value}
        onChange={(event) =>
          onChange(isCurrencyCode(event.target.value) ? event.target.value : '')
        }
      >
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {currencyOptions.map((option) => (
          <NativeSelectOption key={option.code} value={option.code}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  )
}

/**
 * A filter changes only with a real date or an empty text: while what is written
 * cannot be read, the list keeps the last one.
 */
function DateFilter({
  label,
  value,
  onChange,
}: {
  label: ReactNode
  value: string
  onChange: (iso: string) => void
}) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id} className="font-normal text-muted-foreground">
        {label}
      </FieldLabel>
      <DateField
        id={id}
        value={value}
        onChange={(iso, text) => {
          if (iso !== value && (iso || !text)) onChange(iso)
        }}
      />
    </Field>
  )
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
  // Empties a date field that holds an unreadable text, which has no value to clear.
  const [cleared, setCleared] = useState(0)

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
    setCleared((count) => count + 1)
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

  const importButton = (
    <Button type="button" variant="outline" className={WRAPS} onClick={() => setImportOpen(true)}>
      <Upload aria-hidden="true" />
      Importar CSV
    </Button>
  )
  const newButton = (
    <Button type="button" className={WRAPS} onClick={() => openCreate()}>
      <Plus aria-hidden="true" />
      Nova cotação
    </Button>
  )

  // Not while the first answer is pending: the invitation of an empty ledger owns
  // both actions, and buttons that appear and vanish are a bad target.
  const actions = firstUse || list.isPending ? undefined : (
    <>
      {importButton}
      {newButton}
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
    <FieldError key={id} className="whitespace-normal">
      {writeFailure(
        `Não foi possível excluir a cotação ${describe(record)}`,
        `Cotação ${describe(record)}`,
        error,
        describeRateFailure(error).message,
      )}
    </FieldError>
  )

  const listBody = (
    <>
      {showFilters && (
        // One quiet line: two currencies, two dates, and the way out under them.
        <div className="fx-filters" role="group" aria-label="Filtros da lista">
          <CurrencyFilter
            label="Origem"
            name="Filtrar por moeda de origem"
            all="Todas as origens"
            value={from}
            onChange={(value) => changeFilter(() => setFrom(value))}
          />
          <CurrencyFilter
            label="Destino"
            name="Filtrar por moeda de destino"
            all="Todos os destinos"
            value={to}
            onChange={(value) => changeFilter(() => setTo(value))}
          />
          <DateFilter
            key={`from-${cleared}`}
            label="Data inicial"
            value={dateFrom}
            onChange={(value) => changeFilter(() => setDateFrom(value))}
          />
          <DateFilter
            key={`to-${cleared}`}
            label="Data final"
            value={dateTo}
            onChange={(value) => changeFilter(() => setDateTo(value))}
          />
          {/* When nothing was found the empty state owns "Limpar filtros": the
              same button twice on one screen is noise. */}
          {filtering && !nothingFound && (
            <Button type="button" variant="ghost" className="fx-clear" onClick={clearFilters}>
              Limpar filtros
            </Button>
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
              <span ref={emptyActionRef} className="inline-flex flex-wrap justify-center gap-2">
                {newButton}
                {importButton}
              </span>
            }
          />
        ) : (
          <EmptyState
            title="Nenhuma cotação encontrada"
            description="Nenhuma cotação corresponde aos filtros escolhidos."
            action={
              <span ref={emptyActionRef} className="inline-flex flex-wrap justify-center gap-2">
                <Button
                  type="button"
                  className={WRAPS}
                  onClick={() => openCreate({ from: from || undefined, to: to || undefined })}
                >
                  <Plus aria-hidden="true" />
                  {registerLabel(from, to)}
                </Button>
                <Button type="button" variant="ghost" className={WRAPS} onClick={clearFilters}>
                  Limpar filtros
                </Button>
              </span>
            }
          />
        )
      ) : data ? (
        <>
          <div
            className="fx-table-wrap rounded-xl border border-border bg-background"
            aria-busy={list.isFetching}
          >
            {/* No scroll box of the kit's own: it would unpin the header. */}
            <Table className="data reflow fx-table" containerClassName="overflow-x-visible">
              <TableHeader className="[&_tr]:border-b-0">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className={HEAD}>
                    Par
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    Data
                  </TableHead>
                  <TableHead scope="col" className={cn(HEAD, 'num w-40 text-right')}>
                    Taxa
                  </TableHead>
                  <TableHead scope="col" className="w-10">
                    <span className="visually-hidden">Ações</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((rate) => {
                  const badge = SOURCE_BADGES[rate.source]
                  const actionsName = `Ações da cotação ${describe(rate)}`
                  return (
                    <TableRow key={rate.id} className="group/row">
                      <TableCell
                        data-label="Par"
                        className={cn('fx-pair font-medium whitespace-normal sm:min-w-48', CELL)}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="whitespace-nowrap">{pairLabel(rate.from, rate.to)}</span>
                          {badge && <Badge variant="secondary">{badge}</Badge>}
                        </div>
                        {refusals.of(rate.id).map(refusalNote)}
                      </TableCell>
                      <TableCell
                        data-label="Data"
                        data-secondary
                        className={cn('text-muted-foreground tabular-nums', CELL)}
                      >
                        {formatDate(rate.rateDate)}
                      </TableCell>
                      <TableCell
                        data-label="Taxa"
                        className={cn('num fx-rate text-base font-semibold', CELL)}
                      >
                        {formatRateFixed(rate.rate)}
                      </TableCell>
                      <TableCell data-actions className="bg-transparent max-sm:p-0">
                        <div className="flex justify-end">
                          <ActionMenu
                            label={actionsName}
                            trigger={
                              <button
                                type="button"
                                aria-label={actionsName}
                                className={cn(
                                  buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
                                  // The kit's 8px corner, said by name.
                                  'fx-menu-trigger rounded-md opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100',
                                )}
                              >
                                <Ellipsis aria-hidden="true" />
                              </button>
                            }
                            items={[
                              {
                                label: 'Editar',
                                icon: <Pencil aria-hidden="true" />,
                                onSelect: () => openEdit(rate),
                              },
                              {
                                label: 'Excluir',
                                icon: <Trash2 aria-hidden="true" />,
                                danger: true,
                                divided: true,
                                onSelect: () => openDelete(rate),
                              },
                            ]}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            // A step from the page asked for, which the one on screen may trail.
            onChange={(next) => setPage((value) => value + next - data.page)}
          />
        </>
      ) : null}
    </>
  )

  return (
    <>
      {/* What the kit's reset reaches; the dialogs mark their own content. */}
      <div data-kit="">
        <PageHeader
          title="Câmbio"
          description="As cotações que você registra convertem valores entre moedas. 1 USD → BRL é quanto 1 USD vale em BRL. O que já está gravado não muda."
          actions={actions}
        />

        <div className="flex flex-col gap-4">
          <p role="status" className="text-sm text-muted-foreground empty:hidden">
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

            <div className="fx-list">
              {/* One element for as long as there are filters, so that what is
                  written in them outlives a list that failed to load. */}
              {showHead || showFilters ? (
                <Section
                  title="Cotações registradas"
                  titleHidden={!showHead}
                  // The focus target after a delete only while there are rows:
                  // with none, the empty state's button takes it.
                  headingRef={rows.length > 0 ? headingRef : undefined}
                  description={
                    showHead
                      ? `${data.totalElements} ${data.totalElements === 1 ? 'cotação' : 'cotações'}`
                      : undefined
                  }
                >
                  {listBody}
                </Section>
              ) : (
                listBody
              )}
            </div>
          </div>
        </div>
      </div>

      <Dialog
        open={formOpen}
        title={editing ? 'Editar cotação' : 'Nova cotação'}
        onClose={() => setFormOpen(false)}
        wide
      >
        <div data-kit="">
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
        </div>
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the page
          behind a modal is inert, so the reason has to live in the dialog. */}
      <Dialog open={deleting !== null} title="Excluir cotação" onClose={deletion.close} narrow>
        <div data-kit="" className="flex flex-col gap-4">
          <AlertDialogDescription className="wrap-anywhere">
            {deleting
              ? `Excluir a cotação ${describe(deleting)}? Essa ação não pode ser desfeita. Valores já gravados em contas e lançamentos não mudam.`
              : null}
          </AlertDialogDescription>
          {deleteFailure && <FieldError>{deleteFailure.message}</FieldError>}
          <AlertDialogFooter className="form-footer">
            <Button
              type="button"
              variant="outline"
              className={WRAPS}
              onClick={deletion.close}
              disabled={deletion.sending}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              className={WRAPS}
              onClick={confirmDelete}
              disabled={deletion.sending || deletion.blocked}
            >
              {deletion.sending ? 'Aguarde…' : 'Excluir'}
            </Button>
          </AlertDialogFooter>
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
