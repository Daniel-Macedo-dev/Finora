import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { cn } from 'cn'
import Dialog, { DialogCancelButton } from '../../components/Dialog'
import { useFooterBusy, useUnanswered } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import Section from '../../components/Section'
import Stat from '../../components/Stat'
import { Button } from '../../components/ui/button'
import { DialogFooter } from '../../components/ui/dialog'
import { FieldDescription, FieldError } from '../../components/ui/field'
import { Input } from '../../components/ui/input'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table'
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

/** A long label wraps inside its button, which grows with it. */
const WRAPS = 'h-auto min-h-8 py-1 whitespace-normal'

/* The footer stays reachable however long the preview is. `form-footer` is what
   the dialog's sheet lays out on a narrow screen. */
const FOOTER = 'form-footer sticky bottom-0 z-2 flex-wrap'

const HEAD = 'text-sm whitespace-normal text-muted-foreground'

/** Below 640px the shared reflow stacks a row, and the cells give up their room. */
const CELL = 'bg-transparent max-sm:px-0 max-sm:py-px max-sm:whitespace-normal'

const MUTED = 'text-sm text-muted-foreground'

const STEP_TITLE = 'self-start rounded-sm text-base font-medium'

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
  /** A correction to make, not the result: calmer than the total. */
  quiet?: boolean
}) {
  // The corrections sit under their own h3 ("Para revisar"): their tables are one level down.
  const Title = quiet ? 'h4' : 'h3'
  return (
    <section className="flex flex-col gap-2">
      <Title className={cn('text-sm font-medium', quiet && 'text-muted-foreground')}>
        {label} ({count})
      </Title>
      {/* No scroll box of its own: the dialog already scrolls, and a second one
          traps the wheel and hides rows. */}
      <Table className="data reflow" containerClassName="overflow-x-visible" aria-label={label}>
        <TableHeader className="[&_tr]:border-b-0">
          <TableRow className="hover:bg-transparent">{head}</TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
      {count > ROW_LIMIT && (
        <FieldDescription>
          Mostrando as primeiras {ROW_LIMIT} de {count} linhas.
        </FieldDescription>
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
  const { unconfirmed } = useFooterBusy(useUnanswered(importRates), importRates.isPending)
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
      <div className="fx-import flex min-w-0 flex-col gap-4" data-kit="">
        <section role="status" className="flex flex-col gap-4">
          <h3 ref={stepHeading} tabIndex={-1} className={STEP_TITLE}>
            Importação concluída
          </h3>
          {/* The kit's summary panel. */}
          <dl className="grid grid-cols-2 gap-4 rounded-xl border border-border p-4 sm:grid-cols-3">
            <Stat label="Linhas lidas">{result.totalRows}</Stat>
            <Stat label="Criadas">{result.created}</Stat>
            <Stat label="Substituídas">{result.overwritten}</Stat>
            <Stat label="Mantidas">{result.skipped}</Stat>
            <Stat label="Repetidas no arquivo">{result.duplicatesInFile}</Stat>
            <Stat label="Inválidas">{result.invalid}</Stat>
          </dl>
          <FieldDescription>
            Mantidas são as cotações que já estavam no razão e ficaram como estavam. Repetidas e
            inválidas não foram gravadas.
          </FieldDescription>
        </section>
        <DialogFooter className={FOOTER}>
          <Button type="button" variant="outline" className={WRAPS} onClick={startOver}>
            Importar outro arquivo
          </Button>
          <Button type="button" className={WRAPS} onClick={onClose}>
            Concluir
          </Button>
        </DialogFooter>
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
      <div className="fx-import flex min-w-0 flex-col gap-4" data-kit="">
        <section aria-label="Pré-visualização" className="flex min-w-0 flex-col gap-4">
          <h3 ref={stepHeading} tabIndex={-1} className={STEP_TITLE}>
            O que será importado
          </h3>
          <p className={MUTED}>
            Arquivo: <strong className="wrap-anywhere">{file?.name}</strong>. Formato:{' '}
            {importFormatLabel(format)}. Nada foi gravado ainda.
          </p>

          {/* The kit's summary panel: the importable total leads. */}
          <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
            <div className="flex items-center gap-4">
              <dl className="min-w-20 [&_dd]:text-xl [&_dd]:font-semibold [&_dd]:tabular-nums">
                <Stat label="Válidas">{validCount}</Stat>
              </dl>
              <p className="min-w-0">{leadText}</p>
            </div>
            <dl className="grid grid-cols-3 gap-4 border-t border-border pt-4 [&_dd]:tabular-nums">
              <Stat label="Linhas lidas">{read.totalRows}</Stat>
              <Stat label="Inválidas">{read.invalid.length}</Stat>
              <Stat label="Duplicadas">{read.duplicates.length}</Stat>
            </dl>
          </div>

          {validCount > 0 && (
            <PreviewTable
              label="Linhas válidas"
              count={validCount}
              head={
                <>
                  <TableHead scope="col" className={HEAD}>
                    Par
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    Data
                  </TableHead>
                  <TableHead scope="col" className={cn(HEAD, 'num text-right')}>
                    Taxa
                  </TableHead>
                </>
              }
            >
              {/* No line number: a row that will be written needs no locating in the
                  file; the lines to look at are the ones under "Para revisar". */}
              {read.valid.slice(0, ROW_LIMIT).map((row, index) => (
                <TableRow key={`${row.line}-${row.from}-${row.to}-${index}`}>
                  <TableCell data-label="Par" className={cn('fx-pair font-medium', CELL)}>
                    {pairLabel(row.from, row.to)}
                  </TableCell>
                  <TableCell
                    data-label="Data"
                    data-secondary
                    className={cn('text-muted-foreground tabular-nums', CELL)}
                  >
                    {formatDate(row.rateDate)}
                  </TableCell>
                  <TableCell data-label="Taxa" className={cn('num font-semibold', CELL)}>
                    {formatRateFixed(row.rate)}
                  </TableCell>
                </TableRow>
              ))}
            </PreviewTable>
          )}

          {hasCorrections && (
            <div className="border-t border-border pt-4">
              <Section
                level={3}
                title="Para revisar"
                description="Estas linhas ficam de fora da importação. Corrija o arquivo se quiser incluí-las."
              >
                <div className="flex flex-col gap-4">
                  {read.invalid.length > 0 && (
                    <PreviewTable
                      quiet
                      label="Linhas inválidas"
                      count={read.invalid.length}
                      head={
                        <>
                          <TableHead scope="col" className={cn(HEAD, 'w-16')}>
                            Linha
                          </TableHead>
                          <TableHead scope="col" className={HEAD}>
                            Problema
                          </TableHead>
                        </>
                      }
                    >
                      {read.invalid.slice(0, ROW_LIMIT).map((row, index) => (
                        // One source line can expand to several rows (ECB: one per currency).
                        <TableRow key={`${row.line}-${row.code}-${index}`}>
                          <TableCell data-label="Linha" data-show-label className={CELL}>
                            {row.line}
                          </TableCell>
                          <TableCell
                            data-label="Problema"
                            className={cn('whitespace-normal', CELL)}
                          >
                            {importInvalidMessage(row.code, format)}
                          </TableCell>
                        </TableRow>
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
                          <TableHead scope="col" className={HEAD}>
                            Linha
                          </TableHead>
                          <TableHead scope="col" className={HEAD}>
                            Par
                          </TableHead>
                          <TableHead scope="col" className={HEAD}>
                            Data
                          </TableHead>
                          <TableHead scope="col" className={HEAD}>
                            Motivo
                          </TableHead>
                          <TableHead scope="col" className={cn(HEAD, 'text-right')}>
                            Taxa guardada
                          </TableHead>
                          <TableHead scope="col" className={cn(HEAD, 'num text-right')}>
                            Taxa no arquivo
                          </TableHead>
                        </>
                      }
                    >
                      {read.duplicates.slice(0, ROW_LIMIT).map((row, index) => (
                        <TableRow
                          key={`${row.line}-${row.from}-${row.to}-${row.reason}-${index}`}
                        >
                          <TableCell
                            data-label="Linha"
                            data-show-label
                            data-secondary
                            className={CELL}
                          >
                            {row.line}
                          </TableCell>
                          <TableCell data-label="Par" className={cn('fx-pair font-medium', CELL)}>
                            {pairLabel(row.from, row.to)}
                          </TableCell>
                          <TableCell
                            data-label="Data"
                            data-secondary
                            className={cn('text-muted-foreground tabular-nums', CELL)}
                          >
                            {formatDate(row.rateDate)}
                          </TableCell>
                          <TableCell
                            data-label="Motivo"
                            data-secondary
                            className={cn('whitespace-normal', CELL)}
                          >
                            {DUPLICATE_REASON_LABELS[row.reason]}
                          </TableCell>
                          {/* Not `num`: stacked, only one figure takes the right column. */}
                          <TableCell
                            data-label="Taxa guardada"
                            data-show-label
                            data-secondary
                            className={cn('tabular-nums sm:text-right', CELL)}
                          >
                            {row.existingRate ? formatRateFixed(row.existingRate) : '—'}
                          </TableCell>
                          <TableCell
                            data-label="Taxa no arquivo"
                            className={cn('num font-semibold', CELL)}
                          >
                            {formatRateFixed(row.rate)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </PreviewTable>
                  )}
                </div>
              </Section>
            </div>
          )}

          {databaseDuplicates && (
            <fieldset
              className="flex min-w-0 flex-col gap-2 rounded-xl border border-border p-4"
              disabled={importRates.isPending}
            >
              <legend className="px-1 font-medium">Quando a cotação já existir no razão</legend>
              <label className="flex min-h-8 items-center gap-2">
                <input
                  type="radio"
                  name="on-duplicate"
                  checked={onDuplicate === 'SKIP'}
                  onChange={() => setOnDuplicate('SKIP')}
                />
                <span>Manter a taxa guardada</span>
              </label>
              <label className="flex min-h-8 items-center gap-2">
                <input
                  type="radio"
                  name="on-duplicate"
                  checked={onDuplicate === 'OVERWRITE'}
                  onChange={() => setOnDuplicate('OVERWRITE')}
                />
                <span>Substituir pela taxa do arquivo</span>
              </label>
              <FieldDescription>
                Vale só para pares e datas que já estão no razão. Repetições dentro do arquivo
                sempre mantêm a primeira linha.
              </FieldDescription>
            </fieldset>
          )}
        </section>

        {importRates.isError && (
          <FieldError>{describeImportFailure(importRates.error, format)}</FieldError>
        )}

        <DialogFooter className={FOOTER}>
          {unconfirmed && <UnconfirmedNote />}
          <Button
            type="button"
            variant="outline"
            className={WRAPS}
            onClick={startOver}
            disabled={importRates.isPending}
          >
            Escolher outro arquivo
          </Button>
          <Button
            type="button"
            className={WRAPS}
            onClick={handleImport}
            disabled={importRates.isPending || nothingToWrite}
          >
            {importRates.isPending ? 'Importando…' : 'Importar cotações'}
          </Button>
        </DialogFooter>
      </div>
    )
  }

  return (
    <form
      onSubmit={handlePreview}
      noValidate
      className="fx-import flex min-w-0 flex-col gap-4"
      data-kit=""
    >
      <p className={MUTED}>
        Escolha o formato e envie o CSV. Limite de 2 MB e 20.000 linhas. O arquivo é lido primeiro
        só para mostrar o que ele faria; nada é gravado sem a sua confirmação.
      </p>
      <div className="form-grid">
        <FormField
          label="Formato do arquivo"
          hint={IMPORT_FORMATS.find((option) => option.value === format)?.hint}
        >
          <NativeSelect
            className="w-full"
            value={format}
            onChange={(event) => handleFormat(event.target.value as ImportFormat)}
          >
            {IMPORT_FORMATS.map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          label="Arquivo CSV"
          error={
            localError ?? (preview.isError ? describeImportFailure(preview.error, format) : undefined)
          }
        >
          <Input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
          />
        </FormField>
      </div>
      {file && (
        <p className={MUTED} aria-live="polite">
          Selecionado: <strong className="wrap-anywhere">{file.name}</strong>
        </p>
      )}
      <DialogFooter className={FOOTER}>
        <DialogCancelButton onCancel={onClose} />
        <Button type="submit" className={WRAPS} disabled={!file || preview.isPending}>
          {preview.isPending ? 'Pré-visualizando…' : 'Pré-visualizar'}
        </Button>
      </DialogFooter>
    </form>
  )
}
