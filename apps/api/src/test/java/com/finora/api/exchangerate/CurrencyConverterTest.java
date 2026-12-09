package com.finora.api.exchangerate;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.JPY;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.AppliedRate.Direction;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.RateBook.Quote;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The converter is pure: a {@link RateBook} in, a {@link ConversionResult} out.
 * Dates are derived from a fixed {@link Clock}, never from the calendar, so the
 * suite behaves the same on a UTC CI runner and on any developer machine.
 */
class CurrencyConverterTest {

    private static final Clock CLOCK =
            Clock.fixed(Instant.parse("2026-06-15T12:00:00Z"), ZoneOffset.UTC);
    private static final LocalDate TODAY = LocalDate.now(CLOCK);

    private final CurrencyConverter converter = new CurrencyConverter();

    // ── helpers ─────────────────────────────────────────────────────────

    private static Quote quote(CurrencyCode from, CurrencyCode to, int daysAgo, String rate) {
        return quote(from, to, daysAgo, rate, RateSource.MANUAL);
    }

    private static Quote quote(CurrencyCode from, CurrencyCode to, int daysAgo, String rate,
            RateSource source) {
        return new Quote(from, to, TODAY.minusDays(daysAgo), new BigDecimal(rate), source);
    }

    /** A BRL-based book. */
    private static RateBook book(Quote... quotes) {
        return RateBook.of(BRL, java.util.List.of(quotes));
    }

    private ConversionResult convert(RateBook book, String amount, CurrencyCode from,
            CurrencyCode to) {
        return converter.convert(book, new BigDecimal(amount), from, to, TODAY);
    }

    private static Converted asConverted(ConversionResult result) {
        assertThat(result).isInstanceOf(Converted.class);
        return (Converted) result;
    }

    private static void assertConverted(ConversionResult result, String expectedAmount,
            CurrencyCode expectedCurrency) {
        Converted converted = asConverted(result);
        // equals, not compareTo: the scale is part of the contract (JPY has no decimals).
        assertThat(converted.amount()).isEqualTo(new BigDecimal(expectedAmount));
        assertThat(converted.currency()).isEqualTo(expectedCurrency);
    }

    // ── RF-04: which quotation applies to which date ────────────────────

    @Test
    void usesTheQuotationOfTheExactDate() {
        RateBook book = book(quote(USD, BRL, 0, "5.4321"), quote(USD, BRL, 2, "5.0000"));

        Converted result = asConverted(convert(book, "10.00", USD, BRL));

        assertThat(result.rate().rateDate()).isEqualTo(TODAY);
        assertThat(result.rate().ageDays()).isZero();
        assertThat(result.amount()).isEqualTo(new BigDecimal("54.32"));
    }

    @Test
    void fallsBackToTheQuotationOfThePreviousDay() {
        RateBook book = book(quote(USD, BRL, 1, "5.4321"));

        Converted result = asConverted(convert(book, "10.00", USD, BRL));

        assertThat(result.rate().rateDate()).isEqualTo(TODAY.minusDays(1));
        assertThat(result.rate().ageDays()).isEqualTo(1);
    }

    @Test
    void aWeekendGapUsesTheQuotationOfThreeDaysBefore() {
        RateBook book = book(quote(USD, BRL, 3, "5.4321"), quote(USD, BRL, 9, "5.0000"));

        Converted result = asConverted(convert(book, "10.00", USD, BRL));

        assertThat(result.rate().rateDate()).isEqualTo(TODAY.minusDays(3));
        assertThat(result.amount()).isEqualTo(new BigDecimal("54.32"));
    }

    @Test
    void aQuotationAfterTheDateIsNeverUsedEvenWhenItIsTheOnlyOne() {
        RateBook book = book(quote(USD, BRL, -1, "5.4321"));

        ConversionResult result = convert(book, "10.00", USD, BRL);

        assertThat(result).isEqualTo(new RateMissing(USD, BRL, TODAY));
    }

