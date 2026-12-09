package com.finora.api.dashboard;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.MissingRate;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.exchangerate.ConversionResult;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.CurrencyConverter;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.exchangerate.RateBookLoader;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.stereotype.Component;

/**
 * Turns groups of native amounts into a {@link ConvertedTotal} (design 5.2).
 *
 * <p>The rule is the same for every total: each {@code (date, currency)} group is
 * converted on its own date and rounded once, and the rounded groups are added.
 * A group in the base currency needs no rate. A group with no quotation is
 * recorded as missing and the whole total then carries no amount: a subset that
 * did convert never passes for the total.
 *
 * <p>A group whose amount is exactly zero is skipped: zero converts to zero under
 * any rate, so it can neither need a quotation nor change the sum (the same
 * reasoning as {@link CurrencyTotals#ofSnapshots}).
 *
 * <p>Nothing here writes anything: converted values are computed for a response
 * and discarded.
 */
@Component
public class TotalsConverter {

    private static final Comparator<DatedAmount> BY_DATE_THEN_CURRENCY = Comparator
            .comparing(DatedAmount::date)
            .thenComparing(DatedAmount::currency);

    private final CurrencyConverter converter;
    private final RateBookLoader loader;

    public TotalsConverter(CurrencyConverter converter, RateBookLoader loader) {
        this.converter = converter;
        this.loader = loader;
    }

    /**
     * The owner's quotations for one date (a snapshot). Loads nothing, and
     * touches no table, when every currency involved is the base currency.
     */
    public RateBook bookAsOf(Long userId, CurrencyCode base,
            Collection<CurrencyCode> currencies, LocalDate asOf) {
        return bookForPeriod(userId, base, currencies, asOf, asOf);
    }

    /** The owner's quotations for a period of dated flows, in one query. */
    public RateBook bookForPeriod(Long userId, CurrencyCode base,
            Collection<CurrencyCode> currencies, LocalDate minDate, LocalDate maxDate) {
        boolean anyForeign = currencies.stream().anyMatch(currency -> currency != base);
        if (!anyForeign) {
            return RateBook.empty(base);
        }
        return loader.loadWindow(userId, base, currencies, minDate, maxDate);
    }

    /** Converts a point-in-time total: every currency of it on {@code asOf}. */
    public ConvertedTotal ofSnapshot(RateBook book, CurrencyTotals totals, LocalDate asOf) {
        CurrencyCode base = CurrencyCode.valueOf(totals.baseCurrency());
        List<DatedAmount> groups = totals.byCurrency().stream()
                .map(entry -> new DatedAmount(asOf, CurrencyCode.valueOf(entry.currency()),
                        entry.amount()))
                .toList();
        return ofDated(book, base, groups);
    }

    /** Converts dated flows: one rounding per {@code (date, currency)} group. */
    public ConvertedTotal ofDated(RateBook book, CurrencyCode base,
            Collection<DatedAmount> amounts) {
        Map<DatedAmount, BigDecimal> merged = new TreeMap<>(BY_DATE_THEN_CURRENCY);
        for (DatedAmount amount : amounts) {
            merged.merge(new DatedAmount(amount.date(), amount.currency(), BigDecimal.ZERO),
                    amount.amount(), BigDecimal::add);
        }

        BigDecimal sum = BigDecimal.ZERO;
        Map<RateKey, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, LocalDate[]> missing = new EnumMap<>(CurrencyCode.class);
        for (Map.Entry<DatedAmount, BigDecimal> group : merged.entrySet()) {
            LocalDate date = group.getKey().date();
            CurrencyCode currency = group.getKey().currency();
            BigDecimal amount = group.getValue();
            if (amount.signum() == 0) {
                continue;
            }
            if (currency == base) {
                sum = sum.add(amount);
                continue;
            }
            ConversionResult result = converter.convert(book, amount, currency, base, date);
            switch (result) {
                case Converted converted -> {
                    sum = sum.add(converted.amount());
                    keepOldest(applied, converted.rate());
                }
                case RateMissing gap -> missing.merge(gap.from(),
                        new LocalDate[] {gap.asOf(), gap.asOf()},
                        (known, added) -> new LocalDate[] {
                                known[0].isBefore(added[0]) ? known[0] : added[0],
                                known[1].isAfter(added[1]) ? known[1] : added[1]});
            }
        }

        List<MissingRate> gaps = missing.entrySet().stream()
                .map(entry -> new MissingRate(entry.getKey(), base,
                        entry.getValue()[0], entry.getValue()[1]))
                .toList();
        // The groups were rounded to the base's own places by the converter, so
        // only the scale is aligned here: normalizing again would widen a yen to
        // "2833.00" (the same rule as the budget totals).
        return ConvertedTotal.of(base,
                sum.setScale(base.getFractionDigits(), MoneyRules.ROUNDING),
                List.copyOf(applied.values()), gaps);
    }

    /**
     * {@code minuend − subtrahend}, the way the month result is derived (5.2, item
     * 4): the difference of two already rounded totals, never a conversion of the
     * net.
     *
     * <p>Without both amounts there is no difference. The status is then derived,
     * as everywhere, from the union of what is known and what is missing
     * ({@link ConvertedTotal#of}): PARTIAL when some quotation was applied on
     * either side, RATE_MISSING when none was. Picking the "worse" of the two
     * statuses instead would label a result that carries the other side's
     * quotations RATE_MISSING, which the type refuses. Under disjoint statuses
     * the two rules agree except exactly there.
     */
    public ConvertedTotal difference(CurrencyCode base, ConvertedTotal minuend,
            ConvertedTotal subtrahend) {
        Map<RateKey, AppliedRate> applied = new LinkedHashMap<>();
        minuend.appliedRates().forEach(rate -> keepOldest(applied, rate));
        subtrahend.appliedRates().forEach(rate -> keepOldest(applied, rate));

        Map<CurrencyCode, LocalDate[]> missing = new EnumMap<>(CurrencyCode.class);
        for (List<MissingRate> side : List.of(minuend.missing(), subtrahend.missing())) {
            for (MissingRate gap : side) {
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
        BigDecimal amount = minuend.amount() != null && subtrahend.amount() != null
                ? minuend.amount().subtract(subtrahend.amount())
                : null;
        return ConvertedTotal.of(base, amount, List.copyOf(applied.values()), gaps);
    }

    /**
     * One entry per quotation actually used. When the same quotation served
     * several dates, the oldest use is kept, so a stale flag is never hidden by a
     * fresher use of the same rate.
     */
    private static void keepOldest(Map<RateKey, AppliedRate> applied, AppliedRate rate) {
        if (rate == null) {
            return;
        }
        applied.merge(new RateKey(rate.from(), rate.to(), rate.rateDate()), rate,
                (known, added) -> known.ageDays() >= added.ageDays() ? known : added);
    }

    private record RateKey(CurrencyCode from, CurrencyCode to, LocalDate rateDate) {
    }
}
