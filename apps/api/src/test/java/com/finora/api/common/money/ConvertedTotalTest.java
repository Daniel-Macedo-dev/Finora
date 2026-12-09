package com.finora.api.common.money;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.money.ConvertedTotal.Status;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * The invariant of the type: {@code amount} exists exactly when the status is
 * COMPLETE, so a converted subset can never be presented as a total.
 */
class ConvertedTotalTest {

    private static final LocalDate DAY = LocalDate.of(2026, 6, 15);

    private static AppliedRate applied(CurrencyCode from, int daysOld) {
        return new AppliedRate(from, CurrencyCode.BRL, AppliedRate.Direction.DIRECT,
                new BigDecimal("5.0000000000"), DAY.minusDays(daysOld), daysOld, false, false,
                AppliedRate.Source.MANUAL);
    }

    private static MissingRate missing(CurrencyCode from) {
        return MissingRate.on(from, CurrencyCode.BRL, DAY);
    }

    @Test
    void nothingMissingIsCompleteAndKeepsTheSum() {
        ConvertedTotal total = ConvertedTotal.of(
                CurrencyCode.BRL, new BigDecimal("100.00"),
                List.of(applied(CurrencyCode.USD, 0)), List.of());

        assertThat(total.status()).isEqualTo(Status.COMPLETE);
        assertThat(total.amount()).isEqualByComparingTo("100.00");
        assertThat(total.missing()).isEmpty();
        assertThat(total.currency()).isEqualTo(CurrencyCode.BRL);
    }

    @Test
    void aTotalMadeOnlyOfBaseCurrencyGroupsIsCompleteWithNoAppliedRates() {
        ConvertedTotal total = ConvertedTotal.of(
                CurrencyCode.BRL, new BigDecimal("8000.00"), List.of(), List.of());

        assertThat(total.status()).isEqualTo(Status.COMPLETE);
        assertThat(total.appliedRates()).isEmpty();
    }

    @Test
    void someConvertedAndSomeMissingIsPartialWithANullAmount() {
        ConvertedTotal total = ConvertedTotal.of(
                CurrencyCode.BRL, new BigDecimal("500.00"),
                List.of(applied(CurrencyCode.USD, 0)), List.of(missing(CurrencyCode.EUR)));

        assertThat(total.status()).isEqualTo(Status.PARTIAL);
        assertThat(total.amount())
                .as("a converted subset is never a total")
                .isNull();
        assertThat(total.missing()).containsExactly(missing(CurrencyCode.EUR));
    }

    @Test
    void nothingConvertedAndSomethingMissingIsRateMissingWithANullAmount() {
        // A base-currency group does not count as "converted": the BRL part is
        // still shown by the native totals, never as the converted total.
        ConvertedTotal total = ConvertedTotal.of(
                CurrencyCode.BRL, new BigDecimal("8000.00"),
                List.of(), List.of(missing(CurrencyCode.USD)));

        assertThat(total.status()).isEqualTo(Status.RATE_MISSING);
        assertThat(total.amount()).isNull();
    }

    @Test
    void appliedRatesAreOrderedByFromThenRateDate() {
        ConvertedTotal total = ConvertedTotal.of(
                CurrencyCode.BRL, BigDecimal.ONE,
                List.of(applied(CurrencyCode.EUR, 0), applied(CurrencyCode.USD, 0),
                        applied(CurrencyCode.USD, 5)),
                List.of());

        assertThat(total.appliedRates())
                .extracting(rate -> rate.from() + "@" + rate.rateDate())
                .containsExactly(
                        "USD@" + DAY.minusDays(5), "USD@" + DAY, "EUR@" + DAY);
    }

