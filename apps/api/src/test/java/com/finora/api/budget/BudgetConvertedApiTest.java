package com.finora.api.budget;

import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;

/**
 * Budgets converted into the owner's base currency (RF-10) and the
 * {@code RATE_STALE} verdict withheld on a rate older than 30 days (RF-18).
 *
 * <p>Every date is derived from the injected business {@link Clock} and then
 * pinned to a <em>closed past month</em>, so the card conversion date
 * ({@code min(end of month, today)}) is the same on every run and in every
 * time zone.
 */
class BudgetConvertedApiTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    private YearMonth month;
    private TestUser user;
    private Long foodId;

    @BeforeEach
    void setUp() throws Exception {
        month = YearMonth.from(LocalDate.now(clock)).minusMonths(2);
        user = registerUser();
        foodId = categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    private LocalDate day(int dayOfMonth) {
        return month.atDay(dayOfMonth);
    }

    private void rate(TestUser owner, CurrencyCode from, CurrencyCode to, LocalDate date,
            String rate) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, date, new BigDecimal(rate),
                RateSource.MANUAL));
    }

    private void createBudget(TestUser owner, Long categoryId, String limit) throws Exception {
        mockMvc.perform(post("/api/budgets")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"month": "%s", "categoryId": %d, "limitAmount": %s}
                                """.formatted(month, categoryId, limit)))
                .andExpect(status().isCreated());
    }

    private void expense(TestUser owner, Long categoryId, String amount, LocalDate date,
            String currency) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": %s, "description": "Mercado",
                                 "date": "%s", "categoryId": %d, "currency": "%s"}
                                """.formatted(amount, date, categoryId, currency)))
                .andExpect(status().isCreated());
    }

    private ResultActions summary(TestUser owner) throws Exception {
        return mockMvc.perform(get("/api/budgets")
                        .cookie(owner.session()).param("month", month.toString()))
                .andExpect(status().isOk());
    }

    private ResultActions insights(TestUser owner) throws Exception {
        return mockMvc.perform(get("/api/insights")
                        .cookie(owner.session()).param("month", month.toString()))
                .andExpect(status().isOk());
    }

    private ResultActions dashboard(TestUser owner) throws Exception {
        return mockMvc.perform(get("/api/dashboard")
                        .cookie(owner.session()).param("month", month.toString()))
                .andExpect(status().isOk());
    }

    private void setBaseCurrency(TestUser owner, CurrencyCode currency) throws Exception {
        mockMvc.perform(put("/api/settings")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "%s", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """.formatted(currency.name())))
                .andExpect(status().isOk());
    }

    /**
     * A one-installment card purchase in {@code currency}. Card spend is not a
     * transaction, so it reaches the budgets without also triggering the
     * insight rules that read the month's transactions.
     */
    private void cardSpend(TestUser owner, CurrencyCode currency, String amount, Long categoryId)
            throws Exception {
        String cardResponse = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Card %s", "brand": "VISA", "creditLimit": 5000.00,
                                 "closingDay": 25, "dueDay": 28, "currency": "%s"}
                                """.formatted(currency, currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long cardId = objectMapper.readTree(cardResponse).get("id").asLong();
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "totalAmount": %s,
                                 "purchaseDate": "%s", "installmentCount": 1,
                                 "categoryId": %d}
                                """.formatted(amount, day(5), categoryId)))
                .andExpect(status().isCreated());
    }

    // ── RF-10 ───────────────────────────────────────────────────────────

    @Test
    void aForeignSpendWithARateOnEverySpendDayIsConvertedAndGetsAStatus() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "550.00", day(3), "BRL");
        expense(user, foodId, "20.00", day(5), "USD");
        expense(user, foodId, "30.00", day(10), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(10), "6.00");

        // Each (date, currency) group is converted at its own day's rate:
        // 550 + 20 x 5 + 30 x 6 = 830 (83% of 1000: WARNING).
        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("WARNING"))
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(830.00))
                .andExpect(jsonPath("$.budgets[0].remainingAmount").value(170.00))
                .andExpect(jsonPath("$.budgets[0].percentUsed").value(83.0))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.status")
                        .value("COMPLETE"))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.amount").value(830.00))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.currency")
                        .value("BRL"))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates",
                        hasSize(2)))
                // The native view is untouched: the foreign spend stays foreign.
                .andExpect(jsonPath("$.budgets[0].consumedTotals.byCurrency[1].currency")
                        .value("USD"))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.byCurrency[1].amount")
                        .value(50.00))
                .andExpect(jsonPath("$.consumedTotals.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.consumedTotals.converted.amount").value(830.00))
                .andExpect(jsonPath("$.incompleteCount").value(0))
                .andExpect(jsonPath("$.staleCount").value(0))
                .andExpect(jsonPath("$.warningCount").value(1))
                .andExpect(jsonPath("$.totalConsumed").value(830.00))
                .andExpect(jsonPath("$.totalRemaining").value(170.00))
                .andExpect(jsonPath("$.percentUsed").value(83.0));
    }

    @Test
    void theSingleBudgetReadAgreesWithTheSummary() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "100.00", day(5), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");

        String body = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        long id = objectMapper.readTree(body).get("budgets").get(0).get("id").asLong();

        mockMvc.perform(get("/api/budgets/{id}", id).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("HEALTHY"))
                .andExpect(jsonPath("$.consumedAmount").value(500.00))
                .andExpect(jsonPath("$.remainingAmount").value(500.00))
                .andExpect(jsonPath("$.percentUsed").value(50.0))
                .andExpect(jsonPath("$.consumedTotals.converted.status").value("COMPLETE"));
    }

    @Test
    void aConvertedSpendCanExceedTheLimit() throws Exception {
        createBudget(user, foodId, "500.00");
        expense(user, foodId, "100.00", day(3), "BRL");
        expense(user, foodId, "100.00", day(5), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("EXCEEDED"))
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(600.00))
                .andExpect(jsonPath("$.budgets[0].percentUsed").value(120.0))
                .andExpect(jsonPath("$.exceededCount").value(1));
    }

    @Test
    void oneSpendDayWithoutARateBringsTheBudgetBackToIncomplete() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "400.00", day(3), "BRL");
        expense(user, foodId, "20.00", day(5), "USD");
        expense(user, foodId, "30.00", day(10), "USD");
        // A quotation dated after the first spend does not serve it (rule 1):
        // day 5 has none, day 10 has one.
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(7), "5.00");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("INCOMPLETE"))
                // The known base part is reported, never presented as a total.
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(400.00))
                .andExpect(jsonPath("$.budgets[0].remainingAmount").doesNotExist())
                .andExpect(jsonPath("$.budgets[0].percentUsed").doesNotExist())
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.status")
                        .value("PARTIAL"))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.amount")
                        .value(nullValue()))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.missing[0].from")
                        .value("USD"))
                .andExpect(jsonPath("$.incompleteCount").value(1))
                .andExpect(jsonPath("$.staleCount").value(0))
                .andExpect(jsonPath("$.totalRemaining").doesNotExist())
                .andExpect(jsonPath("$.percentUsed").doesNotExist());
    }

    @Test
    void aBaseOnlyBudgetCarriesNoConvertedTotal() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "400.00", day(3), "BRL");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("HEALTHY"))
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(400.00))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted")
                        .value(nullValue()));
    }

    @Test
    void aCardInstallmentIsConvertedAtTheEndOfItsReferenceMonth() throws Exception {
        String cardResponse = mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Card USD", "brand": "VISA", "creditLimit": 5000.00,
                                 "closingDay": 25, "dueDay": 28, "currency": "USD"}
                                """))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long cardId = objectMapper.readTree(cardResponse).get("id").asLong();

        createBudget(user, foodId, "1000.00");
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Groceries", "totalAmount": 100.00,
                                 "purchaseDate": "%s", "installmentCount": 1,
                                 "categoryId": %d}
                                """.formatted(day(5), foodId)))
                .andExpect(status().isCreated());
        // The purchase day's rate (5.00) does not apply: the card charge is
        // recognized per reference month and converted at the month's end.
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atEndOfMonth(), "6.00");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("HEALTHY"))
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(600.00))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates[0].rateDate")
                        .value(month.atEndOfMonth().toString()));
    }

    // ── RF-18 ───────────────────────────────────────────────────────────

    /** Age in days of the rate used, whether it warns, whether it withholds the verdict. */
    @ParameterizedTest(name = "a rate aged {0} days: stale={1}, blocked={2}")
    @CsvSource({
            "7,  false, false",
            "8,  true,  false",
            "30, true,  false",
            "31, true,  true",
    })
    void aRateOlderThanThirtyDaysWithholdsTheVerdictButKeepsTheValues(int ageDays,
            boolean stale, boolean blocked) throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "100.00", day(20), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(20).minusDays(ageDays), "5.00");

        ResultActions result = summary(user)
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.status")
                        .value("COMPLETE"))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates[0].ageDays")
                        .value(ageDays))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates[0].stale")
                        .value(stale))
                .andExpect(jsonPath(
                        "$.budgets[0].consumedTotals.converted.appliedRates[0].actionableBlocked")
                        .value(blocked))
                // The values stay visible in every case.
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(500.00))
                .andExpect(jsonPath("$.budgets[0].remainingAmount").value(500.00))
                .andExpect(jsonPath("$.budgets[0].percentUsed").value(50.0));
        if (blocked) {
            result.andExpect(jsonPath("$.budgets[0].status").value("RATE_STALE"))
                    .andExpect(jsonPath("$.staleCount").value(1))
                    // A summary with a stale budget is neither healthy nor complete.
                    .andExpect(jsonPath("$.totalRemaining").doesNotExist())
                    .andExpect(jsonPath("$.percentUsed").doesNotExist());
        } else {
            result.andExpect(jsonPath("$.budgets[0].status").value("HEALTHY"))
                    .andExpect(jsonPath("$.staleCount").value(0))
                    .andExpect(jsonPath("$.totalRemaining").value(500.00));
        }
    }

    @Test
    void aStaleBudgetIsNeverCountedAsExceededOrWarning() throws Exception {
        Long transportId = categoryId(user, "Transporte", CategoryType.EXPENSE);
        createBudget(user, foodId, "100.00");
        createBudget(user, transportId, "100.00");
        // Both would be EXCEEDED (500 of 100) on a fresh rate.
        expense(user, foodId, "100.00", day(20), "USD");
        expense(user, transportId, "100.00", day(20), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(20).minusDays(31), "5.00");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("RATE_STALE"))
                .andExpect(jsonPath("$.budgets[1].status").value("RATE_STALE"))
                .andExpect(jsonPath("$.budgets[0].percentUsed").value(500.0))
                .andExpect(jsonPath("$.staleCount").value(2))
                .andExpect(jsonPath("$.exceededCount").value(0))
                .andExpect(jsonPath("$.warningCount").value(0))
                .andExpect(jsonPath("$.incompleteCount").value(0));
    }

    @Test
    void aMissingRateWinsOverAStaleOne() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "100.00", day(20), "USD");
        expense(user, foodId, "100.00", day(20), "EUR");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(20).minusDays(31), "5.00");
        // EUR has no rate at all.

        summary(user)
                .andExpect(jsonPath("$.budgets[0].status").value("INCOMPLETE"))
                .andExpect(jsonPath("$.budgets[0].remainingAmount").doesNotExist())
                .andExpect(jsonPath("$.budgets[0].percentUsed").doesNotExist())
                .andExpect(jsonPath("$.incompleteCount").value(1))
                .andExpect(jsonPath("$.staleCount").value(0));
    }

    // ── consumers of the converted total ────────────────────────────────

    @Test
    void aStaleBudgetOverItsLimitRaisesNoAlertAndBlamesNoCurrency() throws Exception {
        createBudget(user, foodId, "100.00");
        // 100 USD x 5 = 500 against a limit of 100: EXCEEDED on a fresh rate.
        cardSpend(user, CurrencyCode.USD, "100.00", foodId);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atEndOfMonth().minusDays(31), "5.00");

        summary(user).andExpect(jsonPath("$.budgets[0].status").value("RATE_STALE"));

        insights(user)
                .andExpect(jsonPath("$.insights[?(@.type == 'BUDGET_EXCEEDED')]").doesNotExist())
                .andExpect(jsonPath("$.insights[?(@.type == 'BUDGET_NEAR_LIMIT')]").doesNotExist())
                .andExpect(jsonPath("$.aggregateCoverage.complete").value(false))
                .andExpect(jsonPath("$.aggregateCoverage.unavailableRules")
                        .value(hasItem("BUDGET_STATUS")))
                // The rate exists, it is only old: no currency is missing.
                .andExpect(jsonPath("$.aggregateCoverage.missingCurrencies", hasSize(0)));
    }

    @Test
    void anIncompleteBudgetNamesOnlyTheCurrencyThatLacksARate() throws Exception {
        createBudget(user, foodId, "1000.00");
        cardSpend(user, CurrencyCode.USD, "100.00", foodId);
        cardSpend(user, CurrencyCode.EUR, "50.00", foodId);
        // USD converts; EUR has no quotation at all.
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atEndOfMonth(), "5.00");

        summary(user).andExpect(jsonPath("$.budgets[0].status").value("INCOMPLETE"));

        insights(user)
                .andExpect(jsonPath("$.aggregateCoverage.unavailableRules")
                        .value(hasItem("BUDGET_STATUS")))
                .andExpect(jsonPath("$.aggregateCoverage.missingCurrencies")
                        .value(contains("EUR")));
    }

    @Test
    void theDashboardCountsTheStaleBudgets() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "100.00", day(20), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(20).minusDays(31), "5.00");

        dashboard(user)
                .andExpect(jsonPath("$.budgets.staleCount").value(1))
                .andExpect(jsonPath("$.budgets.incompleteCount").value(0))
                .andExpect(jsonPath("$.budgets.exceededCount").value(0));
    }

    // ── rounding and rate listing ───────────────────────────────────────

    @Test
    void aConvertedTotalInAZeroDecimalBaseIsNotRenormalizedToTwoPlaces() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        createBudget(user, foodId, "100000");
        expense(user, foodId, "20.00", day(5), "USD");
        // 20 x 141.6666 = 2833.332: one rounding, to the yen.
        rate(user, CurrencyCode.USD, CurrencyCode.JPY, day(5), "141.6666");

        String body = summary(user)
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.currency").value("JPY"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        JsonNode amount = objectMapper.readTree(body)
                .at("/budgets/0/consumedTotals/converted/amount");
        assertEquals(0, amount.decimalValue().compareTo(new BigDecimal("2833")));
        // A whole number on the wire: "2833", not "2833.00".
        assertTrue(amount.isIntegralNumber(), "the yen amount has no decimal places: " + amount);
    }

    @Test
    void aYenBaseSerializesTheWholeBudgetTripletAndTheSummaryWithoutCents() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        createBudget(user, foodId, "2833");
        expense(user, foodId, "1000", day(3), "JPY");
        expense(user, foodId, "20.00", day(5), "USD");
        // 20 x 141.65 = 2833 yen on top of the 1000 spent in yen.
        rate(user, CurrencyCode.USD, CurrencyCode.JPY, day(5), "141.65");

        String raw = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        // The response scale is the currency's fraction digits: yen has none.
        assertRawNumber(raw, "limitAmount", "2833");
        assertRawNumber(raw, "consumedAmount", "3833");
        assertRawNumber(raw, "remainingAmount", "-1000");
        assertRawNumber(raw, "totalLimit", "2833");
        assertRawNumber(raw, "totalConsumed", "3833");
        assertRawNumber(raw, "totalRemaining", "-1000");
    }

    @Test
    void aBrlBaseKeepsTwoDigitsOnTheWholeBudgetTripletAndTheSummary() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "250.00", day(3), "BRL");

        String raw = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        assertRawNumber(raw, "limitAmount", "1000.00");
        assertRawNumber(raw, "consumedAmount", "250.00");
        assertRawNumber(raw, "remainingAmount", "750.00");
        assertRawNumber(raw, "totalLimit", "1000.00");
        assertRawNumber(raw, "totalConsumed", "250.00");
        assertRawNumber(raw, "totalRemaining", "750.00");
    }

    @Test
    void aYenOnlySpendKeepsTheNestedConsumedTotalsWithoutCents() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        createBudget(user, foodId, "5000");
        expense(user, foodId, "1000", day(3), "JPY");

        String raw = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        for (String totals : consumedTotalsOfSummaryAndFirstBudget(raw)) {
            assertEquals("1000", rawAmountOf(totals, "JPY"), totals);
            assertRawNumber(totals, "nativeTotal", "1000");
            assertRawNumber(totals, "baseTotal", "1000");
        }
    }

    @Test
    void aMixedYenAndDollarSpendScalesEachNestedAmountToItsOwnCurrency() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        createBudget(user, foodId, "5000");
        expense(user, foodId, "1000", day(3), "JPY");
        expense(user, foodId, "20.00", day(5), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.JPY, day(5), "141.65");

        String raw = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        for (String totals : consumedTotalsOfSummaryAndFirstBudget(raw)) {
            assertEquals("1000", rawAmountOf(totals, "JPY"), totals);
            assertEquals("20.00", rawAmountOf(totals, "USD"), totals);
        }
    }

    @Test
    void aBrlSpendKeepsTwoDigitsOnTheNestedConsumedTotals() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "250.00", day(3), "BRL");

        String raw = summary(user).andReturn().getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        for (String totals : consumedTotalsOfSummaryAndFirstBudget(raw)) {
            assertEquals("250.00", rawAmountOf(totals, "BRL"), totals);
            assertRawNumber(totals, "nativeTotal", "250.00");
            assertRawNumber(totals, "baseTotal", "250.00");
        }
    }

    /** The raw text of the summary's {@code consumedTotals} and of the first budget's. */
    private static java.util.List<String> consumedTotalsOfSummaryAndFirstBudget(String body) {
        int budgets = body.indexOf("\"budgets\":[");
        assertTrue(budgets > 0, "budgets present in " + body);
        return java.util.List.of(
                consumedTotalsIn(body.substring(0, budgets)),
                consumedTotalsIn(body.substring(budgets)));
    }

    private static String consumedTotalsIn(String part) {
        int start = part.indexOf("\"consumedTotals\":{");
        assertTrue(start >= 0, "consumedTotals present in " + part);
        int end = part.indexOf("\"converted\"", start);
        return part.substring(start, end < 0 ? part.length() : end);
    }

    private static String rawAmountOf(String totals, String currency) {
        java.util.regex.Matcher found = java.util.regex.Pattern
                .compile("\\{\"amount\":(-?[0-9.]+),\"currency\":\"" + currency + "\"\\}")
                .matcher(totals);
        assertTrue(found.find(), currency + " entry is present in " + totals);
        return found.group(1);
    }

    /** The field's raw JSON number text, so a scale that numeric equality ignores still fails. */
    private static void assertRawNumber(String body, String field, String expected) {
        java.util.regex.Matcher found = java.util.regex.Pattern
                .compile("\"" + field + "\":(-?[0-9.]+)").matcher(body);
        assertTrue(found.find(), field + " is present in " + body);
        assertEquals(expected, found.group(1), field + " raw JSON number in " + body);
    }

    @Test
    void oneQuotationServingSeveralSpendDaysIsListedOnceWithItsOldestAge() throws Exception {
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "10.00", day(20), "USD");
        expense(user, foodId, "10.00", day(25), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");

        // The same quotation, read 15 and 20 days after it was made.
        summary(user)
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates",
                        hasSize(1)))
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates[0].ageDays")
                        .value(20))
                .andExpect(jsonPath("$.consumedTotals.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.consumedTotals.converted.appliedRates[0].ageDays")
                        .value(20));
    }

    @Test
    void theRollUpListsAQuotationUsedByTwoCategoriesOnce() throws Exception {
        Long transportId = categoryId(user, "Transporte", CategoryType.EXPENSE);
        createBudget(user, foodId, "1000.00");
        createBudget(user, transportId, "1000.00");
        expense(user, foodId, "10.00", day(20), "USD");
        expense(user, transportId, "10.00", day(25), "USD");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");

        summary(user)
                .andExpect(jsonPath("$.budgets[0].consumedTotals.converted.appliedRates",
                        hasSize(1)))
                .andExpect(jsonPath("$.budgets[1].consumedTotals.converted.appliedRates",
                        hasSize(1)))
                .andExpect(jsonPath("$.consumedTotals.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.consumedTotals.converted.appliedRates[0].ageDays")
                        .value(20));
    }

    // ── ownership ───────────────────────────────────────────────────────

    @Test
    void anotherOwnersBudgetsAndRatesNeverReachMine() throws Exception {
        // Mine: foreign spend and no rate of my own.
        createBudget(user, foodId, "1000.00");
        expense(user, foodId, "100.00", day(5), "USD");

        TestUser other = registerUser();
        Long otherFood = categoryId(other, "Alimentação", CategoryType.EXPENSE);
        createBudget(other, otherFood, "1000.00");
        expense(other, otherFood, "100.00", day(5), "USD");
        rate(other, CurrencyCode.USD, CurrencyCode.BRL, day(5), "5.00");

        // Their rate does not convert my spend.
        summary(user)
                .andExpect(jsonPath("$.budgets", hasSize(1)))
                .andExpect(jsonPath("$.budgets[0].status").value("INCOMPLETE"))
                .andExpect(jsonPath("$.incompleteCount").value(1));

        // And my spend does not touch theirs.
        summary(other)
                .andExpect(jsonPath("$.budgets", hasSize(1)))
                .andExpect(jsonPath("$.budgets[0].status").value("HEALTHY"))
                .andExpect(jsonPath("$.budgets[0].consumedAmount").value(500.00))
                .andExpect(jsonPath("$.incompleteCount").value(0));
    }
}
