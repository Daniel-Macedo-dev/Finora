import type { CurrencyCode } from '../../lib/money'

/**
 * Shapes of `/api/exchange-rates`, mirroring `ExchangeRateDtos` on the API.
 *
 * `rate` is a decimal STRING with ten places ("5.4321000000"): a JSON number
 * would be a double in JavaScript and lose the very digits the ledger keeps.
 * Nothing in this feature converts it to a number.
 */

export type RateSource = 'MANUAL' | 'CSV_IMPORT'

export interface ExchangeRate {
  id: number
  from: CurrencyCode
  to: CurrencyCode
  /** yyyy-MM-dd */
  rateDate: string
  /** 1 unit of `from` is worth `rate` units of `to` on `rateDate`. */
  rate: string
  source: RateSource
  /** Optimistic version: an update has to send the one it saw. */
  version: number
  /** Days from `rateDate` to today by the API clock; 0 for a future date. */
  ageDays: number
  /** `FRESH` up to 7 days, `STALE` from 8 to 30, `WITHHELD` above 30 (API `RatePolicy`). */
  freshness: 'FRESH' | 'STALE' | 'WITHHELD'
  createdAt: string
  updatedAt: string
}

export interface ExchangeRateCreateRequest {
  from: CurrencyCode
  to: CurrencyCode
  rateDate: string
  rate: string
}

export interface ExchangeRateUpdateRequest {
  rate: string
  version: number
}

export interface RateFilters {
  from?: CurrencyCode
  to?: CurrencyCode
  /** yyyy-MM-dd, inclusive */
  dateFrom?: string
  /** yyyy-MM-dd, inclusive */
  dateTo?: string
  page: number
}

export type OnDuplicate = 'SKIP' | 'OVERWRITE'

/**
 * The `format` request parameter of the two import endpoints: the ids of the
 * API's `ReferenceFileImporter` beans. `internal` is the API's default.
 */
export type ImportFormat = 'internal' | 'ptax' | 'ecb'

export const DEFAULT_IMPORT_FORMAT: ImportFormat = 'internal'

export type DuplicateReason = 'DUPLICATE_IN_FILE' | 'DUPLICATE_IN_DATABASE'

/** A row the import would write. `line` counts the file's own lines. */
export interface ImportRow {
  line: number
  from: string
  to: string
  rateDate: string
  rate: string
}

/** A row that cannot be used: a stable `code`, never an echo of the cell. */
export interface ImportInvalidRow {
  line: number
  code: string
  message: string
}

export interface ImportDuplicateRow extends ImportRow {
  reason: DuplicateReason
  /** The stored rate; only for `DUPLICATE_IN_DATABASE`. */
  existingRate: string | null
}

export interface ImportPreview {
  format: string
  totalRows: number
  valid: ImportRow[]
  invalid: ImportInvalidRow[]
  duplicates: ImportDuplicateRow[]
}

export interface ImportResult {
  format: string
  totalRows: number
  created: number
  overwritten: number
  skipped: number
  duplicatesInFile: number
  invalid: number
}

/** The API refuses a file above 2 MB before it reads it. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024
