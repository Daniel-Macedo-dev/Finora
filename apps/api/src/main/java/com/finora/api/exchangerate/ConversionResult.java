package com.finora.api.exchangerate;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Objects;

/**
 * Outcome of one conversion. It is {@code sealed} so a consumer's {@code switch}
 * needs no {@code default} and the compiler rejects a forgotten branch.
 *
 * <p>{@link RateMissing} deliberately has no amount field: with no applicable
 * quotation there is no value to carry, and in particular never the original
 * amount, a 1:1 figure or zero.
 */
public sealed interface ConversionResult {

    /**
     * A converted amount, already rounded once to the destination currency's
     * fraction digits (JPY: whole yen).
     *
     * @param rate the quotation used, or {@code null} when {@code from == to} and
     *     no rate was needed
     */
    record Converted(BigDecimal amount, CurrencyCode currency, AppliedRate rate)
            implements ConversionResult {

        public Converted {
            Objects.requireNonNull(amount, "amount");
            Objects.requireNonNull(currency, "currency");
        }
    }

    /** No direct, inverse or base-currency cross rate exists on or before {@code asOf}. */
    record RateMissing(CurrencyCode from, CurrencyCode to, LocalDate asOf)
            implements ConversionResult {

        public RateMissing {
            Objects.requireNonNull(from, "from");
            Objects.requireNonNull(to, "to");
            Objects.requireNonNull(asOf, "asOf");
        }
    }
}
