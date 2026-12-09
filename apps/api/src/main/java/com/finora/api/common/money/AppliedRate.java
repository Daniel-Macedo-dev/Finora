package com.finora.api.common.money;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Objects;
import tools.jackson.core.JsonGenerator;
import tools.jackson.databind.SerializationContext;
import tools.jackson.databind.annotation.JsonSerialize;
import tools.jackson.databind.ser.std.StdSerializer;

/**
 * The quotation a conversion actually used, so a screen can say "converted at
 * 5.4321 of 03/12" instead of showing a bare number.
 *
 * <p>{@code rate} is the <em>effective</em> rate of the whole conversion
 * ({@code from → to}), rounded to {@link MoneyRules#RATE_SCALE} places. It is for
 * display only and never enters another calculation: the converter works from the
 * exact stored rates and rounds once, at the end.
 *
 * <p>The staleness flags are decided by the caller's policy and carried here as
 * plain facts, so {@code common} does not depend on the exchange-rate package.
 *
 * @param from the currency that was converted
 * @param to the currency it was converted into
 * @param direction how the stored quotations were read
 * @param rate effective rate, ten decimals, serialized as a decimal string
 * @param rateDate date of the quotation used (the oldest leg of a cross rate)
 * @param ageDays {@code asOf - rateDate}
 * @param stale whether the quotation is older than the warning threshold
 * @param actionableBlocked whether it is old enough that a verdict built on it
 *     must be withheld (the converted value itself stays visible)
 * @param source where the quotation came from; {@link Source#MIXED} when a
 *     cross rate joins two legs of different sources
 */
public record AppliedRate(
        CurrencyCode from,
        CurrencyCode to,
        Direction direction,
        @JsonSerialize(using = PlainDecimalStringSerializer.class) BigDecimal rate,
        LocalDate rateDate,
        int ageDays,
        boolean stale,
        boolean actionableBlocked,
        Source source) {

    /** How the stored quotations were read to reach {@code from → to}. */
    public enum Direction {
        /** A quotation recorded as {@code from → to}. */
        DIRECT,
        /** A quotation recorded as {@code to → from}, divided into. */
        INVERSE,
        /** Two legs through the owner's base currency. */
        CROSS
    }

    /** Origin of the quotation(s) behind the rate. */
    public enum Source {
        MANUAL,
        CSV_IMPORT,
        MIXED
    }

    /**
     * Writes the rate as a plain decimal string. {@code BigDecimal.toString()}
     * would print a rate such as {@code 0.0000000001} as {@code 1E-10}, which a
     * client reading "a decimal string" must not have to expect.
     */
    public static final class PlainDecimalStringSerializer extends StdSerializer<BigDecimal> {

        public PlainDecimalStringSerializer() {
            super(BigDecimal.class);
        }

        @Override
        public void serialize(BigDecimal value, JsonGenerator generator,
                SerializationContext context) {
            generator.writeString(value.toPlainString());
        }
    }

    public AppliedRate {
        Objects.requireNonNull(from, "from");
        Objects.requireNonNull(to, "to");
        Objects.requireNonNull(direction, "direction");
        Objects.requireNonNull(rate, "rate");
        Objects.requireNonNull(rateDate, "rateDate");
        Objects.requireNonNull(source, "source");
    }
}
