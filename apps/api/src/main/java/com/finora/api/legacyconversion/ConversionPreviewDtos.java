package com.finora.api.legacyconversion;

import com.finora.api.creditcard.invoice.InvoiceStatus;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

/**
 * Deterministic conversion preview: everything the user must see before
 * confirming — the exact installment schedule, invoice months and dates, the
 * card-limit effect, the monthly expense redistribution and the cash-flow
 * explanation. A preview never persists anything.
 */
public final class ConversionPreviewDtos {

    private ConversionPreviewDtos() {
    }

    /** Immutable summary of the source transaction (the future audit record). */
    public record PreviewSource(
            Long transactionId,
            String description,
            BigDecimal amount,
            LocalDate date,
            LegacyConversionDtos.CategorySummary category,
            String accountName,
            boolean affectsAccountBalance) {
    }

    /** {@code currency} is the card's own (immutable) currency, which may differ from the source's. */
    public record PreviewCard(
            Long cardId,
            String name,
            int closingDay,
            int dueDay,
            boolean archived,
            String currency) {
    }

    /** One projected installment with the invoice cycle it lands on. */
    public record PreviewInstallment(
            int sequenceNumber,
            int totalInstallments,
            BigDecimal amount,
            YearMonth invoiceMonth,
            LocalDate closingDate,
            LocalDate dueDate,
            boolean invoiceExists,
            InvoiceStatus invoiceStatus,
            BigDecimal invoiceAmountPaid) {
    }

    /**
     * The card's limit figures. {@code creditLimit}, {@code availableBefore} and
     * {@code availableAfter} are denominated in {@code currency}, the
     * <em>card's</em> currency (repeated here like {@code CardLimitResponse}
     * does), which is not necessarily the source's.
     *
     * <p>{@code availableAfter} is null — and {@code sufficient} false — when
     * the source and the card differ in currency: Finora has no exchange rates,
     * so the source amount is never subtracted from the limit.
     */
    public record PreviewLimit(
            BigDecimal creditLimit,
            BigDecimal availableBefore,
            BigDecimal availableAfter,
            boolean sufficient,
            String currency) {
    }

    /**
     * Expense recognition moving between months: the source month loses the
     * historical amount and each invoice month gains its installment. Budgets
     * of the source's category shift by exactly these deltas.
     */
    public record MonthlyExpenseShift(YearMonth month, BigDecimal delta) {
    }

    /** A structured, machine-readable message. Blockers prevent conversion. */
    public record PreviewMessage(String code, String message) {
    }

    /** How the conversion changes cash and the forecast, spelled out. */
    public record CashFlowExplanation(
            boolean sourceAffectsAccountBalance,
            boolean removesSourceCashEffect,
            boolean invoicePaymentAccountAssigned,
            String explanation) {
    }

    /**
     * {@code currency} is the <em>source</em> transaction's currency (ISO
     * code). It denominates the source amounts: {@code source.amount},
     * {@code totalAmount}, the installment schedule and the monthly expense
     * shift. The card-side figures — {@code limit} and the existing-invoice
     * data of the schedule ({@code invoiceAmountPaid}) — are in the card's
     * currency, stated by {@code limit.currency} and {@code card.currency}.
     * When the two currencies differ the preview is blocked
     * ({@code LEGACY_CONVERSION_CURRENCY_MISMATCH}) and nothing is computed
     * across them.
     */
    public record ConversionPreviewResponse(
            PreviewSource source,
            PreviewCard card,
            String currency,
            BigDecimal totalAmount,
            int installmentCount,
            YearMonth firstInvoiceMonth,
            List<PreviewInstallment> installments,
            PreviewLimit limit,
            List<MonthlyExpenseShift> monthlyExpenseShift,
            CashFlowExplanation cashFlow,
            String forecastExplanation,
            List<PreviewMessage> warnings,
            List<PreviewMessage> blockers,
            boolean convertible) {
    }
}
