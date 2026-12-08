package com.finora.api.creditcard.installment;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.List;

/**
 * Deterministic, unit-exact split of a purchase total into installments.
 *
 * <p>The smallest unit is the one the currency actually has: a centavo for the
 * two-decimal currencies, a whole yen for JPY. Rule: normalize the total to
 * that unit, divide by the installment count and give every installment the
 * base value; the remainder (always fewer units than installments) is
 * distributed one unit each to the <em>last</em> installments. The sum of the
 * parts equals the total exactly — no unit is ever created or lost, and equal
 * inputs always produce equal outputs. Results keep the storage scale
 * ({@link MoneyRules#SCALE}).
 *
 * <p>Examples: R$ 100,00 in 3 → 33,33 · 33,33 · 33,34; JPY 1000 in 3 →
 * 333 · 333 · 334.
 */
public final class InstallmentAllocator {

    private InstallmentAllocator() {
    }

    /**
     * Splits {@code total} into {@code count} parts, in sequence order, in the
     * smallest unit of {@code currency}.
     *
     * @throws IllegalArgumentException when the count is below 1, the total is
     *     not positive, or the total has fewer units than installments
     */
    public static List<BigDecimal> allocate(BigDecimal total, int count, CurrencyCode currency) {
        if (count < 1) {
            throw new IllegalArgumentException("installment count must be at least 1");
        }
        int digits = currency.getFractionDigits();
        long units = total.setScale(digits, RoundingMode.HALF_UP)
                .movePointRight(digits)
                .longValueExact();
        if (units <= 0) {
            throw new IllegalArgumentException("total must be positive");
        }
        if (units < count) {
            throw new IllegalArgumentException(
                    "total of %d units cannot be split into %d positive installments"
                            .formatted(units, count));
        }
        long base = units / count;
        long remainder = units % count;
        List<BigDecimal> amounts = new ArrayList<>(count);
        for (int i = 1; i <= count; i++) {
            long value = i > count - remainder ? base + 1 : base;
            amounts.add(BigDecimal.valueOf(value)
                    .movePointLeft(digits)
                    .setScale(MoneyRules.SCALE, RoundingMode.UNNECESSARY));
        }
        return List.copyOf(amounts);
    }
}
