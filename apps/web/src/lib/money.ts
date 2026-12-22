/**
 * Currency-aware money presentation.
 *
 * <p>Finora used to format every amount as BRL because every amount was BRL.
 * Now a value only means something together with its currency: the same 1.250
 * is a very different sum in reais, dollars or yen. Every helper here therefore
 * takes the currency explicitly — there is no ambient default to fall back on.
 */

/** The closed catalogue, mirroring the backend CurrencyCode enum. */
export const CURRENCY_CODES = [
  'BRL',
  'USD',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'CHF',
  'JPY',
] as const

export type CurrencyCode = (typeof CURRENCY_CODES)[number]

interface CurrencyMeta {
  /** pt-BR name, used in selectors and explanations. */
  readonly label: string
  /**
   * Fraction digits the currency actually has. JPY has none: 100,50 yen is not
   * a quantity of money that exists.
   */
  readonly fractionDigits: 0 | 2
}

const CURRENCIES: Record<CurrencyCode, CurrencyMeta> = {
  BRL: { label: 'Real brasileiro', fractionDigits: 2 },
  USD: { label: 'Dólar americano', fractionDigits: 2 },
  EUR: { label: 'Euro', fractionDigits: 2 },
  GBP: { label: 'Libra esterlina', fractionDigits: 2 },
  CAD: { label: 'Dólar canadense', fractionDigits: 2 },
  AUD: { label: 'Dólar australiano', fractionDigits: 2 },
  CHF: { label: 'Franco suíço', fractionDigits: 2 },
  JPY: { label: 'Iene japonês', fractionDigits: 0 },
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && value in CURRENCIES
}

/** Options for a currency selector, in catalogue order. */
export const currencyOptions: ReadonlyArray<{ code: CurrencyCode; label: string }> =
  CURRENCY_CODES.map((code) => ({ code, label: `${CURRENCIES[code].label} (${code})` }))

export function currencyFractionDigits(currency: CurrencyCode): number {
  return CURRENCIES[currency].fractionDigits
}

/** "USD — Dólar americano", for labels and accessible descriptions. */
export function currencyLabel(currency: CurrencyCode): string {
  return `${currency} — ${CURRENCIES[currency].label}`
}

/** "Dólar americano": the pt-BR name alone, where the code is shown apart. */
export function currencyName(currency: CurrencyCode): string {
  return CURRENCIES[currency].label
}

/**
 * An axis or label amount in compact pt-BR form ("R$ 13,8 mil"): display only,
 * for chart labels that carry `data-money-compact`.
 */
export function formatMoneyCompact(value: number, currency: CurrencyCode): string {
  const formatted = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency,
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
  return /(?:^|[\s ])\$/.test(formatted) ? `${currency} ${formatted}` : formatted
}

/**
 * Formatters are expensive to build and are created per render otherwise, so
 * they are cached by currency. The catalogue is closed, so this map is bounded.
 */
const formatterCache = new Map<string, Intl.NumberFormat>()

function formatterFor(currency: CurrencyCode, digits: number): Intl.NumberFormat {
  const key = `pt-BR:${currency}:${digits}`
  let formatter = formatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
    formatterCache.set(key, formatter)
  }
  return formatter
}

/**
 * Formats an amount in its own currency.
 *
 * <p>pt-BR renders USD, CAD and AUD as "US$", "CA$" and "A$", which stay
 * distinguishable. Any locale output that would collapse to a bare "$" is
 * prefixed with the ISO code instead, because "$ 1.250,00" does not say whose
 * dollars those are.
 *
 * <p>A zero-decimal currency is normally rendered without decimals — 1.250 yen,
 * never "1.250,00". But a value that *does* carry a fractional part is still a
 * real stored value, and hiding it would display an amount that differs from the
 * one on screen: a 100,50 awaiting correction would read as "JP¥ 101" directly
 * above a message explaining that yen has no centavos. Such a value is printed
 * as it is, and stays visibly wrong so it can be fixed rather than rounded.
 */
export function formatMoney(
  value: number | null | undefined,
  currency: CurrencyCode,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—'
  }
  const digits = currencyFractionDigits(currency)
  const shown = digits === 0 && !Number.isInteger(value) ? 2 : digits
  const formatted = formatterFor(currency, shown).format(value)
  return /(?:^|[\s ])\$/.test(formatted) ? `${currency} ${formatted}` : formatted
}

/** The pieces of a formatted amount, for typography that recesses symbol and cents. */
export interface MoneyParts {
  /** "-" for a negative amount, otherwise "". Always printed before the symbol. */
  sign: string
  /** "R$", or "CAD $" where the locale would print a bare "$". */
  symbol: string
  /** The grouped integer digits ("6.264"). */
  integer: string
  /** The decimal separator and the cents (",19"); "" for a zero-decimal currency. */
  decimals: string
}

/**
 * `formatMoney` split into sign, symbol, integer and cents. Display only: the
 * pieces concatenate (with the no-break space after the symbol) to exactly what
 * `formatMoney` prints. Null for an amount that has no value.
 */
