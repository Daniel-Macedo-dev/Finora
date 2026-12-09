package com.finora.api.exchangerate;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.AppliedRate.Direction;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.RateBook.Quote;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * Deterministic, database-free currency conversion (design section 5.2).
 *
 * <p>The rules, in the order they apply:
 * <ol>
 *   <li><strong>Date.</strong> For a conversion on {@code D}, a pair's quotation
 *       is the one with the largest {@code rate_date <= D}. A later quotation is
 *       never used, even when it is the only one.
 *   <li><strong>Direction.</strong> A direct ({@code from→to}) and an inverse
 *       ({@code to→from}) quotation are judged together by that rule: the newer
 *       wins, and on a tie the direct one.
 *   <li><strong>Cross.</strong> Only when neither exists, through the book's base
 *       currency ({@code from→base}, {@code base→to}), each leg resolved by rules
 *       1 and 2. The registered pair always wins, even over a fresher cross. No
 *       other intermediate currency is ever tried.
 *   <li><strong>One rounding.</strong> Each leg is an exact fraction (direct
 *       {@code rate/1}, inverse {@code 1/rate}); the result is
 *       {@code amount × n₁ × n₂ / (d₁ × d₂)} with a single {@code divide} to the
 *       destination's fraction digits, {@code HALF_UP}. Nothing is rounded
 *       before, and the displayed rate never enters the arithmetic.
 *   <li><strong>Absence.</strong> No applicable quotation is a
 *       {@link RateMissing}: never 1:1, never the original amount, never zero.
 * </ol>
 *
 * <p>The converter holds no state and never reads a clock; the caller passes the
 * date. The result is not rewritten by {@link MoneyRules#normalize}, whose
 * storage scale of 2 would turn {@code 2833} yen into {@code 2833.00}.
 */
@Component
public final class CurrencyConverter {

    /** One resolved leg: a stored quotation and whether it is read upside down. */
    private record Leg(Quote quote, boolean inverse) {

        BigDecimal numerator() {
            return inverse ? BigDecimal.ONE : quote.rate();
        }

        BigDecimal denominator() {
            return inverse ? quote.rate() : BigDecimal.ONE;
        }
    }

    /**
     * Converts {@code amount} of {@code from} into {@code to} on {@code asOf}.
     *
     * @param amount any sign; zero converts to zero
     * @return {@link Converted} (with {@code rate == null} only when
     *     {@code from == to}) or {@link RateMissing}
     */
    public ConversionResult convert(RateBook book, BigDecimal amount, CurrencyCode from,
            CurrencyCode to, LocalDate asOf) {
        Objects.requireNonNull(book, "book");
        Objects.requireNonNull(amount, "amount");
        Objects.requireNonNull(from, "from");
        Objects.requireNonNull(to, "to");
        Objects.requireNonNull(asOf, "asOf");

        if (from == to) {
            return new Converted(amount, to, null);
        }

        Optional<Leg> registered = resolveLeg(book, from, to, asOf);
        if (registered.isPresent()) {
            Leg leg = registered.get();
            return converted(amount, from, to, asOf,
                    leg.inverse() ? Direction.INVERSE : Direction.DIRECT, List.of(leg));
        }

        CurrencyCode base = book.baseCurrency();
        if (from != base && to != base) {
            Optional<Leg> first = resolveLeg(book, from, base, asOf);
            Optional<Leg> second = first.isPresent()
                    ? resolveLeg(book, base, to, asOf)
                    : Optional.empty();
            if (second.isPresent()) {
                return converted(amount, from, to, asOf, Direction.CROSS,
                        List.of(first.get(), second.get()));
            }
        }
        return new RateMissing(from, to, asOf);
    }

    /** Rules 1 and 2: newest quotation on or before {@code asOf}; direct wins a tie. */
    private static Optional<Leg> resolveLeg(RateBook book, CurrencyCode from, CurrencyCode to,
            LocalDate asOf) {
        Optional<Quote> direct = book.latestOnOrBefore(from, to, asOf);
        Optional<Quote> inverse = book.latestOnOrBefore(to, from, asOf);
        if (direct.isPresent()
                && (inverse.isEmpty()
                        || !inverse.get().rateDate().isAfter(direct.get().rateDate()))) {
            return Optional.of(new Leg(direct.get(), false));
        }
        return inverse.map(quote -> new Leg(quote, true));
    }

    private static Converted converted(BigDecimal amount, CurrencyCode from, CurrencyCode to,
            LocalDate asOf, Direction direction, List<Leg> legs) {
        BigDecimal numerator = amount;
        BigDecimal denominator = BigDecimal.ONE;
        BigDecimal rateNumerator = BigDecimal.ONE;
        for (Leg leg : legs) {
            numerator = numerator.multiply(leg.numerator());
            denominator = denominator.multiply(leg.denominator());
            rateNumerator = rateNumerator.multiply(leg.numerator());
        }
        // The single rounding of the whole conversion.
        BigDecimal result = numerator.divide(denominator, to.getFractionDigits(),
                RoundingMode.HALF_UP);
        // Display only: the same fraction without the amount, at ten decimals.
        BigDecimal effectiveRate = rateNumerator.divide(
                denominator, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);

        LocalDate oldest = legs.stream().map(leg -> leg.quote().rateDate())
                .min(LocalDate::compareTo).orElseThrow();
        int ageDays = Math.toIntExact(ChronoUnit.DAYS.between(oldest, asOf));
        AppliedRate applied = new AppliedRate(from, to, direction, effectiveRate, oldest,
                ageDays, RatePolicy.isStale(ageDays), RatePolicy.isActionableBlocked(ageDays),
                sourceOf(legs));
        return new Converted(result, to, applied);
    }

    private static AppliedRate.Source sourceOf(List<Leg> legs) {
        RateSource first = legs.get(0).quote().source();
        boolean uniform = legs.stream().allMatch(leg -> leg.quote().source() == first);
        if (!uniform) {
            return AppliedRate.Source.MIXED;
        }
        return switch (first) {
            case MANUAL -> AppliedRate.Source.MANUAL;
            case CSV_IMPORT -> AppliedRate.Source.CSV_IMPORT;
        };
    }
}
