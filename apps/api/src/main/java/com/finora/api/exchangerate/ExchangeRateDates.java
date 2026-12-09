package com.finora.api.exchangerate;

import com.finora.api.common.error.BusinessRuleException;
import java.time.LocalDate;

/**
 * The one place that bounds a quotation date from below, shared by the
 * converter endpoint and the ledger writes.
 *
 * <p>PostgreSQL's {@code DATE} starts at 4713-11-24 BC, but the JDBC driver and
 * Hibernate go through the Julian/Gregorian switch for early years, so the
 * edge is not a safe contract. The floor is the first day of year 1 (AD): no
 * real quotation is older, and every earlier date (year 0, BC) is refused with
 * a 422 instead of reaching the database and answering 500.
 */
final class ExchangeRateDates {

    /** The oldest date accepted: 0001-01-01. */
    static final LocalDate OLDEST = LocalDate.of(1, 1, 1);

    private ExchangeRateDates() {
    }

    /** 422 {@code EXCHANGE_RATE_DATE_TOO_OLD} below {@link #OLDEST}; the message never echoes the input. */
    static void requireNotTooOld(LocalDate date) {
        if (date.isBefore(OLDEST)) {
            throw new BusinessRuleException("EXCHANGE_RATE_DATE_TOO_OLD",
                    "A data da cotação é anterior ao limite aceito (01/01/0001).");
        }
    }
}
