/**
 * Contracts mirroring the legacy-conversion API DTOs. The backend preview is
 * the single source of truth for every financial number shown in the flow —
 * nothing here recomputes installments, limits or budget effects.
 */

import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { InvoiceStatus } from '../credit-cards/types'

/** Presentation state of one legacy-credit row in the conversion inventory. */
export type ConversionInventoryState = 'ELIGIBLE' | 'CONVERTED' | 'REVERSED' | 'BLOCKED'

/** Lifecycle of a persisted conversion. */
export type ConversionStatus = 'ACTIVE' | 'REVERSED'

export type BatchItemStatus = 'SUCCESS' | 'ALREADY_CONVERTED' | 'FAILED' | 'SKIPPED'

export interface CategorySummary {
  id: number
  name: string
}

/** One legacy-credit transaction in the inventory, with its conversion state. */
export interface ConversionInventoryItem {
  transactionId: number
  description: string
  amount: number
  /** The source transaction's own currency: `amount` is denominated in it. */
  currency: CurrencyCode
  date: string
  category: CategorySummary
  accountName: string | null
  state: ConversionInventoryState
  stateReasonCode: string | null
  stateMessage: string | null
  conversionId: number | null
  generatedCardPurchaseId: number | null
  cardId: number | null
}

export interface ConversionInventorySummary {
  eligibleCount: number
  convertedCount: number
  reversedCount: number
  /**
   * Plain sum of the pending amounts, kept by the API only for old clients: it
   * adds numbers of different currencies together. Never display it.
   */
  pendingAmount: number
  /**
   * The figure to display: the same pending set grouped by currency. Optional
   * because a cached or older payload may not carry it; the page then shows no
   * pending figure rather than guess a currency.
   */
  pendingTotals?: CurrencyTotals
}

export interface ConversionInventoryResponse {
  summary: ConversionInventorySummary
  page: {
    content: ConversionInventoryItem[]
    page: number
    size: number
    totalElements: number
    totalPages: number
  }
}

/** Full conversion record with its current reversal eligibility. */
export interface Conversion {
  id: number
  sourceTransactionId: number
  sourceDescription: string
  amount: number
  /** The source transaction's currency, which a conversion guarantees is the card's too. */
  currency: CurrencyCode
  originalTransactionDate: string
  cardPurchaseId: number
  cardId: number
  cardName: string
  effectivePurchaseDate: string
  installmentCount: number
  firstInvoiceMonth: string
  status: ConversionStatus
  convertedAt: string
  reversedAt: string | null
  reversalReason: string | null
  reversible: boolean
  reversalBlockedCode: string | null
  reversalBlockedMessage: string | null
}

/* ---------- preview ---------- */

export interface PreviewSource {
  transactionId: number
  description: string
  amount: number
  date: string
  category: CategorySummary
  accountName: string | null
  affectsAccountBalance: boolean
}

export interface PreviewCard {
  cardId: number
  name: string
  closingDay: number
  dueDay: number
  archived: boolean
  /** The card's own immutable currency; may differ from the source's. */
  currency: CurrencyCode
}

/** One projected installment with the invoice cycle it lands on. */
export interface PreviewInstallment {
  sequenceNumber: number
  totalInstallments: number
  amount: number
  invoiceMonth: string
  closingDate: string
  dueDate: string
  invoiceExists: boolean
  invoiceStatus: InvoiceStatus | null
  invoiceAmountPaid: number | null
}

/** The card's limit figures, all denominated in `currency` (the card's). */
export interface PreviewLimit {
  creditLimit: number
  availableBefore: number
  /**
   * Null (with `sufficient` false) when the source and the card differ in
   * currency: without exchange rates the source amount is never subtracted from
   * the limit.
   */
  availableAfter: number | null
  sufficient: boolean
  currency: CurrencyCode
}

/** Expense recognition moving between months (negative leaves, positive enters). */
export interface MonthlyExpenseShift {
  month: string
  delta: number
}

/** A structured, machine-readable message. Blockers prevent conversion. */
export interface PreviewMessage {
  code: string
  message: string
}

export interface CashFlowExplanation {
  sourceAffectsAccountBalance: boolean
  removesSourceCashEffect: boolean
  invoicePaymentAccountAssigned: boolean
  explanation: string
}

export interface ConversionPreview {
  source: PreviewSource
  card: PreviewCard
  /**
   * The SOURCE currency: it denominates `totalAmount`, the installments and the
   * monthly expense shift. The limit figures are in `limit.currency`.
   */
  currency: CurrencyCode
  totalAmount: number
  installmentCount: number
  firstInvoiceMonth: string
  installments: PreviewInstallment[]
  limit: PreviewLimit
  monthlyExpenseShift: MonthlyExpenseShift[]
  cashFlow: CashFlowExplanation
  forecastExplanation: string
  warnings: PreviewMessage[]
  blockers: PreviewMessage[]
  convertible: boolean
}

/* ---------- requests ---------- */

export interface PreviewRequest {
  transactionId: number
  cardId: number
  effectivePurchaseDate: string
  installmentCount: number
  /** Omitted while exploring; the backend computes and returns it. */
  firstInvoiceMonth?: string
}

/** Confirmation of one conversion; the first invoice must be explicit. */
export interface ConvertRequest {
  transactionId: number
  cardId: number
  effectivePurchaseDate: string
  installmentCount: number
  firstInvoiceMonth: string
}

export interface BatchConvertRequest {
  items: ConvertRequest[]
}

export interface BatchItemResult {
  transactionId: number
  status: BatchItemStatus
  conversionId: number | null
  generatedCardPurchaseId: number | null
  errorCode: string | null
  message: string | null
}

export interface BatchConversionResponse {
  total: number
  succeeded: number
  alreadyConverted: number
  failed: number
  skipped: number
  results: BatchItemResult[]
}

export interface InventoryFilters {
  month?: string
  from?: string
  to?: string
  categoryId?: number
  minAmount?: number
  maxAmount?: number
  state?: ConversionInventoryState
  page: number
}

/** Sources the user may convert now: eligible or reversed-and-restorable. */
export function isConvertible(item: ConversionInventoryItem): boolean {
  return item.state === 'ELIGIBLE' || item.state === 'REVERSED'
}

/** What a record that can no longer be converted says when it carries no reason. */
export const NOT_CONVERTIBLE_MESSAGE = 'Esta transação não pode mais ser convertida.'

/** Backend maximum accepted by POST /legacy-conversions/batch. */
export const MAX_BATCH_SIZE = 50

/* ---------- labels ---------- */

export const INVENTORY_STATE_LABELS: Record<ConversionInventoryState, string> = {
  ELIGIBLE: 'Elegível',
  CONVERTED: 'Convertida',
  REVERSED: 'Estornada',
  BLOCKED: 'Bloqueada',
}

export const CONVERSION_STATUS_LABELS: Record<ConversionStatus, string> = {
  ACTIVE: 'Ativa',
  REVERSED: 'Estornada',
}

export const BATCH_ITEM_STATUS_LABELS: Record<BatchItemStatus, string> = {
  SUCCESS: 'Convertida',
  ALREADY_CONVERTED: 'Já convertida',
  FAILED: 'Falhou',
  SKIPPED: 'Ignorada (repetida)',
}