    @Test
    void withoutAnyQuotationTheResultIsRateMissingCarryingThePairAndTheDate() {
        ConversionResult result = convert(book(), "10.00", USD, BRL);

        assertThat(result).isEqualTo(new RateMissing(USD, BRL, TODAY));
    }

    @Test
    void aQuotationDatedTodayIsUsedAndTomorrowsIsNot() {
        RateBook book = book(quote(USD, BRL, 0, "5.4321"), quote(USD, BRL, -1, "9.9999"));

        Converted result = asConverted(convert(book, "10.00", USD, BRL));

        assertThat(result.rate().rateDate()).isEqualTo(TODAY);
        assertThat(result.amount()).isEqualTo(new BigDecimal("54.32"));
    }

    @Test
    void theConversionDateDecidesTheQuotationNotTheClock() {
        RateBook book = book(quote(USD, BRL, 10, "5.0000"), quote(USD, BRL, 0, "6.0000"));

        ConversionResult result = converter.convert(
                book, new BigDecimal("10.00"), USD, BRL, TODAY.minusDays(5));

        assertConverted(result, "50.00", BRL);
        assertThat(asConverted(result).rate().rateDate()).isEqualTo(TODAY.minusDays(10));
        assertThat(asConverted(result).rate().ageDays()).isEqualTo(5);
    }

    // ── RF-05: rounding to the destination's fraction digits ───────────

    @Test
    void brlToJpyRoundsToWholeYen() {
        RateBook book = book(quote(BRL, JPY, 0, "28.3333"));

        assertConverted(convert(book, "100.00", BRL, JPY), "2833", JPY);
    }

    @Test
    void usdToBrlRoundsToTwoDecimals() {
        RateBook book = book(quote(USD, BRL, 0, "5.4321"));

        assertConverted(convert(book, "10.00", USD, BRL), "54.32", BRL);
    }

    @Test
    void jpyOriginConvertsFromWholeYenToTwoDecimals() {
        RateBook book = book(quote(JPY, BRL, 0, "0.0345"));

        assertConverted(convert(book, "5000", JPY, BRL), "172.50", BRL);
    }

    @Test
    void roundsHalfUpAtTheDestinationScale() {
        RateBook book = book(quote(USD, BRL, 0, "5.0050"), quote(BRL, JPY, 0, "28.35"));

        assertConverted(convert(book, "1.00", USD, BRL), "5.01", BRL);
        assertConverted(convert(book, "10.00", BRL, JPY), "284", JPY);
    }

    @Test
    void negativeAmountsRoundHalfUpAwayFromZeroSymmetrically() {
        RateBook book = book(quote(USD, BRL, 0, "5.0050"));

        assertConverted(convert(book, "-1.00", USD, BRL), "-5.01", BRL);
    }

    @Test
    void zeroConvertsToZeroInTheDestinationScale() {
        RateBook book = book(quote(USD, BRL, 0, "5.4321"), quote(BRL, JPY, 0, "28.3333"));

        assertConverted(convert(book, "0.00", USD, BRL), "0.00", BRL);
        assertConverted(convert(book, "0.00", BRL, JPY), "0", JPY);
    }

    @Test
    void usesTheFullTenDecimalsOfTheStoredRate() {
        RateBook book = book(quote(EUR, BRL, 0, "6.1234567891"));

        assertConverted(convert(book, "1000.00", EUR, BRL), "6123.46", BRL);
    }

    @Test
    void theAppliedRateIsTheEffectiveRateWithTenDecimalsForDisplay() {
        RateBook book = book(quote(USD, BRL, 0, "5.4321"));

        AppliedRate rate = asConverted(convert(book, "10.00", USD, BRL)).rate();

        assertThat(rate.rate()).isEqualTo(new BigDecimal("5.4321000000"));
        assertThat(rate.from()).isEqualTo(USD);
        assertThat(rate.to()).isEqualTo(BRL);
        assertThat(rate.direction()).isEqualTo(Direction.DIRECT);
        assertThat(rate.source()).isEqualTo(AppliedRate.Source.MANUAL);
    }

