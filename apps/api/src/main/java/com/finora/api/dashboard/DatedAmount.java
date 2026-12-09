package com.finora.api.dashboard;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Objects;

/**
 * An amount in one currency together with the date its conversion is anchored
 * on: the day of a transaction, {@code min(end of the invoice month, today)} for a
 * card charge, or today for a snapshot. It is the unit {@link TotalsConverter}
 * converts, one rounding per {@code (date, currency)} group.
 */
public record DatedAmount(LocalDate date, CurrencyCode currency, BigDecimal amount) {

    public DatedAmount {
        Objects.requireNonNull(date, "date");
        Objects.requireNonNull(currency, "currency");
        Objects.requireNonNull(amount, "amount");
    }
}
