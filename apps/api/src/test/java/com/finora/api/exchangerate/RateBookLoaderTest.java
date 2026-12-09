package com.finora.api.exchangerate;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.JPY;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * The loader turns an owner's stored quotations into a {@link RateBook}. Dates
 * are relative to the injected {@link Clock}, never to the calendar.
 */
class RateBookLoaderTest extends AbstractIntegrationTest {

    @Autowired
    private RateBookLoader loader;

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private Long alice;
    private Long bruno;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice").id();
        bruno = registerUser("Bruno").id();
    }

    private void save(Long owner, CurrencyCode from, CurrencyCode to, int daysAgo, String rate,
            RateSource source) {
        rates.saveAndFlush(new ExchangeRate(owner, from, to, today.minusDays(daysAgo),
                new BigDecimal(rate), source));
    }

    private void save(Long owner, CurrencyCode from, CurrencyCode to, int daysAgo, String rate) {
        save(owner, from, to, daysAgo, rate, RateSource.MANUAL);
    }

    private RateBook.Quote latest(RateBook book, CurrencyCode from, CurrencyCode to,
            LocalDate asOf) {
        return book.latestOnOrBefore(from, to, asOf).orElseThrow();
    }

    @Test
    void loadAsOfKeepsTheNewestQuotationOnOrBeforeTheDateWithItsSourceAndDate() {
        save(alice, USD, BRL, 10, "5.00");
        save(alice, USD, BRL, 2, "5.30", RateSource.CSV_IMPORT);
        save(alice, USD, BRL, -3, "9.99");

        RateBook book = loader.loadAsOf(alice, BRL, Set.of(USD), today);

        RateBook.Quote quote = latest(book, USD, BRL, today);
        assertThat(quote.rate()).isEqualByComparingTo("5.30");
        assertThat(quote.rateDate()).isEqualTo(today.minusDays(2));
        assertThat(quote.source()).isEqualTo(RateSource.CSV_IMPORT);
        assertThat(book.baseCurrency()).isEqualTo(BRL);
        assertThat(book.size()).as("only the newest on or before the date").isEqualTo(1);
    }

    @Test
    void theBaseCurrencyIsAlwaysLoadedSoACrossCanBeBuilt() {
        save(alice, USD, BRL, 0, "5.00");
        save(alice, BRL, EUR, 0, "0.18");

        RateBook book = loader.loadAsOf(alice, BRL, Set.of(USD, EUR), today);

        assertThat(book.size()).isEqualTo(2);
        assertThat(new CurrencyConverter()
                .convert(book, new BigDecimal("100.00"), USD, EUR, today))
                .isInstanceOf(ConversionResult.Converted.class);
    }

    @Test
    void aPairOutsideTheRequestedCurrenciesIsNotLoaded() {
        save(alice, USD, BRL, 0, "5.00");
        save(alice, USD, JPY, 0, "150");
        save(alice, EUR, BRL, 0, "6.00");

        RateBook book = loader.loadAsOf(alice, BRL, Set.of(USD), today);

        assertThat(book.latestOnOrBefore(USD, BRL, today)).isPresent();
        assertThat(book.latestOnOrBefore(USD, JPY, today)).isEmpty();
        assertThat(book.latestOnOrBefore(EUR, BRL, today)).isEmpty();
    }

    @Test
    void anEmptyCurrencySetStillLoadsWithoutAnEmptyInClause() {
        save(alice, USD, BRL, 0, "5.00");

        RateBook book = loader.loadAsOf(alice, BRL, Set.of(), today);

        assertThat(book.size()).isZero();
        assertThat(book.baseCurrency()).isEqualTo(BRL);
    }

    @Test
    void loadWindowReturnsTheRateInForceAtTheStartPlusEveryRateInsideThePeriod() {
        save(alice, USD, BRL, 20, "4.80");
        save(alice, USD, BRL, 10, "5.00");
        save(alice, USD, BRL, 3, "5.30");
        save(alice, USD, BRL, -2, "9.99");

        RateBook book = loader.loadWindow(alice, BRL, Set.of(USD), today.minusDays(5), today);

        assertThat(book.size()).isEqualTo(2);
        // The one in force at the start of the window resolves its first days...
        assertThat(latest(book, USD, BRL, today.minusDays(5)).rate()).isEqualByComparingTo("5.00");
        // ...an older one is not loaded, and neither is one after the window.
        assertThat(book.latestOnOrBefore(USD, BRL, today.minusDays(15))).isEmpty();
        assertThat(latest(book, USD, BRL, today).rate()).isEqualByComparingTo("5.30");
    }

    @Test
    void loadWindowRefusesAnInvertedPeriod() {
        assertThatThrownBy(() -> loader.loadWindow(
                alice, BRL, Set.of(USD), today, today.minusDays(1)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void anOldQuotationIsLoadedWithoutAnyAgeCutoff() {
        save(alice, USD, BRL, 400, "4.00");

        RateBook book = loader.loadAsOf(alice, BRL, Set.of(USD), today);

        assertThat(latest(book, USD, BRL, today).rateDate()).isEqualTo(today.minusDays(400));
    }

    @Test
    void loadUpToLoadsTheWholeHistoryNotAfterTheDate() {
        save(alice, USD, BRL, 20, "4.80");
        save(alice, USD, BRL, 10, "5.00");
        save(alice, USD, BRL, -2, "9.99");

        RateBook book = loader.loadUpTo(alice, BRL, Set.of(USD), today);

        assertThat(book.size()).isEqualTo(2);
        assertThat(latest(book, USD, BRL, today.minusDays(15)).rate()).isEqualByComparingTo("4.80");
        assertThat(latest(book, USD, BRL, today).rate()).isEqualByComparingTo("5.00");
    }

    @Test
    void everyLoadingMethodReturnsOnlyTheOwnersQuotations() {
        save(alice, USD, BRL, 0, "5.00");
        save(bruno, USD, BRL, 0, "6.00");
        save(bruno, USD, BRL, 1, "6.10");
        save(bruno, BRL, EUR, 0, "0.20");

        RateBook asOf = loader.loadAsOf(alice, BRL, Set.of(USD, EUR), today);
        RateBook window = loader.loadWindow(alice, BRL, Set.of(USD, EUR), today.minusDays(5), today);
        RateBook upTo = loader.loadUpTo(alice, BRL, Set.of(USD, EUR), today);

        for (RateBook book : new RateBook[] {asOf, window, upTo}) {
            assertThat(book.size()).isEqualTo(1);
            assertThat(latest(book, USD, BRL, today).rate()).isEqualByComparingTo("5.00");
            assertThat(book.latestOnOrBefore(BRL, EUR, today)).isEmpty();
        }
    }
}
