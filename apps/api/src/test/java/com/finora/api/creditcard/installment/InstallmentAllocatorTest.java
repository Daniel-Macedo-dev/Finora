package com.finora.api.creditcard.installment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.util.List;
import org.junit.jupiter.api.Test;

class InstallmentAllocatorTest {

    @Test
    void singleInstallmentKeepsTotal() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("1234.56"), 1, CurrencyCode.BRL))
                .containsExactly(new BigDecimal("1234.56"));
    }

    @Test
    void evenSplitHasEqualParts() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("100.00"), 2, CurrencyCode.BRL))
                .containsExactly(new BigDecimal("50.00"), new BigDecimal("50.00"));
    }

    @Test
    void remainderGoesToFinalInstallments() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("100.00"), 3, CurrencyCode.BRL))
                .containsExactly(
                        new BigDecimal("33.33"),
                        new BigDecimal("33.33"),
                        new BigDecimal("33.34"));
    }

    @Test
    void twoCentRemainderRaisesLastTwo() {
        // 100.01 / 3 = 33.33 base with remainder 2 → last two get one extra cent.
        assertThat(InstallmentAllocator.allocate(new BigDecimal("100.01"), 3, CurrencyCode.BRL))
                .containsExactly(
                        new BigDecimal("33.33"),
                        new BigDecimal("33.34"),
                        new BigDecimal("33.34"));
    }

    @Test
    void twelveInstallmentsOfTwelveHundredAreExactHundreds() {
        List<BigDecimal> parts = InstallmentAllocator.allocate(
                new BigDecimal("1200.00"), 12, CurrencyCode.BRL);
        assertThat(parts).hasSize(12).allSatisfy(part ->
                assertThat(part).isEqualByComparingTo(new BigDecimal("100.00")));
    }

    @Test
    void sumAlwaysEqualsTotalExactly() {
        for (String total : new String[] {"0.01", "0.99", "1.00", "9.99", "100.00",
                "999.99", "1234.56", "999999999999.99"}) {
            for (int count : new int[] {1, 2, 3, 5, 7, 11, 12, 24, 48, 60}) {
                BigDecimal value = new BigDecimal(total);
                if (value.movePointRight(2).longValueExact() < count) {
                    continue; // cannot produce positive installments
                }
                List<BigDecimal> parts = InstallmentAllocator.allocate(value, count, CurrencyCode.BRL);
                assertThat(parts).hasSize(count);
                assertThat(parts.stream().reduce(BigDecimal.ZERO, BigDecimal::add))
                        .as("%s in %d parts", total, count)
                        .isEqualByComparingTo(value);
                // Deterministic: parts differ by at most one cent, larger ones last.
                assertThat(parts.getFirst().subtract(parts.getLast()).abs())
                        .isLessThanOrEqualTo(new BigDecimal("0.01"));
            }
        }
    }

    @Test
    void oneCentSplitsOnlyIntoOneInstallment() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("0.01"), 1, CurrencyCode.BRL))
                .containsExactly(new BigDecimal("0.01"));
        assertThatThrownBy(() ->
                InstallmentAllocator.allocate(new BigDecimal("0.01"), 2, CurrencyCode.BRL))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void twoCentsInTwoInstallmentsIsOneCentEach() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("0.02"), 2, CurrencyCode.BRL))
                .containsExactly(new BigDecimal("0.01"), new BigDecimal("0.01"));
    }

    @Test
    void nonPositiveInputsAreRejected() {
        assertThatThrownBy(() ->
                InstallmentAllocator.allocate(BigDecimal.ZERO, 1, CurrencyCode.BRL))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                InstallmentAllocator.allocate(new BigDecimal("10.00"), 0, CurrencyCode.BRL))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void subCentPrecisionIsNormalizedBeforeSplitting() {
        // Inputs are normalized HALF_UP to cents, matching MoneyRules.
        assertThat(InstallmentAllocator.allocate(new BigDecimal("10.005"), 2, CurrencyCode.BRL))
                .containsExactly(new BigDecimal("5.00"), new BigDecimal("5.01"));
    }

    @Test
    void jpyIsSplitInWholeYenWithRemainderOnTheLastInstallments() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("1000.00"), 3, CurrencyCode.JPY))
                .containsExactly(
                        new BigDecimal("333.00"),
                        new BigDecimal("333.00"),
                        new BigDecimal("334.00"));
    }

    @Test
    void jpyRemainderOfTwoYenRaisesTheLastTwo() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("1001.00"), 3, CurrencyCode.JPY))
                .containsExactly(
                        new BigDecimal("333.00"),
                        new BigDecimal("334.00"),
                        new BigDecimal("334.00"));
    }

    @Test
    void jpyWithOneYenPerInstallmentIsAllOnes() {
        assertThat(InstallmentAllocator.allocate(new BigDecimal("100.00"), 100, CurrencyCode.JPY))
                .hasSize(100)
                .allSatisfy(part -> assertThat(part).isEqualTo(new BigDecimal("1.00")));
    }

    @Test
    void jpyTotalBelowOneYenPerInstallmentIsRejected() {
        assertThatThrownBy(() ->
                InstallmentAllocator.allocate(new BigDecimal("99.00"), 100, CurrencyCode.JPY))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void jpySumAlwaysEqualsTotalExactlyAndPartsAreWholeYen() {
        for (String total : new String[] {"1", "99", "100", "1000", "9999", "123456", "99999999999"}) {
            for (int count : new int[] {1, 2, 3, 5, 7, 11, 12, 24, 48, 60}) {
                BigDecimal value = new BigDecimal(total);
                if (value.longValueExact() < count) {
                    continue;
                }
                List<BigDecimal> parts = InstallmentAllocator.allocate(value, count, CurrencyCode.JPY);
                assertThat(parts).hasSize(count).allSatisfy(part ->
                        assertThat(part.stripTrailingZeros().scale()).isLessThanOrEqualTo(0));
                assertThat(parts.stream().reduce(BigDecimal.ZERO, BigDecimal::add))
                        .as("%s in %d parts", total, count)
                        .isEqualByComparingTo(value);
                assertThat(parts.getLast().subtract(parts.getFirst()))
                        .isBetween(BigDecimal.ZERO, BigDecimal.ONE);
            }
        }
    }

    @Test
    void jpyTotalIsNormalizedToWholeYenBeforeSplitting() {
        // 1000.50 rounds HALF_UP to 1001 yen, like MoneyRules.normalize(value, currency).
        assertThat(InstallmentAllocator.allocate(new BigDecimal("1000.50"), 3, CurrencyCode.JPY))
                .containsExactly(
                        new BigDecimal("333.00"),
                        new BigDecimal("334.00"),
                        new BigDecimal("334.00"));
    }

    @Test
    void twoDecimalCurrenciesKeepTheCentSplit() {
        for (CurrencyCode currency : new CurrencyCode[] {CurrencyCode.BRL, CurrencyCode.USD}) {
            assertThat(InstallmentAllocator.allocate(new BigDecimal("100.00"), 3, currency))
                    .containsExactly(
                            new BigDecimal("33.33"),
                            new BigDecimal("33.33"),
                            new BigDecimal("33.34"));
            assertThatThrownBy(() ->
                    InstallmentAllocator.allocate(new BigDecimal("0.01"), 2, currency))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
