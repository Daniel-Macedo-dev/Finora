package com.finora.api.exchangerate;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.JPY;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.settings.SettingsService;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * {@code GET /api/exchange-rates/convert}: a typed, owner-scoped answer. A
 * missing rate is a 200 with {@code RATE_MISSING} (product data, not an error),
 * and a missing rate never turns into the original amount, a 1:1 figure or zero.
 *
 * <p>Dates are derived from the injected business {@link Clock}, never from the
 * calendar: CI runs in UTC and a developer machine may not.
 */
class ExchangeRateConvertApiTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private SettingsService settings;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private TestUser alice;
    private TestUser bruno;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
        bruno = registerUser("Bruno");
    }

    private void rate(TestUser owner, CurrencyCode from, CurrencyCode to, int daysAgo,
            String rate) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, today.minusDays(daysAgo),
                new BigDecimal(rate), RateSource.MANUAL));
    }

    private MockHttpServletRequestBuilder convertRequest(TestUser as, String from, String to,
            String amount, String date) {
        MockHttpServletRequestBuilder request = get("/api/exchange-rates/convert")
                .cookie(as.session());
        if (from != null) {
            request.param("from", from);
        }
        if (to != null) {
            request.param("to", to);
        }
        if (amount != null) {
            request.param("amount", amount);
        }
        if (date != null) {
            request.param("date", date);
        }
        return request;
    }

    private ResultActions convert(TestUser as, String from, String to, String amount,
            String date) throws Exception {
        return mockMvc.perform(convertRequest(as, from, to, amount, date));
    }

    private ResultActions convert(TestUser as, String from, String to, String amount)
            throws Exception {
        return convert(as, from, to, amount, null);
    }

    // ── success ─────────────────────────────────────────────────────────

    @Test
    void convertsWithTheDirectRateOfTheDayAndReturnsTheRateAndItsDate() throws Exception {
        rate(alice, USD, BRL, 0, "5.4321");

        convert(alice, "USD", "BRL", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"))
                .andExpect(jsonPath("$.from").value("USD"))
                .andExpect(jsonPath("$.to").value("BRL"))
                .andExpect(jsonPath("$.amount").value(10.00))
                .andExpect(jsonPath("$.date").value(today.toString()))
                .andExpect(jsonPath("$.convertedAmount").value(54.32))
                .andExpect(jsonPath("$.appliedRate.direction").value("DIRECT"))
                // The rate is a decimal string: a JS number would lose digits.
                .andExpect(jsonPath("$.appliedRate.rate").value("5.4321000000"))
                .andExpect(jsonPath("$.appliedRate.rateDate").value(today.toString()))
                .andExpect(jsonPath("$.appliedRate.ageDays").value(0))
                .andExpect(jsonPath("$.appliedRate.stale").value(false))
                .andExpect(jsonPath("$.appliedRate.actionableBlocked").value(false))
                .andExpect(jsonPath("$.appliedRate.source").value("MANUAL"))
                .andExpect(jsonPath("$.missing").value(nullValue()));
    }

    @Test
    void anAbsentDateMeansTodayByTheClockSoTomorrowsQuotationIsIgnored() throws Exception {
        rate(alice, USD, BRL, 1, "5.00");
        rate(alice, USD, BRL, -1, "9.99");

        convert(alice, "USD", "BRL", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.date").value(today.toString()))
                .andExpect(jsonPath("$.convertedAmount").value(50.00))
                .andExpect(jsonPath("$.appliedRate.rateDate").value(today.minusDays(1).toString()))
                .andExpect(jsonPath("$.appliedRate.ageDays").value(1));
    }

    @Test
    void anExplicitDateSelectsTheQuotationOnOrBeforeThatDate() throws Exception {
        rate(alice, USD, BRL, 10, "5.00");
        rate(alice, USD, BRL, 0, "6.00");

        convert(alice, "USD", "BRL", "10.00", today.minusDays(4).toString())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.date").value(today.minusDays(4).toString()))
                .andExpect(jsonPath("$.convertedAmount").value(50.00))
                .andExpect(jsonPath("$.appliedRate.rateDate").value(today.minusDays(10).toString()))
                .andExpect(jsonPath("$.appliedRate.ageDays").value(6));
    }

    @Test
    void todayIsAnAcceptedDate() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");

        convert(alice, "USD", "BRL", "1.00", today.toString())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"));
    }

    @Test
    void anInverseQuotationIsDividedOnce() throws Exception {
        rate(alice, BRL, USD, 0, "7.0000000000");

        convert(alice, "USD", "BRL", "1000000000.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.convertedAmount").value(142857142.86))
                .andExpect(jsonPath("$.appliedRate.direction").value("INVERSE"))
                .andExpect(jsonPath("$.appliedRate.rate").value("0.1428571429"));
    }

    @Test
    void aCrossGoesThroughTheOwnersBaseCurrencyAndUsesTheOlderLegDate() throws Exception {
        rate(alice, USD, BRL, 2, "5.00");
        rate(alice, BRL, EUR, 9, "0.18");

        convert(alice, "USD", "EUR", "100.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"))
                .andExpect(jsonPath("$.convertedAmount").value(90.00))
                .andExpect(jsonPath("$.appliedRate.direction").value("CROSS"))
                .andExpect(jsonPath("$.appliedRate.rateDate").value(today.minusDays(9).toString()))
                .andExpect(jsonPath("$.appliedRate.stale").value(true))
                .andExpect(jsonPath("$.appliedRate.actionableBlocked").value(false));
    }

    @Test
    void theCrossUsesTheBaseCurrencyOfTheRequestingOwnerNotBrl() throws Exception {
        settings.forUser(bruno.id()).setBaseCurrency(EUR);
        // Both owners hold USD→BRL and BRL→JPY, but only Bruno's base is EUR.
        for (TestUser owner : new TestUser[] {alice, bruno}) {
            rate(owner, USD, BRL, 0, "5.00");
            rate(owner, BRL, JPY, 0, "28.00");
        }

        convert(alice, "USD", "JPY", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"))
                .andExpect(jsonPath("$.convertedAmount").value(1400));
        convert(bruno, "USD", "JPY", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"));
    }

    @Test
    void aJpyDestinationIsAWholeNumberOfYen() throws Exception {
        rate(alice, BRL, JPY, 0, "28.3333");

        convert(alice, "BRL", "JPY", "100.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.convertedAmount").value(2833));
    }

    @Test
    void aJpyOriginTakesWholeYenAndRoundsTheBrlResultToCents() throws Exception {
        rate(alice, JPY, BRL, 0, "0.0345");

        convert(alice, "JPY", "BRL", "5000")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.convertedAmount").value(172.50));
    }

    @Test
    void anOldQuotationStillConvertsAndIsFlaggedAndBlockedForVerdicts() throws Exception {
        rate(alice, USD, BRL, 31, "5.00");

        convert(alice, "USD", "BRL", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"))
                .andExpect(jsonPath("$.convertedAmount").value(50.00))
                .andExpect(jsonPath("$.appliedRate.ageDays").value(31))
                .andExpect(jsonPath("$.appliedRate.stale").value(true))
                .andExpect(jsonPath("$.appliedRate.actionableBlocked").value(true));
    }

    @Test
    void currencyCodesAreCaseInsensitive() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");

        convert(alice, "usd", "brl", "1.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.from").value("USD"))
                .andExpect(jsonPath("$.convertedAmount").value(5.00));
    }

    // ── RATE_MISSING is data, not an error ──────────────────────────────

    @Test
    void withoutAQuotationTheAnswerIsRateMissingAndCarriesNoValue() throws Exception {
        convert(alice, "USD", "BRL", "100.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"))
                .andExpect(jsonPath("$.convertedAmount").value(nullValue()))
                .andExpect(jsonPath("$.appliedRate").value(nullValue()))
                .andExpect(jsonPath("$.missing.from").value("USD"))
                .andExpect(jsonPath("$.missing.to").value("BRL"))
                .andExpect(jsonPath("$.missing.fromDate").value(today.toString()))
                .andExpect(jsonPath("$.missing.toDate").value(today.toString()));
    }

    @Test
    void aQuotationOnlyInTheFutureIsRateMissingNotTheFutureRate() throws Exception {
        rate(alice, USD, BRL, -2, "9.99");

        convert(alice, "USD", "BRL", "100.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"))
                .andExpect(jsonPath("$.convertedAmount").value(nullValue()));
    }

    @Test
    void aCrossWithOnlyOneLegIsRateMissing() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");

        convert(alice, "USD", "EUR", "100.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"))
                .andExpect(jsonPath("$.missing.from").value("USD"))
                .andExpect(jsonPath("$.missing.to").value("EUR"));
    }

    // ── owner isolation ─────────────────────────────────────────────────

    @Test
    void anotherOwnersQuotationsNeverAnswerThisOwner() throws Exception {
        rate(alice, USD, BRL, 0, "5.4321");

        convert(alice, "USD", "BRL", "10.00")
                .andExpect(jsonPath("$.availability").value("AVAILABLE"));
        convert(bruno, "USD", "BRL", "10.00")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"))
                .andExpect(jsonPath("$.convertedAmount").value(nullValue()));
    }

    @Test
    void eachOwnerGetsTheirOwnRateForTheSamePairAndDate() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");
        rate(bruno, USD, BRL, 0, "6.00");

        convert(alice, "USD", "BRL", "10.00").andExpect(jsonPath("$.convertedAmount").value(50.00));
        convert(bruno, "USD", "BRL", "10.00").andExpect(jsonPath("$.convertedAmount").value(60.00));
    }

    @Test
    void anotherOwnersFresherInverseOrLegDoesNotLeakIntoACross() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");
        rate(bruno, BRL, EUR, 0, "0.18");

        convert(alice, "USD", "EUR", "100.00")
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"));
    }

    @Test
    void theOwnerComesFromTheSessionNotFromARequestParameter() throws Exception {
        rate(bruno, USD, BRL, 0, "6.00");

        mockMvc.perform(convertRequest(alice, "USD", "BRL", "10.00", null)
                        .param("userId", String.valueOf(bruno.id())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"));
    }

    @Test
    void requiresAuthentication() throws Exception {
        mockMvc.perform(get("/api/exchange-rates/convert")
                        .param("from", "USD").param("to", "BRL").param("amount", "1.00"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void convertingNeverWritesToTheLedger() throws Exception {
        rate(alice, USD, BRL, 0, "5.00");
        long before = rates.count();

        convert(alice, "USD", "BRL", "10.00").andExpect(status().isOk());
        convert(alice, "USD", "EUR", "10.00").andExpect(status().isOk());

        assertThat(rates.count()).isEqualTo(before);
    }

    // ── validation (RFC 9457, 422 with a code) ──────────────────────────

    private void assertUnprocessable(ResultActions result, String code) throws Exception {
        result.andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value(code))
                .andExpect(jsonPath("$.status").value(422))
                .andExpect(jsonPath("$.type").value("https://finora.app/errors/business-rule"));
    }

    @Test
    void anAmountOfZeroIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "USD", "BRL", "0"), "EXCHANGE_RATE_AMOUNT_INVALID");
        assertUnprocessable(convert(alice, "USD", "BRL", "0.00"), "EXCHANGE_RATE_AMOUNT_INVALID");
    }

    @Test
    void aNegativeAmountIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "USD", "BRL", "-5.00"),
                "EXCHANGE_RATE_AMOUNT_INVALID");
    }

    @Test
    void anAmountAboveTheCeilingIsRefusedAndTheCeilingItselfIsAccepted() throws Exception {
        assertUnprocessable(convert(alice, "USD", "BRL", "1000000000000.00"),
                "EXCHANGE_RATE_AMOUNT_INVALID");
        rate(alice, USD, BRL, 0, "5.00");

        convert(alice, "USD", "BRL", "999999999999.99")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("AVAILABLE"));
    }

    @Test
    void moreFractionDigitsThanTheOriginCurrencyHasIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "JPY", "BRL", "100.50"), "CURRENCY_FRACTION_INVALID");
        assertUnprocessable(convert(alice, "USD", "BRL", "10.005"), "CURRENCY_FRACTION_INVALID");
    }

    @Test
    void sameCurrencyIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "USD", "USD", "10.00"),
                "EXCHANGE_RATE_SAME_CURRENCY");
        assertUnprocessable(convert(alice, "usd", "USD", "10.00"),
                "EXCHANGE_RATE_SAME_CURRENCY");
    }

    @Test
    void aCurrencyOutsideTheCatalogueIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "XXX", "BRL", "10.00"), "CURRENCY_UNSUPPORTED");
        assertUnprocessable(convert(alice, "USD", "ZZZ", "10.00"), "CURRENCY_UNSUPPORTED");
    }

    @Test
    void aDateAfterTodayByTheClockIsRefused() throws Exception {
        assertUnprocessable(convert(alice, "USD", "BRL", "10.00", today.plusDays(1).toString()),
                "EXCHANGE_RATE_FUTURE_DATE");
    }

    @Test
    void aDateBelowTheStorableFloorIsRefusedNotAServerError() throws Exception {
        for (String tooOld : new String[] {"0000-01-01", "0000-12-31", "-5000-01-01"}) {
            assertUnprocessable(convert(alice, "USD", "BRL", "10.00", tooOld),
                    "EXCHANGE_RATE_DATE_TOO_OLD");
        }
    }

    @Test
    void theOldestStorableDateStillAnswers() throws Exception {
        convert(alice, "USD", "BRL", "10.00", ExchangeRateDates.OLDEST.toString())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.availability").value("RATE_MISSING"));
    }

    @Test
    void missingOrMalformedParametersAreA400ProblemNotAServerError() throws Exception {
        convert(alice, null, "BRL", "10.00").andExpect(status().isBadRequest());
        convert(alice, "USD", null, "10.00").andExpect(status().isBadRequest());
        convert(alice, "USD", "BRL", null).andExpect(status().isBadRequest());
        convert(alice, "USD", "BRL", "abc").andExpect(status().isBadRequest());
        convert(alice, "USD", "BRL", "10.00", "15/06/2026").andExpect(status().isBadRequest());
        convert(alice, "USD", "BRL", "10.00", "not-a-date")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));
    }
}
