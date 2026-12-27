import { useId, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { cn } from 'cn'
import { Download } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { Button, buttonVariants } from '../../components/ui/button'
import { FieldError } from '../../components/ui/field'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import { ApiError, NetworkError, api } from '../../lib/api'
import { todayIso } from '../../lib/month'
import { sendAsMutation } from '../../offline/connection'
import { annualCsvPath, useAnnualReport } from './api'
import { saveFile } from './download'
import ReportBody from './ReportBody'
import './reports.css'

/** The API refuses years before this one. */
const FIRST_YEAR = 2000

/** A long label wraps inside its button instead of widening the page. */
const WRAPS = 'h-auto min-h-8 py-1 whitespace-normal'

/** Busy, not `disabled` (it keeps the focus): looks and answers like a disabled button. */
const BUSY =
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-background aria-disabled:active:translate-y-0'

function currentYear(): number {
  return Number(todayIso().slice(0, 4))
}

/** The year in the address, or the current one when it is missing or out of range. */
function parseYear(raw: string | null, fallback: number): number {
  const year = Number(raw)
  return raw !== null && /^\d{4}$/.test(raw) && year >= FIRST_YEAR && year <= fallback
    ? year
    : fallback
}

function failureText(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Baixar o CSV só funciona quando o Finora está respondendo. Tente novamente.'
  }
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
    return 'Sua sessão expirou. Entre de novo e tente outra vez.'
  }
  return 'Não foi possível gerar o arquivo. Tente novamente.'
}

type DownloadState =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'success'; name: string }
  | { kind: 'error'; message: string }

/**
 * "Relatório anual": the year month by month, category by category, in each
 * currency and converted to the base currency. The screen shows what the API
 * returned and computes nothing: the conversions, the rounding and the totals
 * are all the server's. Online only, like every report route.
 */
export default function ReportsPage() {
  const thisYear = currentYear()
  const [params, setParams] = useSearchParams()
  const year = parseYear(params.get('year'), thisYear)
  const report = useAnnualReport(year)
  const queryClient = useQueryClient()

  const yearId = useId()
  const [download, setDownload] = useState<DownloadState>({ kind: 'idle' })
  // A ref as well as the state: two clicks in the same tick would both read the
  // state from before the first one, and a second request is a second file.
  const inFlight = useRef(false)

  const data = report.data
  const hasMovement = data?.months.some((month) => month.byCategory.length > 0) ?? false

  const years = Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, index) => thisYear - index)

  function changeYear(value: string) {
    setDownload({ kind: 'idle' })
    setParams({ year: value }, { replace: true })
  }

  async function downloadCsv() {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setDownload({ kind: 'pending' })
    try {
      const file = await sendAsMutation(queryClient, () => api.getBlob(annualCsvPath(year)))
      const name = file.filename ?? `finora-relatorio-anual-${year}.csv`
      saveFile(file.blob, name)
      setDownload({ kind: 'success', name })
    } catch (error) {
      setDownload({ kind: 'error', message: failureText(error) })
    } finally {
      inFlight.current = false
    }
  }

  const pending = download.kind === 'pending'
  const actions = (
    // What the kit's reset reaches; `contents` leaves the header's layout alone.
    <div className="contents" data-kit="">
      <div className="report-year">
        <label htmlFor={yearId}>Ano</label>
        <NativeSelect
          id={yearId}
          className="min-w-26 text-foreground"
          value={year}
          onChange={(event) => changeYear(event.target.value)}
        >
          {years.map((option) => (
            <NativeSelectOption key={option} value={option}>
              {option}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {hasMovement && (
        <Button
          type="button"
          variant="outline"
          className={cn(WRAPS, BUSY)}
          aria-disabled={pending}
          onClick={() => void downloadCsv()}
        >
          <Download aria-hidden="true" />
          {pending ? 'Gerando…' : 'Baixar CSV'}
        </Button>
      )}
    </div>
  )

  return (
    <>
      <PageHeader
        title="Relatório anual"
        description="Receitas e despesas de cada mês, por categoria e moeda, com o total convertido para a sua moeda base."
        actions={actions}
      />

      <p
        role="status"
        className={download.kind === 'success' ? 'report-feedback report-feedback-ok' : 'report-feedback'}
      >
        {download.kind === 'pending' && 'Gerando o arquivo…'}
        {download.kind === 'success' && `Arquivo baixado: ${download.name}`}
      </p>
      {download.kind === 'error' && (
        <FieldError className="report-feedback text-destructive">{download.message}</FieldError>
      )}

      {report.isPending ? (
        <LoadingCards variant="table" count={6} />
      ) : report.isError || !data ? (
        <ErrorState error={report.error} onRetry={() => report.refetch()} />
      ) : !hasMovement ? (
        <EmptyState
          title={`Nenhum lançamento em ${year}`}
          description="Quando houver receitas ou despesas neste ano, o relatório mostra cada mês por categoria e moeda."
          action={
            <Link
              to="/transactions"
              className={cn(buttonVariants({ variant: 'outline' }), WRAPS, 'no-underline')}
              data-kit="self"
            >
              Ver transações
            </Link>
          }
        />
      ) : (
        <ReportBody key={data.year} data={data} />
      )}
    </>
  )
}
