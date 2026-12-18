import { useId, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Download } from 'lucide-react'
import CurrencyStat from '../../components/CurrencyStat'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { ApiError, NetworkError, api } from '../../lib/api'
import { todayIso } from '../../lib/month'
import { annualCsvPath, useAnnualReport } from './api'
import { saveFile } from './download'
import MonthSection from './MonthSection'
import { monthName } from './months'
import './reports.css'

/** The API refuses years before this one. */
const FIRST_YEAR = 2000

/** Shown under the figures: the cells of a category are rounded by group, the total is not. */
const DRIFT_NOTE =
  'A soma das categorias pode diferir do total em centavos por arredondamento por grupo.'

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
    return 'Baixar o CSV exige conexão com o servidor. Reconecte-se e tente novamente.'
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

  const yearId = useId()
  const [download, setDownload] = useState<DownloadState>({ kind: 'idle' })
  // A ref as well as the state: two clicks in the same tick would both read the
  // state from before the first one, and a second request is a second file.
  const inFlight = useRef(false)

  const data = report.data
  const monthsWithMovement = data?.months.filter((month) => month.byCategory.length > 0) ?? []
  const quietMonths = data?.months.filter((month) => month.byCategory.length === 0) ?? []
  const hasMovement = monthsWithMovement.length > 0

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
      const file = await api.getBlob(annualCsvPath(year))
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
    <>
      <div className="report-year">
        <label htmlFor={yearId}>Ano</label>
        <select
          id={yearId}
          className="select"
          value={year}
          onChange={(event) => changeYear(event.target.value)}
        >
          {years.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
      {hasMovement && (
        <button
          type="button"
          className="btn btn-secondary"
          aria-disabled={pending}
          onClick={() => void downloadCsv()}
        >
          <Download size={16} aria-hidden="true" />
          {pending ? 'Gerando…' : 'Baixar CSV'}
        </button>
      )}
    </>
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
        <div role="alert" className="field-error report-feedback">
          {download.message}
        </div>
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
            <Link to="/transactions" className="btn btn-secondary">
              Ver transações
            </Link>
          }
        />
      ) : (
        <>
          <section aria-labelledby="report-summary-title" className="report-summary-block">
            <h2 id="report-summary-title" className="report-summary-title">
              Resumo de {data.year}
            </h2>
            <dl className="report-summary">
              <div className="report-summary-item">
                <dt>Receitas</dt>
                <dd>
                  <CurrencyStat totals={data.yearTotals.income} />
                </dd>
              </div>
              <div className="report-summary-item">
                <dt>Despesas</dt>
                <dd>
                  <CurrencyStat totals={data.yearTotals.expense} />
                </dd>
              </div>
              <div className="report-summary-item">
                <dt>Resultado</dt>
                <dd>
                  <CurrencyStat totals={data.yearTotals.monthResult} signed />
                </dd>
              </div>
            </dl>
            <p className="report-note" role="note">
              {DRIFT_NOTE}
            </p>
          </section>

          {monthsWithMovement.map((month) => (
            <MonthSection key={month.month} year={data.year} report={month} />
          ))}

          {quietMonths.length > 0 && (
            <p className="report-quiet">
              Sem movimento em {quietMonths.map((month) => monthName(data.year, month.month)).join(', ')}.
            </p>
          )}
        </>
      )}
    </>
  )
}
