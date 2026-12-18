package com.finora.api.report;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MissingRate;
import com.finora.api.exchangerate.AppliedRates;
import com.finora.api.exchangerate.ConvertedAmounts;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Collection;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Adds up converted totals that were each rounded already: the category of
 * several currencies, and the year of twelve months (design 5.5). Nothing is
 * converted again, so the sum of the parts is what the reader sees.
 *
 * <p>The amount exists only when every part has one. The status is derived from
 * the union of what converted and what is missing ({@link ConvertedTotal#of}),
 * the same way the dashboard derives the status of a difference: that is "the
 * worst status" under the type's own invariant, because a sum that carries the
 * quotations of one part cannot be labelled RATE_MISSING.
 *
 * <p>Applied quotations are listed through {@link AppliedRates}, which keeps the
 * oldest use of each, so a stale flag is never hidden by a fresher day.
 */
final class ConvertedSums {

    private ConvertedSums() {
    }

    static ConvertedTotal sum(CurrencyCode base, Collection<ConvertedTotal> parts) {
        BigDecimal sum = BigDecimal.ZERO;
        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, LocalDate[]> missing = new EnumMap<>(CurrencyCode.class);
        for (ConvertedTotal part : parts) {
            if (part.amount() != null) {
                sum = sum.add(part.amount());
            }
            part.appliedRates().forEach(rate -> AppliedRates.keepOldest(applied, rate));
            for (MissingRate gap : part.missing()) {
                missing.merge(gap.from(), new LocalDate[] {gap.fromDate(), gap.toDate()},
                        (known, added) -> new LocalDate[] {
                                known[0].isBefore(added[0]) ? known[0] : added[0],
                                known[1].isAfter(added[1]) ? known[1] : added[1]});
            }
        }
        List<MissingRate> gaps = missing.entrySet().stream()
                .map(entry -> new MissingRate(entry.getKey(), base,
                        entry.getValue()[0], entry.getValue()[1]))
                .toList();
        return ConvertedTotal.of(base, ConvertedAmounts.round(sum, base),
                List.copyOf(applied.values()), gaps);
    }
}