export function formatMoneyParts(
  value: number | null | undefined,
  currency: CurrencyCode,
): MoneyParts | null {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null
  }
  const digits = currencyFractionDigits(currency)
  const shown = digits === 0 && !Number.isInteger(value) ? 2 : digits
  const formatter = formatterFor(currency, shown)
  const parts = formatter.formatToParts(value)
  let sign = ''
  let symbol = ''
  let integer = ''
  let decimals = ''
  for (const part of parts) {
    if (part.type === 'minusSign') sign = '-'
    else if (part.type === 'currency') symbol = part.value
    else if (part.type === 'integer' || part.type === 'group') integer += part.value
    else if (part.type === 'decimal' || part.type === 'fraction') decimals += part.value
  }
  // The same rule formatMoney applies: a bare "$" is prefixed with the ISO code.
  if (/(?:^|[\s ])\$/.test(formatter.format(value))) {
    symbol = `${currency} ${symbol}`
  }
  return { sign, symbol, integer, decimals }
}

/** pt-BR grouping ("1.234.567", never starting with 0), with an optional comma fraction. */
const GROUPED_AMOUNT = /^-?[1-9]\d{0,2}(\.\d{3})+(,\d*)?$/
/** Digits with an optional comma fraction: "10", "1234,56", "0,500", "50,". */
const COMMA_AMOUNT = /^-?\d+(,\d*)?$/
/** A plain dot decimal ("1234.56", "0.005", "50."), with no leading zero ("01.500"). */
const DOT_AMOUNT = /^-?(0|[1-9]\d*)\.\d*$/
/** A fraction still without its zero: ",5" or ".5". */
const BARE_FRACTION = /^-?[.,]\d+$/
/** "1,500": fifteen hundred in the en-US format, one and a half in pt-BR. */
const AMBIGUOUS_AMOUNT = /^-?[1-9]\d{0,2},\d{3}$/

/**
 * The typed text as a plain dot decimal ("1234.56", "50.", "-.5"), or null when
 * it has none of the accepted forms. Still text: no digit is lost here.
 */
function plainAmount(raw: string): string | null {
  const trimmed = raw.trim()
  if (AMBIGUOUS_AMOUNT.test(trimmed)) {
    return null
  }
  // Grouping is tried before the dot decimal: "1.500" is fifteen hundred.
  if (GROUPED_AMOUNT.test(trimmed)) {
    return trimmed.replace(/\./g, '').replace(',', '.')
  }
  if ([COMMA_AMOUNT, DOT_AMOUNT, BARE_FRACTION].some((form) => form.test(trimmed))) {
    return trimmed.replace(',', '.')
  }
  return null
}

/**
 * Parses a typed money amount for a given currency. The whole text must have one
 * of these forms (an optional leading "-" included):
 * <ul>
 *   <li>digits with an optional comma fraction: "10", "1234,56", "0,500";</li>
 *   <li>pt-BR grouping: "1.500" (1500), "1.234,56";</li>
 *   <li>a plain dot decimal: "1234.56", "0.500" (half, not a grouping);</li>
 *   <li>the unfinished forms met while typing: "50,", "50.", ",5", ".5".</li>
 * </ul>
 *
 * <p>Returns null for anything else: a visible error is better than a guess.
 * That includes "1,500.00" and "1,500", which would be read a thousand times too
 * small, and a fractional amount in a zero-decimal currency: silently rounding
 * 100,50 JPY to 101 would change what the user typed.
 */
export function parseMoneyInput(
  raw: string,
  currency: CurrencyCode,
): number | null {
  const plain = plainAmount(raw)
  if (plain === null) {
    return null
  }
  const value = Number(plain)
  if (!Number.isFinite(value)) {
    return null
  }
  if (currencyFractionDigits(currency) === 0 && !Number.isInteger(value)) {
    return null
  }
  return value
}

const UNREADABLE_MESSAGE = 'Informe um valor numérico válido.'
const NO_CENTS_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'
const TOO_MANY_DECIMALS_MESSAGE = 'Use no máximo duas casas decimais.'
const TOO_LARGE_MESSAGE = 'Valor grande demais.'

/** What a form gets from a typed amount: the value, or the words of its refusal. */
export type MoneyReading = { value: number; error?: never } | { value?: never; error: string }

/**
 * Whether an amount field was left unfilled: nothing, or only spaces. Every form
 * asks this before reading, and decides what an unfilled field means.
 */
export function isBlankAmount(raw: string): boolean {
  return raw.trim() === ''
}

/**
 * The one way a form reads a typed amount, so the same text in the same currency
 * is accepted, refused and explained alike in every money field. Blank (see
 * `isBlankAmount`), zero and sign stay with the form, which knows what its field
 * allows.
 *
 * <p>The text is judged as typed, before it becomes a number: a number drops the
 * digits it cannot hold, and would accept an amount nobody typed.
 */
