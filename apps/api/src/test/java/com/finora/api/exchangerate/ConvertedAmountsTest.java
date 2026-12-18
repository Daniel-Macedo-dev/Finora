package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

class ConvertedAmountsTest {

    @Test
    void aYenHasNoFractionDigits() {
        BigDecimal rounded = ConvertedAmounts.round(new BigDecimal("2833"), CurrencyCode.JPY);

        assertThat(rounded.toPlainString()).isEqualTo("2833");
    }

    @Test
    void aYenIsNeverWidenedToTwoPlaces() {
        BigDecimal rounded = ConvertedAmounts.round(new BigDecimal("2833.00"), CurrencyCode.JPY);

        assertThat(rounded.toPlainString()).isEqualTo("2833");
    }

    @Test
    void halfIsRoundedUp() {
        assertThat(ConvertedAmounts.round(new BigDecimal("2833.5"), CurrencyCode.JPY)
                .toPlainString()).isEqualTo("2834");
        assertThat(ConvertedAmounts.round(new BigDecimal("1.005"), CurrencyCode.BRL)
                .toPlainString()).isEqualTo("1.01");
    }

    @Test
    void realKeepsTwoPlacesAndPadsAnIntegerValue() {
        assertThat(ConvertedAmounts.round(new BigDecimal("10"), CurrencyCode.BRL)
                .toPlainString()).isEqualTo("10.00");
        assertThat(ConvertedAmounts.round(new BigDecimal("10.126"), CurrencyCode.BRL)
                .toPlainString()).isEqualTo("10.13");
    }
}
