package com.finora.api.report;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.ConvertedTotal.Status;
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
 * <p>The one aggregation rule of the report: the sum carries the <em>worst</em>
 * status of its parts (RATE_MISSING, then PARTIAL, then COMPLETE) and has an
 * amount only when every part is COMPLETE. A gap in one month is never hidden by
 * the months that converted. Under {@link ConvertedTotal}'s invariant a
 * RATE_MISSING sum lists no applied quotation, while a PARTIAL one lists those
 * of the parts that converted. The missing pairs of all parts are merged.
 *
 * <p>Applied quotations are listed through {@link AppliedRates}, which keeps the
 * oldest use of each, so a stale flag is never hidden by a fresher day.
 */
final class ConvertedSums {

    private ConvertedSums() {
    }

    static ConvertedTotal sum(CurrencyCode base, Collection<ConvertedTotal> parts) {
        BigDecimal sum = BigDecimal.ZERO;
        Status worst = Status.COMPLETE;
        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, LocalDate[]> missing = new EnumMap<>(CurrencyCode.class);
        for (ConvertedTotal part : parts) {
            if (part.status().compareTo(worst) > 0) {
                worst = part.status();
            }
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
        if (worst == Status.COMPLETE) {
            return new ConvertedTotal(base, ConvertedAmounts.round(sum, base),
                    Status.COMPLETE, List.copyOf(applied.values()), List.of());
        }
        List<MissingRate> gaps = missing.entrySet().stream()
                .map(entry -> new MissingRate(entry.getKey(), base,
                        entry.getValue()[0], entry.getValue()[1]))
                .toList();
        List<AppliedRate> used = worst == Status.RATE_MISSING
                ? List.of() : List.copyOf(applied.values());
        return new ConvertedTotal(base, null, worst, used, gaps);
    }
}
