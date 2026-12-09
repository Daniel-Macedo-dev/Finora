package com.finora.api.financialcontext;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MissingRate;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.CurrencyConverter;
import com.finora.api.exchangerate.RateBook;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Converts dated groups of amounts into the base currency and keeps the
 * bookkeeping a {@link ConvertedTotal} needs: which quotations were used and
 * which pairs had none.
 *
 * <p>The rule is the design's (5.2, item 8): each {@code (date, currency)} group
 * is converted on its own date and rounded once by the converter, and the
 * rounded groups are summed. Nothing here writes anything: the result is a
 * reading over data that stays in its original currency.
 */
public final class GroupConversion {

    private GroupConversion() {
    }

    /** One amount in its own currency, to be converted on {@code date}. */
    public record Group(BigDecimal amount, CurrencyCode currency, LocalDate date) {

        public Group {
            Objects.requireNonNull(amount, "amount");
            Objects.requireNonNull(currency, "currency");
            Objects.requireNonNull(date, "date");
        }
    }

    /**
     * The outcome of converting a set of groups.
     *
     * @param amount the sum of the rounded groups; meaningful only when
     *     {@code missing} is empty
     */
    public record Sum(CurrencyCode base, BigDecimal amount, List<AppliedRate> appliedRates,
            List<MissingRate> missing) {

        public boolean complete() {
            return missing.isEmpty();
        }

        /** The sum as a {@link ConvertedTotal} (amount null unless complete). */
        public ConvertedTotal total() {
            return ConvertedTotal.of(base, amount, appliedRates, missing);
        }

        /**
         * The same bookkeeping around a different amount, for derived figures
         * (an average) whose completeness is exactly the sum's.
         */
        public ConvertedTotal totalOf(BigDecimal derived) {
            return ConvertedTotal.of(base, derived, appliedRates, missing);
        }
    }

    /**
     * Converts every group into {@code base} on its own date.
     *
     * <p>A foreign group of exactly zero converts to zero under any rate, so it
     * neither needs nor reports a quotation. A group already in the base
     * currency is added as it is.
     */
    public static Sum convert(CurrencyConverter converter, RateBook book, CurrencyCode base,
            Collection<Group> groups) {
        BigDecimal sum = BigDecimal.ZERO;
        Map<List<Object>, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, LocalDate[]> missing = new EnumMap<>(CurrencyCode.class);
        for (Group group : groups) {
            if (group.currency() == base) {
                sum = sum.add(group.amount());
                continue;
            }
            if (group.amount().signum() == 0) {
                continue;
            }
            switch (converter.convert(book, group.amount(), group.currency(), base,
                    group.date())) {
                case Converted converted -> {
                    sum = sum.add(converted.amount());
                    keepOldest(applied, converted.rate());
                }
                case RateMissing gap -> missing.merge(group.currency(),
                        new LocalDate[] {gap.asOf(), gap.asOf()},
                        (known, next) -> new LocalDate[] {
                                min(known[0], next[0]), max(known[1], next[1])});
            }
        }
        List<MissingRate> gaps = new ArrayList<>(missing.size());
        missing.forEach((currency, range) ->
                gaps.add(new MissingRate(currency, base, range[0], range[1])));
        // The groups were already rounded to the base's own places by the
        // converter, so only the scale is aligned here (a yen stays "2833").
        return new Sum(base, round(sum, base), List.copyOf(applied.values()),
                List.copyOf(gaps));
    }

    /**
     * Rounds to the fraction digits the currency really has, with no trailing
     * zeros added back: 2833 yen is "2833", never "2833.00" (the same rule as the
     * budget and dashboard totals).
     */
    public static BigDecimal round(BigDecimal value, CurrencyCode currency) {
        return value.setScale(currency.getFractionDigits(), MoneyRules.ROUNDING);
    }

    /**
     * The union of several lists of rates, one entry per {@code (from, to,
     * rateDate)}. When the same quotation served several dates, the oldest use is
     * kept, so a withheld flag is never hidden by a fresher use of the same rate.
     */
    public static List<AppliedRate> mergeApplied(Collection<? extends Collection<AppliedRate>> lists) {
        Map<List<Object>, AppliedRate> merged = new LinkedHashMap<>();
        for (Collection<AppliedRate> list : lists) {
            for (AppliedRate rate : list) {
                keepOldest(merged, rate);
            }
        }
        return List.copyOf(merged.values());
    }

    /** One entry per quotation; on a repeat, the use with the greater age wins. */
    private static void keepOldest(Map<List<Object>, AppliedRate> applied, AppliedRate rate) {
        if (rate == null) {
            return;
        }
        applied.merge(keyOf(rate), rate,
                (known, added) -> known.ageDays() >= added.ageDays() ? known : added);
    }

    /** The union of several lists of gaps, widening the dates of the same pair. */
    public static List<MissingRate> mergeMissing(Collection<? extends Collection<MissingRate>> lists) {
        Map<List<CurrencyCode>, MissingRate> merged = new LinkedHashMap<>();
        for (Collection<MissingRate> list : lists) {
            for (MissingRate gap : list) {
                merged.merge(List.of(gap.from(), gap.to()), gap,
                        (known, next) -> new MissingRate(known.from(), known.to(),
                                min(known.fromDate(), next.fromDate()),
                                max(known.toDate(), next.toDate())));
            }
        }
        return List.copyOf(merged.values());
    }

    private static List<Object> keyOf(AppliedRate rate) {
        return List.of(rate.from(), rate.to(), rate.rateDate());
    }

    private static LocalDate min(LocalDate a, LocalDate b) {
        return a.isBefore(b) ? a : b;
    }

    private static LocalDate max(LocalDate a, LocalDate b) {
        return a.isAfter(b) ? a : b;
    }
}