    @Test
    void theCanonicalConstructorRefusesAnAmountOnAnIncompleteStatus() {
        assertThatThrownBy(() -> new ConvertedTotal(
                CurrencyCode.BRL, BigDecimal.TEN, Status.PARTIAL,
                List.of(), List.of(missing(CurrencyCode.USD))))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ConvertedTotal(
                CurrencyCode.BRL, BigDecimal.TEN, Status.RATE_MISSING,
                List.of(), List.of(missing(CurrencyCode.USD))))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void theCanonicalConstructorRefusesACompleteTotalWithoutAnAmountOrWithGaps() {
        assertThatThrownBy(() -> new ConvertedTotal(
                CurrencyCode.BRL, null, Status.COMPLETE, List.of(), List.of()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ConvertedTotal(
                CurrencyCode.BRL, BigDecimal.TEN, Status.COMPLETE,
                List.of(), List.of(missing(CurrencyCode.USD))))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void anIncompleteStatusWithoutAnyGapIsRefused() {
        assertThatThrownBy(() -> new ConvertedTotal(
                CurrencyCode.BRL, null, Status.PARTIAL, List.of(), List.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void incoherentStatesAreRefusedByTheCanonicalConstructor() {
        // PARTIAL promises a converted subset, so it needs the rates behind it.
        assertThatThrownBy(() -> new ConvertedTotal(CurrencyCode.BRL, null, Status.PARTIAL,
                List.of(), List.of(missing(CurrencyCode.EUR))))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ConvertedTotal(CurrencyCode.BRL, null, Status.PARTIAL,
                null, List.of(missing(CurrencyCode.EUR))))
                .isInstanceOf(IllegalArgumentException.class);
        // RATE_MISSING promises nothing converted, so it cannot list applied rates.
        assertThatThrownBy(() -> new ConvertedTotal(CurrencyCode.BRL, null, Status.RATE_MISSING,
                List.of(applied(CurrencyCode.USD, 0)), List.of(missing(CurrencyCode.EUR))))
                .isInstanceOf(IllegalArgumentException.class);
        // COMPLETE with a gap, and an incomplete status with an amount or no gap.
        assertThatThrownBy(() -> new ConvertedTotal(CurrencyCode.BRL, BigDecimal.TEN,
                Status.COMPLETE, List.of(applied(CurrencyCode.USD, 0)),
                List.of(missing(CurrencyCode.EUR))))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ConvertedTotal(CurrencyCode.BRL, null, Status.RATE_MISSING,
                List.of(), List.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void everyStateTheFactoryBuildsStillConstructs() {
        assertThat(ConvertedTotal.of(CurrencyCode.BRL, BigDecimal.TEN, List.of(), List.of())
                .status()).isEqualTo(Status.COMPLETE);
        assertThat(ConvertedTotal.of(CurrencyCode.BRL, BigDecimal.TEN,
                List.of(applied(CurrencyCode.USD, 0)), null).status()).isEqualTo(Status.COMPLETE);
        assertThat(ConvertedTotal.of(CurrencyCode.BRL, null,
                List.of(applied(CurrencyCode.USD, 0)), List.of(missing(CurrencyCode.EUR)))
                .status()).isEqualTo(Status.PARTIAL);
        assertThat(ConvertedTotal.of(CurrencyCode.BRL, null, null,
                List.of(missing(CurrencyCode.EUR))).status()).isEqualTo(Status.RATE_MISSING);
        assertThat(ConvertedTotal.of(CurrencyCode.BRL, BigDecimal.TEN, List.of(),
                List.of(missing(CurrencyCode.EUR))).status()).isEqualTo(Status.RATE_MISSING);
    }

    @Test
    void nullListsBecomeEmptyAndTheListsAreImmutable() {
        ConvertedTotal total = new ConvertedTotal(
                CurrencyCode.BRL, BigDecimal.ONE, Status.COMPLETE, null, null);

        assertThat(total.appliedRates()).isEmpty();
        assertThat(total.missing()).isEmpty();
        assertThatThrownBy(() -> total.missing().add(missing(CurrencyCode.USD)))
                .isInstanceOf(UnsupportedOperationException.class);
    }

    @Test
    void aMissingRateSpansAnOrderedDateRange() {
        assertThatThrownBy(() -> new MissingRate(
                CurrencyCode.USD, CurrencyCode.BRL, DAY, DAY.minusDays(1)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(MissingRate.on(CurrencyCode.USD, CurrencyCode.BRL, DAY))
                .isEqualTo(new MissingRate(CurrencyCode.USD, CurrencyCode.BRL, DAY, DAY));
    }

    @Test
    void aTinyRateIsSerializedAsPlainDecimalNotScientificNotation() throws Exception {
        // BigDecimal.toString() would print 1E-10 for this value.
        AppliedRate tiny = new AppliedRate(CurrencyCode.JPY, CurrencyCode.BRL,
                AppliedRate.Direction.INVERSE, new BigDecimal("0.0000000001"), DAY, 0, false,
                false, AppliedRate.Source.MANUAL);
        JsonMapper mapper = JsonMapper.builder().build();

        String rate = mapper.readTree(mapper.writeValueAsString(tiny)).get("rate").asString();

        assertThat(rate).isEqualTo("0.0000000001");
    }
}