    // ── RF-06: direct, inverse and cross ────────────────────────────────

    @Test
    void anInverseOnlyQuotationDividesOnceInsteadOfMultiplyingARoundedInverse() {
        // BRL→USD stored as 7. Converting USD→BRL divides by 7. Multiplying by
        // the inverse rounded to 10 places (0.1428571429) would give
        // 142857142.90; one exact division gives 142857142.86.
        RateBook book = book(quote(BRL, USD, 0, "7.0000000000"));

        Converted result = asConverted(convert(book, "1000000000.00", USD, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("142857142.86"));
        assertThat(result.rate().direction()).isEqualTo(Direction.INVERSE);
        assertThat(result.rate().rate()).isEqualTo(new BigDecimal("0.1428571429"));
    }

    @Test
    void anInverseQuotationConvertsWithTheReciprocal() {
        RateBook book = book(quote(BRL, USD, 0, "0.1850"));

        Converted result = asConverted(convert(book, "100.00", USD, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("540.54"));
        assertThat(result.rate().rate()).isEqualTo(new BigDecimal("5.4054054054"));
    }

    @Test
    void crossViaTheBaseWithTwoDirectLegs() {
        RateBook book = book(quote(USD, BRL, 0, "5.00"), quote(BRL, EUR, 0, "0.18"));

        Converted result = asConverted(convert(book, "100.00", USD, EUR));

        assertThat(result.amount()).isEqualTo(new BigDecimal("90.00"));
        assertThat(result.rate().direction()).isEqualTo(Direction.CROSS);
        assertThat(result.rate().rate()).isEqualTo(new BigDecimal("0.9000000000"));
        assertThat(result.rate().from()).isEqualTo(USD);
        assertThat(result.rate().to()).isEqualTo(EUR);
    }

    @Test
    void crossViaTheBaseWithADirectThenAnInverseLeg() {
        RateBook book = book(quote(USD, BRL, 0, "5.00"), quote(EUR, BRL, 0, "5.50"));

        assertConverted(convert(book, "100.00", USD, EUR), "90.91", EUR);
    }

    @Test
    void crossViaTheBaseWithAnInverseThenADirectLeg() {
        RateBook book = book(quote(BRL, USD, 0, "0.1818"), quote(BRL, EUR, 0, "0.1667"));

        assertConverted(convert(book, "100.00", USD, EUR), "91.69", EUR);
    }

    @Test
    void crossViaTheBaseWithTwoInverseLegs() {
        // USD→BRL = 1/0.20 and BRL→EUR = 1/5.50 ⇒ 100 / (0.20 × 5.50) = 90.909…
        RateBook book = book(quote(BRL, USD, 0, "0.20"), quote(EUR, BRL, 0, "5.50"));

        assertConverted(convert(book, "100.00", USD, EUR), "90.91", EUR);
    }

    @Test
    void aCrossRoundsOnlyOnceAtTheEnd() {
        // 1.00 × 1.004 × 1.004 = 1.008016 → 1.01. Rounding the intermediate
        // (1.004 → 1.00) first would give 1.00.
        RateBook book = book(quote(USD, BRL, 0, "1.004"), quote(BRL, EUR, 0, "1.004"));

        assertConverted(convert(book, "1.00", USD, EUR), "1.01", EUR);
    }

    @Test
    void aCrossToJpyRoundsToWholeYenOnce() {
        RateBook book = book(quote(EUR, BRL, 0, "6.00"), quote(BRL, JPY, 0, "28.3333"));

        assertConverted(convert(book, "10.00", EUR, JPY), "1700", JPY);
    }

    @Test
    void whenDirectAndInverseShareTheNewestDateTheDirectOneWins() {
        RateBook book = book(quote(USD, BRL, 1, "5.00"), quote(BRL, USD, 1, "0.25"));

        Converted result = asConverted(convert(book, "100.00", USD, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("500.00"));
        assertThat(result.rate().direction()).isEqualTo(Direction.DIRECT);
    }

    @Test
    void anInverseQuotationNewerThanTheDirectOneWins() {
        RateBook book = book(quote(USD, BRL, 5, "5.00"), quote(BRL, USD, 1, "0.25"));

        Converted result = asConverted(convert(book, "100.00", USD, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("400.00"));
        assertThat(result.rate().direction()).isEqualTo(Direction.INVERSE);
        assertThat(result.rate().rateDate()).isEqualTo(TODAY.minusDays(1));
    }

    @Test
    void aRegisteredPairBeatsAFresherCrossRate() {
        RateBook book = book(
                quote(USD, EUR, 20, "0.90"),
                quote(USD, BRL, 0, "5.00"), quote(BRL, EUR, 0, "0.18"));

        Converted result = asConverted(convert(book, "100.00", USD, EUR));

        assertThat(result.amount()).isEqualTo(new BigDecimal("90.00"));
        assertThat(result.rate().direction()).isEqualTo(Direction.DIRECT);
        assertThat(result.rate().ageDays()).isEqualTo(20);
    }

    @Test
    void aFutureDirectQuotationDoesNotBlockTheCross() {
        RateBook book = book(
                quote(USD, EUR, -3, "0.50"),
                quote(USD, BRL, 0, "5.00"), quote(BRL, EUR, 0, "0.18"));

        Converted result = asConverted(convert(book, "100.00", USD, EUR));

        assertThat(result.rate().direction()).isEqualTo(Direction.CROSS);
        assertThat(result.amount()).isEqualTo(new BigDecimal("90.00"));
    }

    @Test
    void theCrossDateIsTheOlderOfTheTwoLegs() {
        RateBook book = book(quote(USD, BRL, 2, "5.00"), quote(BRL, EUR, 9, "0.18"));

        AppliedRate rate = asConverted(convert(book, "100.00", USD, EUR)).rate();

        assertThat(rate.rateDate()).isEqualTo(TODAY.minusDays(9));
        assertThat(rate.ageDays()).isEqualTo(9);
        assertThat(rate.stale()).isTrue();
        assertThat(rate.actionableBlocked()).isFalse();
    }

    @Test
    void aCrossOfLegsWithDifferentSourcesIsMixed() {
        RateBook mixed = book(
                quote(USD, BRL, 0, "5.00", RateSource.MANUAL),
                quote(BRL, EUR, 0, "0.18", RateSource.CSV_IMPORT));
        RateBook sameSource = book(
                quote(USD, BRL, 0, "5.00", RateSource.CSV_IMPORT),
                quote(BRL, EUR, 0, "0.18", RateSource.CSV_IMPORT));

        assertThat(asConverted(convert(mixed, "1.00", USD, EUR)).rate().source())
                .isEqualTo(AppliedRate.Source.MIXED);
        assertThat(asConverted(convert(sameSource, "1.00", USD, EUR)).rate().source())
                .isEqualTo(AppliedRate.Source.CSV_IMPORT);
    }

    @Test
    void theCrossGoesOnlyThroughTheBookBaseCurrency() {
        // USD→BRL and BRL→JPY exist, but this owner's base is EUR: the only
        // legal intermediate is EUR itself, so USD→JPY has no path.
        RateBook eurBased = RateBook.of(EUR, java.util.List.of(
                quote(USD, BRL, 0, "5.00"), quote(BRL, JPY, 0, "28.00")));

        assertThat(convert(eurBased, "100.00", USD, JPY))
                .isEqualTo(new RateMissing(USD, JPY, TODAY));
    }

    @Test
    void aCrossNeedsBothLegs() {
        RateBook onlyFirstLeg = book(quote(USD, BRL, 0, "5.00"));
        RateBook secondLegOnlyInTheFuture = book(
                quote(USD, BRL, 0, "5.00"), quote(BRL, EUR, -1, "0.18"));

        assertThat(convert(onlyFirstLeg, "100.00", USD, EUR))
                .isEqualTo(new RateMissing(USD, EUR, TODAY));
        assertThat(convert(secondLegOnlyInTheFuture, "100.00", USD, EUR))
                .isEqualTo(new RateMissing(USD, EUR, TODAY));
    }

    @Test
    void aPairWithTheBaseOnOneSideHasNoCrossPath() {
        RateBook book = book(quote(USD, EUR, 0, "0.90"), quote(EUR, JPY, 0, "160"));

        assertThat(convert(book, "100.00", BRL, USD)).isEqualTo(new RateMissing(BRL, USD, TODAY));
        assertThat(convert(book, "100.00", USD, BRL)).isEqualTo(new RateMissing(USD, BRL, TODAY));
    }

    @Test
    void anotherPairInTheBookDoesNotAnswerThisOne() {
        RateBook book = book(quote(USD, BRL, 0, "5.00"));

        assertThat(convert(book, "100.00", EUR, BRL)).isEqualTo(new RateMissing(EUR, BRL, TODAY));
    }

    // ── RF-07: absence is typed, never a number ─────────────────────────

    @Test
    void rateMissingHasNoAmountToLeakAndTheConsumerSwitchNeedsNoDefault() {
        ConversionResult result = convert(book(), "100.00", USD, BRL);

        String description = switch (result) {
            case Converted converted -> "converted " + converted.amount();
            case RateMissing missing ->
                    "missing %s→%s on %s".formatted(missing.from(), missing.to(), missing.asOf());
        };

        assertThat(description).isEqualTo("missing USD→BRL on " + TODAY);
        assertThat(RateMissing.class.getRecordComponents())
                .extracting(component -> component.getName())
                .containsExactly("from", "to", "asOf");
    }

    // ── same currency ───────────────────────────────────────────────────

    @Test
    void sameCurrencyReturnsTheAmountItselfWithoutARate() {
        Converted result = asConverted(convert(book(), "123.45", BRL, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("123.45"));
        assertThat(result.currency()).isEqualTo(BRL);
        assertThat(result.rate()).isNull();
    }

    // ── RF-18: age thresholds ───────────────────────────────────────────

    @Test
    void theDefaultThresholdsAreSevenAndThirtyDays() {
        assertThat(RatePolicy.STALE_WARN_DAYS).isEqualTo(7);
        assertThat(RatePolicy.STALE_WITHHOLD_DAYS).isEqualTo(30);
    }

    @Test
    void ageFlagsFlipAfterTheWarnAndWithholdThresholds() {
        record Case(int ageDays, boolean stale, boolean blocked) {
        }
        for (Case c : new Case[] {
            new Case(0, false, false),
            new Case(7, false, false),
            new Case(8, true, false),
            new Case(30, true, false),
            new Case(31, true, true),
        }) {
            RateBook book = book(quote(USD, BRL, c.ageDays(), "5.00"));

            AppliedRate rate = asConverted(convert(book, "1.00", USD, BRL)).rate();

            assertThat(rate.ageDays()).as("age").isEqualTo(c.ageDays());
            assertThat(rate.stale()).as("stale at %d days", c.ageDays()).isEqualTo(c.stale());
            assertThat(rate.actionableBlocked())
                    .as("blocked at %d days", c.ageDays()).isEqualTo(c.blocked());
        }
    }

    @Test
    void anOldQuotationStillConvertsAndOnlyCarriesTheFlags() {
        RateBook book = book(quote(USD, BRL, 45, "5.00"));

        Converted result = asConverted(convert(book, "10.00", USD, BRL));

        assertThat(result.amount()).isEqualTo(new BigDecimal("50.00"));
        assertThat(result.rate().actionableBlocked()).isTrue();
    }

    // ── guards ──────────────────────────────────────────────────────────

    @Test
    void nullArgumentsAreRefusedLoudly() {
        assertThatThrownBy(() -> converter.convert(book(), null, USD, BRL, TODAY))
                .isInstanceOf(NullPointerException.class);
        assertThatThrownBy(() -> converter.convert(null, BigDecimal.ONE, USD, BRL, TODAY))
                .isInstanceOf(NullPointerException.class);
    }
}
