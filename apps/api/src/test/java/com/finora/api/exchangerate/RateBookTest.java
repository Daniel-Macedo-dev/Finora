package com.finora.api.exchangerate;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.RateBook.Quote;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

class RateBookTest {

    private static final LocalDate DAY = LocalDate.of(2026, 6, 15);

    private static Quote quote(CurrencyCode from, CurrencyCode to, int daysAgo, String rate) {
        return new Quote(from, to, DAY.minusDays(daysAgo), new BigDecimal(rate),
                RateSource.MANUAL);
    }

    @Test
    void latestOnOrBeforeReturnsTheNewestQuotationNotAfterTheDate() {
        RateBook book = RateBook.of(BRL, List.of(
                quote(USD, BRL, 10, "5.00"), quote(USD, BRL, 3, "5.30"), quote(USD, BRL, 0, "5.40")));

        assertThat(book.latestOnOrBefore(USD, BRL, DAY).orElseThrow().rate())
                .isEqualByComparingTo("5.40");
        assertThat(book.latestOnOrBefore(USD, BRL, DAY.minusDays(1)).orElseThrow().rate())
                .isEqualByComparingTo("5.30");
        assertThat(book.latestOnOrBefore(USD, BRL, DAY.minusDays(3)).orElseThrow().rate())
                .isEqualByComparingTo("5.30");
        assertThat(book.latestOnOrBefore(USD, BRL, DAY.minusDays(9)).orElseThrow().rate())
                .isEqualByComparingTo("5.00");
    }

    @Test
    void aDateBeforeEveryQuotationHasNoAnswer() {
        RateBook book = RateBook.of(BRL, List.of(quote(USD, BRL, 3, "5.00")));

        assertThat(book.latestOnOrBefore(USD, BRL, DAY.minusDays(4))).isEmpty();
    }

    @Test
    void pairsAreDirectionalAndIndependent() {
        RateBook book = RateBook.of(BRL, List.of(quote(USD, BRL, 0, "5.00")));

        assertThat(book.latestOnOrBefore(BRL, USD, DAY)).isEmpty();
        assertThat(book.latestOnOrBefore(EUR, BRL, DAY)).isEmpty();
        assertThat(book.latestOnOrBefore(USD, EUR, DAY)).isEmpty();
    }

    @Test
    void anEmptyBookKnowsItsBaseAndHasNoQuotations() {
        RateBook book = RateBook.empty(EUR);

        assertThat(book.baseCurrency()).isEqualTo(EUR);
        assertThat(book.size()).isZero();
        assertThat(book.latestOnOrBefore(USD, BRL, DAY)).isEmpty();
    }

    @Test
    void sizeCountsEveryQuotation() {
        RateBook book = RateBook.of(BRL, List.of(
                quote(USD, BRL, 0, "5.00"), quote(USD, BRL, 1, "5.10"), quote(EUR, BRL, 0, "6.00")));

        assertThat(book.size()).isEqualTo(3);
    }

    @Test
    void twoQuotationsForTheSamePairAndDateAreRefused() {
        assertThatThrownBy(() -> RateBook.of(BRL, List.of(
                quote(USD, BRL, 0, "5.00"), quote(USD, BRL, 0, "5.10"))))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aQuotationNeedsTwoDifferentCurrenciesAndAPositiveRate() {
        assertThatThrownBy(() -> quote(USD, USD, 0, "1.00"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> quote(USD, BRL, 0, "0"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> quote(USD, BRL, 0, "-1.00"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
