package com.finora.api.exchangerate;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import java.math.BigDecimal;

/**
 * The one place that aligns a converted amount to the base currency's places.
 *
 * <p>Amounts the converter returns are already rounded to the base's own places,
 * so only the scale is aligned here, with no trailing zeros added back: 2833 yen
 * is "2833", never "2833.00" (which {@link MoneyRules#normalize} would produce).
 */
public final class ConvertedAmounts {

    private ConvertedAmounts() {
    }

    /** {@code value} at the currency's fraction digits, rounded {@link MoneyRules#ROUNDING}. */
    public static BigDecimal round(BigDecimal value, CurrencyCode currency) {
        return value.setScale(currency.getFractionDigits(), MoneyRules.ROUNDING);
    }
}
