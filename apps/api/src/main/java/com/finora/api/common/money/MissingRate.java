package com.finora.api.common.money;

import java.time.LocalDate;
import java.util.Objects;

/**
 * A currency pair that could not be converted because the owner has no
 * applicable quotation, over the dates that needed one.
 *
 * <p>A single conversion has {@code fromDate == toDate} (its {@code asOf});
 * an aggregate that converts many dated groups reports the first and last date
 * that lacked a rate.
 *
 * @param from the currency that could not be converted
 * @param to the currency it was to be converted into
 * @param fromDate first date without an applicable rate
 * @param toDate last date without an applicable rate
 */
public record MissingRate(CurrencyCode from, CurrencyCode to, LocalDate fromDate,
        LocalDate toDate) {

    public MissingRate {
        Objects.requireNonNull(from, "from");
        Objects.requireNonNull(to, "to");
        Objects.requireNonNull(fromDate, "fromDate");
        Objects.requireNonNull(toDate, "toDate");
        if (toDate.isBefore(fromDate)) {
            throw new IllegalArgumentException("toDate must not precede fromDate");
        }
    }

    /** The common case: one conversion on one date. */
    public static MissingRate on(CurrencyCode from, CurrencyCode to, LocalDate asOf) {
        return new MissingRate(from, to, asOf, asOf);
    }
}
