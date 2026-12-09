package com.finora.api.exchangerate;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.RateBook.Quote;
import java.time.LocalDate;
import java.util.Collection;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Loads an owner's quotations into a {@link RateBook} with one query, so a
 * consumer converts many amounts without one query per amount.
 *
 * <p>The owner's {@code userId} is always an argument supplied by the caller
 * (from {@code CurrentUserProvider}, never from input), and every repository
 * method it calls is owner-scoped. The owner's base currency is always part of
 * the loaded set, because a cross rate passes through it.
 *
 * <p>There is no age cut-off: an old quotation is loaded and the converter marks
 * it stale. Loading never writes anything.
 */
@Component
@Transactional(readOnly = true)
public class RateBookLoader {

    private final ExchangeRateRepository repository;

    public RateBookLoader(ExchangeRateRepository repository) {
        this.repository = repository;
    }

    /**
     * Quotations valid on a single date: for each pair, the newest one on or
     * before {@code asOf} (at most one row per ordered pair, 56 in all). The
     * cheapest load, used for snapshots and one-off conversions.
     */
    public RateBook loadAsOf(Long userId, CurrencyCode baseCurrency,
            Collection<CurrencyCode> currencies, LocalDate asOf) {
        return loadWindow(userId, baseCurrency, currencies, asOf, asOf);
    }

    /**
     * Quotations a period of dated flows needs: for each pair, the newest one on
     * or before {@code minDate} plus every one up to {@code maxDate}, so every
     * date of the period resolves to its own "newest on or before".
     */
    public RateBook loadWindow(Long userId, CurrencyCode baseCurrency,
            Collection<CurrencyCode> currencies, LocalDate minDate, LocalDate maxDate) {
        if (maxDate.isBefore(minDate)) {
            throw new IllegalArgumentException("maxDate must not precede minDate");
        }
        Set<CurrencyCode> set = withBase(baseCurrency, currencies);
        return toBook(baseCurrency,
                repository.findRateWindow(userId, set, minDate, maxDate));
    }

    /**
     * The owner's whole history up to {@code asOf}. Prefer {@link #loadWindow}
     * for a period of flows: this one grows with the ledger.
     */
    public RateBook loadUpTo(Long userId, CurrencyCode baseCurrency,
            Collection<CurrencyCode> currencies, LocalDate asOf) {
        Set<CurrencyCode> set = withBase(baseCurrency, currencies);
        return toBook(baseCurrency, repository.findRateBook(userId, set, asOf));
    }

    /** Never empty (the repository methods must not receive an empty collection). */
    private static Set<CurrencyCode> withBase(CurrencyCode baseCurrency,
            Collection<CurrencyCode> currencies) {
        Set<CurrencyCode> set = EnumSet.of(baseCurrency);
        set.addAll(currencies);
        return set;
    }

    private static RateBook toBook(CurrencyCode baseCurrency, List<ExchangeRate> rows) {
        List<Quote> quotes = rows.stream()
                .map(row -> new Quote(row.getFromCurrency(), row.getToCurrency(),
                        row.getRateDate(), row.getRate(), row.getSource()))
                .toList();
        return RateBook.of(baseCurrency, quotes);
    }
}
