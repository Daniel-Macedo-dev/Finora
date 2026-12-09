package com.finora.api.exchangerate;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Collection;
import java.util.EnumMap;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Objects;
import java.util.Optional;
import java.util.TreeMap;

/**
 * An owner's quotations, already loaded and indexed by {@code (from, to)} and
 * date, so {@link CurrencyConverter} can answer "the newest rate on or before D"
 * with no database, no Spring and no clock.
 *
 * <p>The book also knows the owner's base currency, because that is the only
 * currency a cross rate may pass through.
 */
public final class RateBook {

    /**
     * One stored quotation: 1 {@code from} was worth {@code rate} {@code to} on
     * {@code rateDate}.
     */
    public record Quote(CurrencyCode from, CurrencyCode to, LocalDate rateDate,
            BigDecimal rate, RateSource source) {

        public Quote {
            Objects.requireNonNull(from, "from");
            Objects.requireNonNull(to, "to");
            Objects.requireNonNull(rateDate, "rateDate");
            Objects.requireNonNull(rate, "rate");
            Objects.requireNonNull(source, "source");
            if (from == to) {
                throw new IllegalArgumentException("a quotation needs two different currencies");
            }
            if (rate.signum() <= 0) {
                throw new IllegalArgumentException("a quotation rate must be positive");
            }
        }
    }

    private final CurrencyCode baseCurrency;
    private final Map<CurrencyCode, Map<CurrencyCode, NavigableMap<LocalDate, Quote>>> byPair;
    private final int size;

    private RateBook(CurrencyCode baseCurrency,
            Map<CurrencyCode, Map<CurrencyCode, NavigableMap<LocalDate, Quote>>> byPair,
            int size) {
        this.baseCurrency = baseCurrency;
        this.byPair = byPair;
        this.size = size;
    }

    /**
     * @throws IllegalArgumentException if two quotations share a pair and a date
     *     (the ledger's {@code UNIQUE} index makes that impossible for stored data)
     */
    public static RateBook of(CurrencyCode baseCurrency, Collection<Quote> quotes) {
        Objects.requireNonNull(baseCurrency, "baseCurrency");
        Objects.requireNonNull(quotes, "quotes");
        Map<CurrencyCode, Map<CurrencyCode, NavigableMap<LocalDate, Quote>>> byPair =
                new EnumMap<>(CurrencyCode.class);
        for (Quote quote : quotes) {
            Quote previous = byPair
                    .computeIfAbsent(quote.from(), k -> new EnumMap<>(CurrencyCode.class))
                    .computeIfAbsent(quote.to(), k -> new TreeMap<>())
                    .put(quote.rateDate(), quote);
            if (previous != null) {
                throw new IllegalArgumentException(
                        "duplicate quotation for %s→%s on %s"
                                .formatted(quote.from(), quote.to(), quote.rateDate()));
            }
        }
        return new RateBook(baseCurrency, byPair, quotes.size());
    }

    public static RateBook empty(CurrencyCode baseCurrency) {
        return of(baseCurrency, java.util.List.of());
    }

    public CurrencyCode baseCurrency() {
        return baseCurrency;
    }

    /** Number of quotations held. */
    public int size() {
        return size;
    }

    /**
     * The quotation of the pair with the largest {@code rateDate <= asOf}. A
     * later one is never returned, even when it is the only one.
     */
    public Optional<Quote> latestOnOrBefore(CurrencyCode from, CurrencyCode to, LocalDate asOf) {
        Map<CurrencyCode, NavigableMap<LocalDate, Quote>> fromRow = byPair.get(from);
        if (fromRow == null) {
            return Optional.empty();
        }
        NavigableMap<LocalDate, Quote> dated = fromRow.get(to);
        if (dated == null) {
            return Optional.empty();
        }
        return Optional.ofNullable(dated.floorEntry(asOf)).map(Map.Entry::getValue);
    }
}
