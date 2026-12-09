package com.finora.api.dashboard;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.GBP;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.AppliedRate.Direction;
import com.finora.api.common.money.AppliedRate.Source;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.ConvertedTotal.Status;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MissingRate;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * {@link TotalsConverter#difference} combines two converted totals. Whatever the
 * operands, the outcome must be a legal {@link ConvertedTotal}: the status comes
 * from the union of the rates applied and the pairs missing, never from picking
 * the "worse" of the two statuses (a RATE_MISSING that carries the other side's
 * quotation would violate the type's invariant).
 */
class TotalsConverterTest {

    private static final LocalDate DAY = LocalDate.of(2026, 11, 10);

    // difference() touches neither the converter nor the loader.
    private final TotalsConverter converter = new TotalsConverter(null, null);

    private static AppliedRate applied(CurrencyCode from) {
        return new AppliedRate(from, BRL, Direction.DIRECT, new BigDecimal("5.0000000000"),
                DAY, 1, false, false, Source.MANUAL);
    }

    private static ConvertedTotal complete(String amount, CurrencyCode... rated) {
        return new ConvertedTotal(BRL, new BigDecimal(amount), Status.COMPLETE,
                java.util.Arrays.stream(rated).map(TotalsConverterTest::applied).toList(),
                List.of());
    }

    private static ConvertedTotal missing(CurrencyCode... unrated) {
        return ConvertedTotal.of(BRL, null, List.of(),
                java.util.Arrays.stream(unrated).map(code -> MissingRate.on(code, BRL, DAY))
                        .toList());
    }

    private static ConvertedTotal partial(CurrencyCode rated, CurrencyCode unrated) {
        return ConvertedTotal.of(BRL, null, List.of(applied(rated)),
                List.of(MissingRate.on(unrated, BRL, DAY)));
    }

    private ConvertedTotal difference(ConvertedTotal minuend, ConvertedTotal subtrahend) {
        return converter.difference(BRL, minuend, subtrahend);
    }

    private static void assertPartial(ConvertedTotal total, List<CurrencyCode> rated,
            List<CurrencyCode> unrated) {
        assertThat(total.status()).isEqualTo(Status.PARTIAL);
        assertThat(total.amount()).isNull();
        assertThat(total.appliedRates()).extracting(AppliedRate::from)
                .containsExactlyInAnyOrderElementsOf(rated);
        assertThat(total.missing()).extracting(MissingRate::from)
                .containsExactlyInAnyOrderElementsOf(unrated);
    }

    @Test
    void twoCompleteTotalsSubtractAndKeepEveryRateUsed() {
        ConvertedTotal result = difference(complete("100.00", USD), complete("30.00", EUR));

        assertThat(result.status()).isEqualTo(Status.COMPLETE);
        assertThat(result.amount()).isEqualByComparingTo("70.00");
        assertThat(result.appliedRates()).extracting(AppliedRate::from)
                .containsExactlyInAnyOrder(USD, EUR);
        assertThat(result.missing()).isEmpty();
    }

    @Test
    void completeWithRatesMinusRateMissingIsPartial() {
        assertPartial(difference(complete("100.00", USD), missing(EUR)),
                List.of(USD), List.of(EUR));
    }

    @Test
    void rateMissingMinusCompleteWithRatesIsPartial() {
        assertPartial(difference(missing(EUR), complete("100.00", USD)),
                List.of(USD), List.of(EUR));
    }

    @Test
    void completeWithoutRatesMinusRateMissingIsRateMissing() {
        ConvertedTotal result = difference(complete("100.00"), missing(EUR));

        assertThat(result.status()).isEqualTo(Status.RATE_MISSING);
        assertThat(result.amount()).isNull();
        assertThat(result.appliedRates()).isEmpty();
        assertThat(result.missing()).extracting(MissingRate::from).containsExactly(EUR);
    }

    @Test
    void rateMissingMinusCompleteWithoutRatesIsRateMissing() {
        ConvertedTotal result = difference(missing(EUR), complete("100.00"));

        assertThat(result.status()).isEqualTo(Status.RATE_MISSING);
        assertThat(result.appliedRates()).isEmpty();
        assertThat(result.missing()).extracting(MissingRate::from).containsExactly(EUR);
    }

    @Test
    void partialMinusRateMissingKeepsTheRateAndBothGaps() {
        assertPartial(difference(partial(USD, EUR), missing(GBP)),
                List.of(USD), List.of(EUR, GBP));
    }

    @Test
    void rateMissingMinusPartialKeepsTheRateAndBothGaps() {
        assertPartial(difference(missing(GBP), partial(USD, EUR)),
                List.of(USD), List.of(EUR, GBP));
    }

    @Test
    void partialMinusCompleteWithoutRatesStaysPartial() {
        assertPartial(difference(partial(USD, EUR), complete("10.00")),
                List.of(USD), List.of(EUR));
        assertPartial(difference(complete("10.00"), partial(USD, EUR)),
                List.of(USD), List.of(EUR));
    }

    @Test
    void twoRateMissingTotalsStayRateMissingAndMergeTheirGaps() {
        ConvertedTotal result = difference(missing(EUR), missing(GBP));

        assertThat(result.status()).isEqualTo(Status.RATE_MISSING);
        assertThat(result.appliedRates()).isEmpty();
        assertThat(result.missing()).extracting(MissingRate::from)
                .containsExactlyInAnyOrder(EUR, GBP);
    }

    @Test
    void theSamePairMissingOnBothSidesIsOneGapOverTheWholeSpan() {
        ConvertedTotal minuend = ConvertedTotal.of(BRL, null, List.of(),
                List.of(new MissingRate(EUR, BRL, DAY, DAY.plusDays(2))));
        ConvertedTotal subtrahend = ConvertedTotal.of(BRL, null, List.of(),
                List.of(new MissingRate(EUR, BRL, DAY.minusDays(3), DAY.minusDays(1))));

        ConvertedTotal result = difference(minuend, subtrahend);

        assertThat(result.missing()).singleElement().satisfies(gap -> {
            assertThat(gap.fromDate()).isEqualTo(DAY.minusDays(3));
            assertThat(gap.toDate()).isEqualTo(DAY.plusDays(2));
        });
    }
}
