package com.finora.api.common.money;

import java.math.BigDecimal;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;

/**
 * A total expressed in the owner's base currency after conversion, or an honest
 * statement of why it could not be.
 *
 * <p>This is the one and only shape of "converted" (design D-23). It lives in
 * the {@link CurrencyTotals} of the field it converts and never in a sibling
 * field. Its invariant is the point of the type: {@code amount} is non-null
 * <em>exactly</em> when {@code status} is {@link Status#COMPLETE}, so a converted
 * subset can never pass for a total.
 *
 * @param currency always the base currency
 * @param amount the converted total, or null whenever {@code status != COMPLETE}
 * @param status whether every group was resolved
 * @param appliedRates the quotations used, ordered by {@code (from, rateDate)}
 * @param missing the pairs without a quotation; empty when {@code COMPLETE}
 */
public record ConvertedTotal(
        CurrencyCode currency,
        BigDecimal amount,
        Status status,
        List<AppliedRate> appliedRates,
        List<MissingRate> missing) {

    /**
     * Disjoint, deterministic outcomes:
     * <ul>
     *   <li>{@code COMPLETE}: every group resolved (converted or already in base);
     *   <li>{@code PARTIAL}: at least one foreign group converted and at least
     *       one without a quotation;
     *   <li>{@code RATE_MISSING}: no foreign group converted and at least one
     *       without a quotation.
     * </ul>
     */
    public enum Status {
        COMPLETE,
        PARTIAL,
        RATE_MISSING
    }

    private static final Comparator<AppliedRate> BY_FROM_THEN_DATE = Comparator
            .comparing((AppliedRate rate) -> rate.from())
            .thenComparing(AppliedRate::rateDate)
            .thenComparing(rate -> rate.to());

    public ConvertedTotal {
        Objects.requireNonNull(currency, "currency");
        Objects.requireNonNull(status, "status");
        appliedRates = appliedRates == null
                ? List.of()
                : appliedRates.stream().sorted(BY_FROM_THEN_DATE).toList();
        missing = missing == null ? List.of() : List.copyOf(missing);
        if ((status == Status.COMPLETE) != (amount != null)) {
            throw new IllegalArgumentException(
                    "amount must be present exactly when status is COMPLETE");
        }
        if ((status == Status.COMPLETE) != missing.isEmpty()) {
            throw new IllegalArgumentException(
                    "missing must be empty exactly when status is COMPLETE");
        }
        if (status == Status.PARTIAL && appliedRates.isEmpty()) {
            throw new IllegalArgumentException(
                    "PARTIAL needs the applied rates of the groups that converted");
        }
        if (status == Status.RATE_MISSING && !appliedRates.isEmpty()) {
            throw new IllegalArgumentException(
                    "RATE_MISSING converted nothing, so appliedRates must be empty");
        }
    }

    /**
     * Builds the total from what a consumer gathered, deriving the status so it
     * is decided in one place.
     *
     * @param sum the sum of the rounded groups; discarded unless nothing is missing
     * @param appliedRates the quotations used by the groups that did convert
     *     (same-currency groups use none)
     * @param missing the pairs that had no quotation
     */
    public static ConvertedTotal of(CurrencyCode currency, BigDecimal sum,
            List<AppliedRate> appliedRates, List<MissingRate> missing) {
        List<MissingRate> gaps = missing == null ? List.of() : missing;
        if (gaps.isEmpty()) {
            return new ConvertedTotal(currency, Objects.requireNonNull(sum, "sum"),
                    Status.COMPLETE, appliedRates, gaps);
        }
        boolean anyConverted = appliedRates != null && !appliedRates.isEmpty();
        return new ConvertedTotal(currency, null,
                anyConverted ? Status.PARTIAL : Status.RATE_MISSING, appliedRates, gaps);
    }
}