export function readMoneyInput(raw: string, currency: CurrencyCode): MoneyReading {
  const plain = plainAmount(raw)
  if (plain === null) {
    return { error: UNREADABLE_MESSAGE }
  }
  const [integer, fraction = ''] = plain.replace('-', '').split('.')
  // Trailing zeros say nothing: "0,500" is half a real.
  const decimals = fraction.replace(/0+$/, '')
  if (currencyFractionDigits(currency) === 0 && decimals !== '') {
    return { error: NO_CENTS_MESSAGE }
  }
  if (decimals.length > 2) {
    return { error: TOO_MANY_DECIMALS_MESSAGE }
  }
  // Held exactly only if the number prints back as the digits that were typed.
  const whole = integer.replace(/^0+(?=\d)/, '') || '0'
  const typed = decimals === '' ? whole : `${whole}.${decimals}`
  if (String(Number(typed)) !== typed) {
    return { error: TOO_LARGE_MESSAGE }
  }
  return { value: Number(plain) }
}

/**
 * A stored amount as the text of a money field: the currency's decimals with a
 * comma, no grouping. It never rounds: a value with more decimals than its
 * currency allows (yen 100,50) stays visible, to be refused and corrected. With
 * no known currency the number is written as it is stored.
 */
export function moneyInputText(
  value: number | null | undefined,
  currency: CurrencyCode | null | undefined,
): string {
  if (value === null || value === undefined) {
    return ''
  }
  // Only zeros may be added to the number's own digits: past some size toFixed
  // writes others, which `readMoneyInput` would then refuse.
  const exact = currency
    ? [currencyFractionDigits(currency), 2]
        .map((digits) => value.toFixed(digits))
        .find((text) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text) === String(value))
    : undefined
  return (exact ?? String(value)).replace('.', ',')
}

/**
 * Grouped native totals, as returned by the backend CurrencyTotals record.
 *
 * Homogeneity and base completeness are separate questions on purpose. A user
 * whose ledger is entirely in USD has a real `nativeTotal`; that same total is
 * not an answer denominated in a BRL base currency, so `baseTotal` stays null.
 */
export interface CurrencyTotals {
  baseCurrency: CurrencyCode
  /** Always present, even when nothing can be consolidated. */
  byCurrency: Array<{ amount: number; currency: CurrencyCode }>
  /** True when every contributing amount shares one currency. */
  homogeneous: boolean
  /** That shared currency; null when the set is mixed. */
  homogeneousCurrency: CurrencyCode | null
  /** Addable total in `homogeneousCurrency`; null when the set is mixed. */
  nativeTotal: number | null
  /** True when every contributing amount was already in `baseCurrency`. */
  baseComplete: boolean
  /** Base-denominated total; null when not base-complete. Never converted. */
  baseTotal: number | null
  /** Currencies a future exchange-rate stage would have to convert. */
  unconvertedCurrencies: CurrencyCode[]
  /**
   * The total converted into the base currency, mirroring the backend. Optional
   * because payloads cached in the offline vault (V3) predate exchange rates.
   */
  converted?: ConvertedTotal | null
}

/** The quotation a conversion used, mirroring the backend AppliedRate record. */
export interface AppliedRate {
  from: CurrencyCode
  to: CurrencyCode
  direction: 'DIRECT' | 'INVERSE' | 'CROSS'
  /** Effective rate as a plain decimal string; display only. */
  rate: string
  /** ISO date (yyyy-MM-dd) of the quotation; the oldest leg of a cross rate. */
  rateDate: string
  ageDays: number
  stale: boolean
  actionableBlocked: boolean
  source: 'MANUAL' | 'CSV_IMPORT' | 'MIXED'
}

/** A currency pair without a quotation, mirroring the backend MissingRate record. */
export interface MissingRate {
  from: CurrencyCode
  to: CurrencyCode
  /** ISO date of the first date lacking a rate. */
  fromDate: string
  /** ISO date of the last date lacking a rate. */
  toDate: string
}

/** A base-currency total, or why it is unavailable; mirrors the backend ConvertedTotal. */
export interface ConvertedTotal {
  currency: CurrencyCode
  /** Non-null exactly when `status` is COMPLETE. */
  amount: number | null
  status: 'COMPLETE' | 'PARTIAL' | 'RATE_MISSING'
  appliedRates: AppliedRate[]
  missing: MissingRate[]
}

/**
 * The deterministic zero, mirroring the backend's empty grouping.
 *
 * <p>Used for locally projected rows that have no server-computed consumption
 * yet: zero is zero in any currency, so this states that honestly instead of
 * leaving the shape undefined.
 */
export function emptyTotals(baseCurrency: CurrencyCode): CurrencyTotals {
  return {
    baseCurrency,
    byCurrency: [],
    homogeneous: true,
    homogeneousCurrency: baseCurrency,
    nativeTotal: 0,
    baseComplete: true,
    baseTotal: 0,
    unconvertedCurrencies: [],
  }
}
