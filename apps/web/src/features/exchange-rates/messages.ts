import { ApiError } from '../../lib/api'
import { errorMessage } from '../../components/states'
import { DEFAULT_IMPORT_FORMAT, type DuplicateReason, type ImportFormat } from './types'

/**
 * pt-BR sentences for what the exchange-rate API refuses. The API answers with a
 * stable `code`; the sentence the person reads is written here, so it stays in
 * Portuguese and next to the field that caused it.
 */

export type RateField = 'from' | 'to' | 'rateDate' | 'rate'

export interface RateFailure {
  /** The control the sentence belongs next to, or `form` when none is to blame. */
  field: RateField | 'form'
  message: string
  /** True when reloading the list is the way out (outdated or gone). */
  reload: boolean
}

const FIELD_FAILURES: Record<string, { field: RateField | 'form'; message: string }> = {
  EXCHANGE_RATE_SAME_CURRENCY: {
    field: 'to',
    message: 'A moeda de destino deve ser diferente da moeda de origem.',
  },
  EXCHANGE_RATE_INVALID: {
    field: 'rate',
    message: 'A taxa deve ser maior que zero, com até 10 casas decimais.',
  },
  EXCHANGE_RATE_FUTURE_DATE: {
    field: 'rateDate',
    message: 'A data da cotação não pode ser futura.',
  },
  EXCHANGE_RATE_DUPLICATE: {
    field: 'rateDate',
    message: 'Você já tem uma cotação para este par nesta data. Edite a existente na lista.',
  },
  CURRENCY_UNSUPPORTED: {
    field: 'form',
    message: 'Uma das moedas não é suportada. Escolha moedas da lista.',
  },
}

/** Maps a failed create, update or delete to a sentence and where it belongs. */
export function describeRateFailure(error: unknown): RateFailure {
  if (error instanceof ApiError) {
    if (error.code === 'EXCHANGE_RATE_VERSION_CONFLICT') {
      return {
        field: 'form',
        reload: true,
        message:
          'Esta cotação está desatualizada: ela foi alterada depois de você abri-la. '
          + 'Recarregue as cotações e edite de novo.',
      }
    }
    if (error.status === 404) {
      return {
        field: 'form',
        reload: true,
        message: 'Esta cotação não existe mais. Recarregue as cotações para ver a lista atual.',
      }
    }
    const known = error.code ? FIELD_FAILURES[error.code] : undefined
    if (known) {
      return { ...known, reload: false }
    }
  }
  return { field: 'form', reload: false, message: errorMessage(error) }
}

const FILE_TOO_LARGE = 'O arquivo excede 2 MB. Divida-o em arquivos menores.'

export interface ImportFormatOption {
  value: ImportFormat
  /** The option in the selector. */
  label: string
  /** One or two sentences under the selector about what file this format takes. */
  hint: string
}

/** The formats the import dialog offers, in the order shown; the first is the default. */
export const IMPORT_FORMATS: ImportFormatOption[] = [
  {
    value: 'internal',
    label: 'CSV do Finora (date,from,to,rate)',
    hint:
      'Cabeçalho date,from,to,rate, uma cotação por linha, data em AAAA-MM-DD e taxa com '
      + 'ponto decimal.',
  },
  {
    value: 'ptax',
    label: 'PTAX do Banco Central (fechamento diário)',
    hint:
      'O arquivo AAAAMMDD.csv de fechamento do Banco Central, sem cabeçalho, com ponto e '
      + 'vírgula e datas DD/MM/AAAA. Cada moeda do catálogo vira uma cotação em reais, pela '
      + 'média entre compra e venda. As outras moedas do arquivo são ignoradas.',
  },
  {
    value: 'ecb',
    label: 'Banco Central Europeu (histórico em EUR)',
    hint:
      'O eurofxref-hist.csv, já descompactado. Cada data vira uma cotação de EUR para cada '
      + 'moeda do catálogo; células N/A e outras moedas são ignoradas. O histórico completo '
      + 'passa do limite de linhas: envie só o período de que precisa.',
  },
]

export function importFormatLabel(format: ImportFormat): string {
  return IMPORT_FORMATS.find((option) => option.value === format)?.label ?? format
}

const IMPORT_INVALID_BY_FORMAT: Record<ImportFormat, string> = {
  internal:
    'O arquivo não segue o formato esperado: cabeçalho date,from,to,rate, '
    + 'texto em UTF-8 e até 20.000 linhas.',
  ptax:
    'O arquivo não segue o formato PTAX do Banco Central: oito colunas separadas por ponto e '
    + 'vírgula, sem cabeçalho, texto em UTF-8 e até 20.000 linhas.',
  ecb:
    'O arquivo não segue o formato do Banco Central Europeu: cabeçalho começando por Date '
    + 'com ao menos uma moeda, texto em UTF-8 e até 20.000 cotações.',
}

/**
 * Maps a failed preview or import to a sentence for the file field. The
 * sentence about the expected layout is the one of the format that was sent.
 */
export function describeImportFailure(
  error: unknown,
  format: ImportFormat = DEFAULT_IMPORT_FORMAT,
): string {
  if (error instanceof ApiError) {
    if (error.code === 'EXCHANGE_RATE_IMPORT_INVALID') {
      return IMPORT_INVALID_BY_FORMAT[format]
    }
    // The servlet limit answers 413 with no code of ours; same advice.
    if (error.code === 'EXCHANGE_RATE_FILE_TOO_LARGE' || error.status === 413) {
      return FILE_TOO_LARGE
    }
  }
  return errorMessage(error)
}

const INVALID_ROW_MESSAGES: Record<string, string> = {
  ROW_FIELD_COUNT_INVALID: 'A linha deve ter 4 colunas: date, from, to, rate.',
  DATE_INVALID: 'Data inválida. Use AAAA-MM-DD.',
  CURRENCY_UNSUPPORTED: 'Moeda fora do catálogo suportado.',
  EXCHANGE_RATE_SAME_CURRENCY: 'Moedas de origem e destino iguais.',
  EXCHANGE_RATE_INVALID: 'Taxa inválida: use um decimal positivo com ponto e até 10 casas.',
  EXCHANGE_RATE_FUTURE_DATE: 'Data posterior a hoje.',
}

/** Where a third-party layout makes the generic sentence above wrong. */
const INVALID_ROW_MESSAGES_BY_FORMAT: Partial<
  Record<ImportFormat, Record<string, string>>
> = {
  ptax: {
    ROW_FIELD_COUNT_INVALID: 'A linha deve ter 8 colunas separadas por ponto e vírgula.',
    DATE_INVALID: 'Data inválida. Use DD/MM/AAAA.',
    EXCHANGE_RATE_INVALID:
      'Taxa inválida: use decimal positivo com vírgula na compra e na venda, e a média com até 10 casas.',
  },
  ecb: {
    ROW_FIELD_COUNT_INVALID: 'A linha deve ter as mesmas colunas do cabeçalho.',
  },
}

/** The reason a row was refused. A code we do not know is named, not hidden. */
export function importInvalidMessage(
  code: string,
  format: ImportFormat = DEFAULT_IMPORT_FORMAT,
): string {
  return (
    INVALID_ROW_MESSAGES_BY_FORMAT[format]?.[code]
    ?? INVALID_ROW_MESSAGES[code]
    ?? `Linha inválida (${code}).`
  )
}

export const DUPLICATE_REASON_LABELS: Record<DuplicateReason, string> = {
  DUPLICATE_IN_FILE: 'Repetida no arquivo: vale a primeira ocorrência',
  DUPLICATE_IN_DATABASE: 'Já existe no razão',
}
