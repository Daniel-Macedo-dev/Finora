import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import Dialog from '../../components/Dialog'
import { useFooterBusy, useUnanswered } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import { formatDate } from '../../lib/format'
import { useImportRates, usePreviewImport } from './api'
import {
  DUPLICATE_REASON_LABELS,
  IMPORT_FORMATS,
  describeImportFailure,
  importFormatLabel,
  importInvalidMessage,
} from './messages'
import { formatRateFixed, pairLabel } from './rate'
import {
  DEFAULT_IMPORT_FORMAT,
  MAX_IMPORT_BYTES,
  type ImportFormat,
  type ImportResult,
  type OnDuplicate,
} from './types'

interface ImportDialogProps {
  open: boolean
  onClose: () => void
  /** Called once with the counts when an import has been written. */
  onImported: (result: ImportResult) => void
}

/** Rows shown per table: a 20,000-line file must not become 20,000 DOM rows. */
const ROW_LIMIT = 100

/**
 * The flow lives in an inner component so closing the dialog unmounts it and the
 * next opening starts from an empty file field, with nothing left from before.
 */
export default function ImportDialog({ open, onClose, onImported }: ImportDialogProps) {
  return (
    <Dialog open={open} title="Importar cotações" onClose={onClose} wide>
      <ImportFlow onClose={onClose} onImported={onImported} />
    </Dialog>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="fx-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

/** A label and its count, as small print. */
function Tally({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

function PreviewTable({
  label,
  count,
  head,
  children,
  quiet = false,
}: {
  label: string
  count: number
  head: ReactNode
  children: ReactNode
  /** A correction to make, not the result: smaller and calmer than the total. */
  quiet?: boolean
}) {
  // The corrections sit under their own h3 ("Para revisar"): their tables are one level down.
  const Title = quiet ? 'h4' : 'h3'
  return (
    <section className={`fx-preview-section${quiet ? ' fx-preview-section-quiet' : ''}`}>
      <Title className="fx-preview-title">
        {label} ({count})
      </Title>
      <div className="table-wrap fx-preview-table">
        <table className="data reflow" aria-label={label}>
          <thead>
            <tr>{head}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {count > ROW_LIMIT && (
        <p className="field-hint">
          Mostrando as primeiras {ROW_LIMIT} de {count} linhas.
        </p>
      )}
    </section>
  )
}

function ImportFlow({
  onClose,
  onImported,
}: {
  onClose: () => void
  onImported: (result: ImportResult) => void
}) {
  const preview = usePreviewImport()
  const importRates = useImportRates()
  // Only the import writes: the preview records nothing and can be left at once.
  const { unconfirmed } = useFooterBusy(useUnanswered(importRates))
  const [file, setFile] = useState<File | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [onDuplicate, setOnDuplicate] = useState<OnDuplicate>('SKIP')
  const [format, setFormat] = useState<ImportFormat>(DEFAULT_IMPORT_FORMAT)
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const result = importRates.data
  const read = preview.data
  const step = result ? 'done' : read ? 'preview' : 'choose'

  // Moving to another step replaces the controls that held focus: it goes to the
  // new step's heading, or back to the file field when starting over.
  useEffect(() => {
    if (step === 'choose') {
      fileInput.current?.focus()
    } else {
      stepHeading.current?.focus()
    }
  }, [step])

  function handleFile(selected: File | null) {
    preview.reset()
    setLocalError(null)
    if (!selected) {
      setFile(null)
      return
    }
    if (!selected.name.toLowerCase().endsWith('.csv')) {
      setFile(null)
      setLocalError('Envie um arquivo CSV (extensão .csv).')
      return
    }
    if (selected.size > MAX_IMPORT_BYTES) {
      setFile(null)
      setLocalError('O arquivo excede o limite de 2 MB.')
      return
    }
    setFile(selected)
  }

  // Another format means another reading of the same bytes: whatever the previous
  // one answered (a refusal, a preview) no longer says anything about this one.
  function handleFormat(selected: ImportFormat) {
    preview.reset()
    setFormat(selected)
  }

  function handlePreview(event: FormEvent) {
    event.preventDefault()
    if (!file || preview.isPending) {
      return
    }
    preview.mutate({ file, format })
  }

  function handleImport() {
    if (!file || importRates.isPending) {
      return
    }
    importRates.mutate(
      { file, format, onDuplicate },
      { onSuccess: (written) => onImported(written) },
    )
  }

  function startOver() {
    preview.reset()
    importRates.reset()
    setFile(null)
    setOnDuplicate('SKIP')
  }

  if (step === 'done' && result) {
    return (
      <div className="fx-import">
        <section role="status" className="fx-result">
          <h3 ref={stepHeading} tabIndex={-1} className="fx-step-title">
            Importação concluída
          </h3>
          <dl className="fx-stats">
            <Stat label="Linhas lidas" value={result.totalRows} />
            <Stat label="Criadas" value={result.created} />
            <Stat label="Substituídas" value={result.overwritten} />
            <Stat label="Mantidas" value={result.skipped} />
            <Stat label="Repetidas no arquivo" value={result.duplicatesInFile} />
            <Stat label="Inválidas" value={result.invalid} />
          </dl>
          <p className="field-hint">
            Mantidas são as cotações que já estavam no razão e ficaram como estavam. Repetidas e
            inválidas não foram gravadas.
          </p>
        </section>
        <div className="form-footer">
          <button type="button" className="btn btn-secondary" onClick={startOver}>
            Importar outro arquivo
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Concluir
          </button>
        </div>
      </div>
    )
  }

  if (step === 'preview' && read) {
    const databaseDuplicates = read.duplicates.some(
      (row) => row.reason === 'DUPLICATE_IN_DATABASE',
    )
    const validCount = read.valid.length
    const nothingToWrite = validCount === 0 && !databaseDuplicates
    const hasCorrections = read.invalid.length > 0 || read.duplicates.length > 0

    let leadText: string
    if (nothingToWrite) {
      leadText = 'Nenhuma linha pode ser importada. Corrija o arquivo e escolha outro.'
    } else if (validCount === 0) {
      leadText = 'Nenhuma cotação nova neste arquivo. As que já existem seguem a sua escolha abaixo.'
    } else {
      leadText =
        `Ao importar, ${validCount} ${plural(validCount, 'cotação é gravada', 'cotações são gravadas')}.`
        + (databaseDuplicates ? ' As que já existem seguem a sua escolha abaixo.' : '')
    }

    return (
      <div className="fx-import">
        <section aria-label="Pré-visualização" className="fx-preview">
          <h3 ref={stepHeading} tabIndex={-1} className="fx-step-title">
            O que será importado
          </h3>
          <p className="fx-file-meta">
            Arquivo: <strong className="fx-filename">{file?.name}</strong>. Formato:{' '}
            {importFormatLabel(format)}. Nada foi gravado ainda.
          </p>

          <div className="fx-lead">
            <dl className="fx-lead-stat">
              <Tally label="Válidas" value={validCount} />
            </dl>
            <p className="fx-lead-text">{leadText}</p>
          </div>

          <dl className="fx-tally">
            <Tally label="Linhas lidas" value={read.totalRows} />
            <Tally label="Inválidas" value={read.invalid.length} />
            <Tally label="Duplicadas" value={read.duplicates.length} />
          </dl>

          {validCount > 0 && (
            <PreviewTable
              label="Linhas válidas"
              count={validCount}
              head={
                <>
                  <th scope="col">Par</th>
                  <th scope="col">Data</th>
                  <th scope="col" className="num">
                    Taxa
                  </th>
                </>
              }
            >
              {/* No line number: a row that will be written needs no locating in the
                  file; the lines to look at are the ones under "Para revisar". */}
              {read.valid.slice(0, ROW_LIMIT).map((row, index) => (
                <tr key={`${row.line}-${row.from}-${row.to}-${index}`}>
                  <td data-label="Par" className="fx-pair">
                    {pairLabel(row.from, row.to)}
                  </td>
                  <td data-label="Data" data-secondary>
                    {formatDate(row.rateDate)}
                  </td>
                  <td className="num" data-label="Taxa">
                    {formatRateFixed(row.rate)}
                  </td>
                </tr>
              ))}
            </PreviewTable>
          )}

          {hasCorrections && (
            <section className="fx-corrections" aria-labelledby="fx-corrections-title">
              <div className="fx-corrections-head">
                <h3 id="fx-corrections-title" className="fx-corrections-title">
                  Para revisar
                </h3>
                <p className="fx-corrections-note">
                  Estas linhas ficam de fora da importação. Corrija o arquivo se quiser incluí-las.
                </p>
              </div>

              {read.invalid.length > 0 && (
                <PreviewTable
                  quiet
                  label="Linhas inválidas"
                  count={read.invalid.length}
                  head={
                    <>
                      <th scope="col">Linha</th>
                      <th scope="col">Problema</th>
                    </>
                  }
                >
                  {read.invalid.slice(0, ROW_LIMIT).map((row, index) => (
                    // One source line can expand to several rows (ECB: one per currency).
                    <tr key={`${row.line}-${row.code}-${index}`}>
                      <td data-label="Linha" data-show-label>
                        {row.line}
                      </td>
                      <td data-label="Problema">{importInvalidMessage(row.code, format)}</td>
                    </tr>
                  ))}
                </PreviewTable>
              )}

              {read.duplicates.length > 0 && (
                <PreviewTable
                  quiet
                  label="Linhas duplicadas"
                  count={read.duplicates.length}
                  head={
                    <>
                      <th scope="col">Linha</th>
                      <th scope="col">Par</th>
                      <th scope="col">Data</th>
                      <th scope="col">Motivo</th>
                      <th scope="col">Taxa guardada</th>
                      <th scope="col" className="num">
                        Taxa no arquivo
                      </th>
                    </>
                  }
                >
                  {read.duplicates.slice(0, ROW_LIMIT).map((row, index) => (
                    <tr key={`${row.line}-${row.from}-${row.to}-${row.reason}-${index}`}>
                      <td data-label="Linha" data-show-label data-secondary>
                        {row.line}
                      </td>
                      <td data-label="Par" className="fx-pair">
                        {pairLabel(row.from, row.to)}
                      </td>
                      <td data-label="Data" data-secondary>
                        {formatDate(row.rateDate)}
                      </td>
                      <td data-label="Motivo" data-secondary>
                        {DUPLICATE_REASON_LABELS[row.reason]}
                      </td>
                      <td data-label="Taxa guardada" data-show-label data-secondary>
                        {row.existingRate ? formatRateFixed(row.existingRate) : '—'}
                      </td>
                      <td className="num" data-label="Taxa no arquivo">
                        {formatRateFixed(row.rate)}
                      </td>
                    </tr>
                  ))}
                </PreviewTable>
              )}
            </section>
          )}

          {databaseDuplicates && (
            <fieldset className="fx-choice-group" disabled={importRates.isPending}>
              <legend>Quando a cotação já existir no razão</legend>
              <label className="fx-choice">
                <input
                  type="radio"
                  name="on-duplicate"
                  checked={onDuplicate === 'SKIP'}
                  onChange={() => setOnDuplicate('SKIP')}
                />
                <span>Manter a taxa guardada</span>
              </label>
              <label className="fx-choice">
                <input
                  type="radio"
                  name="on-duplicate"
                  checked={onDuplicate === 'OVERWRITE'}
                  onChange={() => setOnDuplicate('OVERWRITE')}
                />
                <span>Substituir pela taxa do arquivo</span>
              </label>
              <p className="field-hint">
                Vale só para pares e datas que já estão no razão. Repetições dentro do arquivo
                sempre mantêm a primeira linha.
              </p>
            </fieldset>
          )}
        </section>

        {importRates.isError && (
          <p role="alert" className="field-error">
            {describeImportFailure(importRates.error, format)}
          </p>
        )}

        <div className="form-footer">
          {unconfirmed && <UnconfirmedNote />}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={startOver}
            disabled={importRates.isPending}
          >
            Escolher outro arquivo
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleImport}
            disabled={importRates.isPending || nothingToWrite}
          >
            {importRates.isPending ? 'Importando…' : 'Importar cotações'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={handlePreview} noValidate className="fx-import">
      <p className="fx-import-intro">
        Escolha o formato e envie o CSV. Limite de 2 MB e 20.000 linhas. O arquivo é lido primeiro
        só para mostrar o que ele faria; nada é gravado sem a sua confirmação.
      </p>
      <FormField
        label="Formato do arquivo"
        hint={IMPORT_FORMATS.find((option) => option.value === format)?.hint}
      >
        <select
          className="select"
          value={format}
          onChange={(event) => handleFormat(event.target.value as ImportFormat)}
        >
          {IMPORT_FORMATS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </FormField>
      <FormField
        label="Arquivo CSV"
        error={
          localError ?? (preview.isError ? describeImportFailure(preview.error, format) : undefined)
        }
      >
        <input
          ref={fileInput}
          className="input"
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
        />
      </FormField>
      {file && (
        <p className="fx-file-meta" aria-live="polite">
          Selecionado: <strong className="fx-filename">{file.name}</strong>
        </p>
      )}
      <div className="form-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={!file || preview.isPending}>
          {preview.isPending ? 'Pré-visualizando…' : 'Pré-visualizar'}
        </button>
      </div>
    </form>
  )
}
