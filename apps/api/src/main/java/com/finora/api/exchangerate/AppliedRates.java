package com.finora.api.exchangerate;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.CurrencyCode;
import java.time.LocalDate;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The one place that decides how the quotations applied by a conversion are
 * listed: one {@link AppliedRate} per {@code (from, to, rateDate)}.
 *
 * <p>When the same quotation served several days, the use with the greatest
 * {@link AppliedRate#ageDays()} is kept, so a stale or withheld flag is never
 * hidden by a fresher use of the same rate. On a tie the entry already kept
 * stays. Slices that total converted amounts use this instead of a private copy.
 */
public final class AppliedRates {

    private AppliedRates() {
    }

    /** The identity of a quotation, whatever day it was read on. */
    public record RateKey(CurrencyCode from, CurrencyCode to, LocalDate rateDate) {

        public static RateKey of(AppliedRate rate) {
            return new RateKey(rate.from(), rate.to(), rate.rateDate());
        }
    }

    /**
     * Adds {@code rate} to {@code applied}, keeping the greatest age for its
     * quotation. A null rate (nothing was applied) is ignored.
     */
    public static void keepOldest(Map<RateKey, AppliedRate> applied, AppliedRate rate) {
        if (rate == null) {
            return;
        }
        applied.merge(RateKey.of(rate), rate,
                (kept, other) -> other.ageDays() > kept.ageDays() ? other : kept);
    }

    /** The union of several lists of rates, under the same rule, in first-seen order. */
    public static List<AppliedRate> merge(Collection<? extends Collection<AppliedRate>> lists) {
        Map<RateKey, AppliedRate> merged = new LinkedHashMap<>();
        for (Collection<AppliedRate> list : lists) {
            for (AppliedRate rate : list) {
                keepOldest(merged, rate);
            }
        }
        return List.copyOf(merged.values());
    }
}
