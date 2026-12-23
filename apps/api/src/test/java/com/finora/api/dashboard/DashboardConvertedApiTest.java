package com.finora.api.dashboard;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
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
import tools.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * FX-S5: the dashboard and the account balances carry a {@code converted} total
 * next to every native one. Dates are derived from the injected business
 * {@link Clock}, never from the calendar: CI runs in UTC and a developer machine
 * may not. All flows live in the month before the current one, so every date is
 * in the past whatever day the suite runs.
 */
class DashboardConvertedApiTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private YearMonth month;
    private YearMonth previous;
    private TestUser alice;
    private TestUser bruno;
    private Long aliceSalary;
    private Long aliceFood;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today).minusMonths(1);
        previous = month.minusMonths(1);
        alice = registerUser("Alice");
        bruno = registerUser("Bruno");
        aliceSalary = categoryId(alice, "Salário", CategoryType.INCOME);
        aliceFood = categoryId(alice, "Alimentação", CategoryType.EXPENSE);
    }

    // ── helpers ─────────────────────────────────────────────────────────

    private void rate(TestUser owner, CurrencyCode from, CurrencyCode to, LocalDate date,
            String rate) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, date, new BigDecimal(rate),
                RateSource.MANUAL));
    }

    private void transaction(TestUser owner, String type, String amount, LocalDate date,
            Long categoryId, String currency) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "%s", "amount": %s, "description": "Teste",
                                 "date": "%s", "categoryId": %d, "currency": "%s"}
                                """.formatted(type, amount, date, categoryId, currency)))
                .andExpect(status().isCreated());
    }

    private long account(TestUser owner, String name, String currency, String opening)
            throws Exception {
        String response = mockMvc.perform(post("/api/accounts")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": %s,
                                 "currency": "%s"}
                                """.formatted(name, opening, currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private org.springframework.test.web.servlet.ResultActions dashboard(TestUser owner,
            YearMonth forMonth) throws Exception {
        return mockMvc.perform(get("/api/dashboard").cookie(owner.session())
                .param("month", forMonth.toString()));
    }

    private org.springframework.test.web.servlet.ResultActions dashboard(TestUser owner)
            throws Exception {
        return dashboard(owner, month);
    }

    // ── flows converted by the day of each transaction ──────────────────

    @Test
    void incomeExpenseAndResultAreConvertedAtTheRateOfEachDay() throws Exception {
        rate(alice, USD, BRL, previous.atDay(1), "4.00");
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        rate(alice, USD, BRL, month.atDay(8), "6.00");
        transaction(alice, "INCOME", "1000.00", month.atDay(5), aliceSalary, "BRL");
        transaction(alice, "INCOME", "100.00", month.atDay(5), aliceSalary, "USD");
        transaction(alice, "INCOME", "100.00", month.atDay(10), aliceSalary, "USD");
        transaction(alice, "EXPENSE", "50.00", month.atDay(10), aliceFood, "USD");
        transaction(alice, "EXPENSE", "50.00", previous.atDay(10), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                // 1000 + 100 × 5.00 (rate of day 1) + 100 × 6.00 (rate of day 8).
                .andExpect(jsonPath("$.income.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.income.converted.currency").value("BRL"))
                .andExpect(jsonPath("$.income.converted.amount").value(2100.00))
                .andExpect(jsonPath("$.income.converted.appliedRates", hasSize(2)))
                .andExpect(jsonPath("$.income.converted.appliedRates[0].from").value("USD"))
                .andExpect(jsonPath("$.income.converted.appliedRates[0].rate")
                        .value("5.0000000000"))
                .andExpect(jsonPath("$.income.converted.appliedRates[0].rateDate")
                        .value(month.atDay(1).toString()))
                .andExpect(jsonPath("$.income.converted.appliedRates[1].rate")
                        .value("6.0000000000"))
                .andExpect(jsonPath("$.income.converted.missing", hasSize(0)))
                // 50 USD on day 10 at 6.00.
                .andExpect(jsonPath("$.expense.converted.amount").value(300.00))
                // The result is the difference of the two rounded totals.
                .andExpect(jsonPath("$.monthResult.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(1800.00))
                // The previous month is converted at ITS own day-10 rate (4.00).
                .andExpect(jsonPath("$.previousMonthExpense.converted.amount").value(200.00))
                // Ratios come from the API once the converted totals are complete.
                .andExpect(jsonPath("$.savingsRate").value(85.7))
                .andExpect(jsonPath("$.expenseVariationPercent").value(50.0))
                // Nothing native changes meaning: still a mixed set with no base total.
                .andExpect(jsonPath("$.income.baseTotal").doesNotExist())
                .andExpect(jsonPath("$.income.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.income.byCurrency[0].amount").value(1000.00))
                .andExpect(jsonPath("$.income.byCurrency[1].currency").value("USD"))
                .andExpect(jsonPath("$.income.byCurrency[1].amount").value(200.00));
    }

    @Test
    void aBaseCurrencyOnlyMonthHasACompleteConvertedEqualToItsBaseTotalAndNoRates()
            throws Exception {
        transaction(alice, "INCOME", "5000.00", month.atDay(2), aliceSalary, "BRL");
        transaction(alice, "EXPENSE", "1000.00", month.atDay(3), aliceFood, "BRL");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.income.baseTotal").value(5000.00))
                .andExpect(jsonPath("$.income.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.income.converted.amount").value(5000.00))
                .andExpect(jsonPath("$.income.converted.appliedRates", hasSize(0)))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(4000.00))
                .andExpect(jsonPath("$.savingsRate").value(80.0));
    }

    @Test
    void withoutAQuotationTheTotalIsRateMissingWithNoAmountAndNoRatio() throws Exception {
        transaction(alice, "INCOME", "1000.00", month.atDay(2), aliceSalary, "BRL");
        transaction(alice, "EXPENSE", "100.00", month.atDay(4), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.income.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.income.converted.amount").value(1000.00))
                .andExpect(jsonPath("$.expense.converted.status").value("RATE_MISSING"))
                // Never the native 100, never 1:1, never zero.
                .andExpect(jsonPath("$.expense.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.expense.converted.appliedRates", hasSize(0)))
                .andExpect(jsonPath("$.expense.converted.missing", hasSize(1)))
                .andExpect(jsonPath("$.expense.converted.missing[0].from").value("USD"))
                .andExpect(jsonPath("$.expense.converted.missing[0].to").value("BRL"))
                .andExpect(jsonPath("$.expense.converted.missing[0].fromDate")
                        .value(month.atDay(4).toString()))
                .andExpect(jsonPath("$.monthResult.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.savingsRate").doesNotExist())
                // The BRL slice stays visible as a native total.
                .andExpect(jsonPath("$.expense.byCurrency[0].currency").value("USD"));
    }

    @Test
    void oneForeignCurrencyConvertedAndAnotherNotIsPartialWithNoAmount() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(4), aliceFood, "USD");
        transaction(alice, "EXPENSE", "50.00", month.atDay(4), aliceFood, "EUR");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.expense.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.expense.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.expense.converted.missing", hasSize(1)))
                .andExpect(jsonPath("$.expense.converted.missing[0].from").value("EUR"));
    }

    @Test
    void aQuotationNewerThanTheTransactionIsNeverUsed() throws Exception {
        rate(alice, USD, BRL, month.atDay(8), "6.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(5), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.expense.converted.amount").value(nullValue()));
    }

    @Test
    void anOlderQuotationIsMarkedStaleAndBlockedButTheValueStaysVisible() throws Exception {
        // Transaction on day 20; the only rate is 31 days older than it.
        rate(alice, USD, BRL, month.atDay(20).minusDays(31), "5.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(20), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.expense.converted.amount").value(500.00))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].ageDays").value(31))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].stale").value(true))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].actionableBlocked")
                        .value(true));
    }

    @Test
    void aSevenDayOldQuotationIsNotStaleAndAnEightDayOldOneIs() throws Exception {
        rate(alice, USD, BRL, month.atDay(10).minusDays(7), "5.00");
        rate(alice, EUR, BRL, month.atDay(10).minusDays(8), "6.00");
        transaction(alice, "EXPENSE", "10.00", month.atDay(10), aliceFood, "USD");
        transaction(alice, "EXPENSE", "10.00", month.atDay(10), aliceFood, "EUR");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.appliedRates[?(@.from == 'USD')].stale")
                        .value(false))
                .andExpect(jsonPath("$.expense.converted.appliedRates[?(@.from == 'EUR')].stale")
                        .value(true))
                .andExpect(jsonPath(
                        "$.expense.converted.appliedRates[?(@.from == 'EUR')].actionableBlocked")
                        .value(false));
    }

    // ── cards: converted at min(end of the reference month, today) ──────

    @Test
    void cardExpenseIsConvertedAtTheLastDayOfTheReferenceMonthCappedAtToday() throws Exception {
        long card = createCard(alice, "Cartão USD", "USD");
        createPurchase(alice, card, month.atDay(2), "100.00");
        YearMonth reference = YearMonth.parse(invoiceReferenceMonth(alice, card));
        LocalDate conversionDate = reference.atEndOfMonth().isAfter(today)
                ? today
                : reference.atEndOfMonth();
        rate(alice, USD, BRL, conversionDate.minusDays(1), "4.00");
        rate(alice, USD, BRL, conversionDate, "5.50");

        dashboard(alice, reference).andExpect(status().isOk())
                .andExpect(jsonPath("$.cards.monthCardExpense.converted.status")
                        .value("COMPLETE"))
                .andExpect(jsonPath("$.cards.monthCardExpense.converted.amount").value(550.00))
                .andExpect(jsonPath("$.cards.monthCardExpense.converted.appliedRates[0].rateDate")
                        .value(conversionDate.toString()))
                // Card expense is part of the month's expense.
                .andExpect(jsonPath("$.expense.converted.amount").value(550.00));
    }

    @Test
    void aCardSnapshotIsConvertedAtTodaysQuotation() throws Exception {
        long card = createCard(alice, "Cartão USD", "USD");
        createPurchase(alice, card, month.atDay(2), "100.00");
        rate(alice, USD, BRL, today.minusDays(2), "5.00");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.cards.outstanding.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.cards.outstanding.converted.amount").value(500.00))
                .andExpect(jsonPath("$.cards.availableLimit.converted.status")
                        .value("COMPLETE"))
                // 10000.00 limit - 100.00 committed, in USD, at 5.00.
                .andExpect(jsonPath("$.cards.availableLimit.converted.amount").value(49500.00));
    }

    // ── snapshots: today by the Clock ───────────────────────────────────

    @Test
    void accountBalancesAreConvertedAtTodaysQuotation() throws Exception {
        account(alice, "Conta BRL", "BRL", "8000.00");
        account(alice, "Conta USD", "USD", "1200.00");
        rate(alice, USD, BRL, today.minusDays(3), "5.00");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.accountBalances.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.accountBalances.converted.amount").value(14000.00))
                .andExpect(jsonPath("$.accountBalances.converted.appliedRates[0].ageDays")
                        .value(3))
                .andExpect(jsonPath("$.accountBalances.converted.appliedRates[0].stale")
                        .value(false))
                .andExpect(jsonPath("$.accountBalances.baseTotal").doesNotExist());
    }

    @Test
    void aSnapshotNeverUsesAQuotationDatedAfterToday() throws Exception {
        account(alice, "Conta USD", "USD", "1200.00");
        rate(alice, USD, BRL, today.plusDays(1), "9.99");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.accountBalances.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.accountBalances.converted.amount").value(nullValue()));
    }

    @Test
    void anEmptyForeignAccountDoesNotBlockTheConvertedBalance() throws Exception {
        account(alice, "Conta BRL", "BRL", "8000.00");
        account(alice, "Conta USD", "USD", "0.00");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.accountBalances.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.accountBalances.converted.amount").value(8000.00));
    }

    @Test
    void theAccountsOverviewConvertsActiveAndArchivedTotalsSeparately() throws Exception {
        account(alice, "Conta BRL", "BRL", "8000.00");
        account(alice, "Conta USD", "USD", "1200.00");
        long archived = account(alice, "Conta EUR", "EUR", "100.00");
        rate(alice, USD, BRL, today.minusDays(1), "5.00");
        rate(alice, EUR, BRL, today.minusDays(1), "6.00");
        mockMvc.perform(put("/api/accounts/{id}", archived)
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta EUR", "type": "CHECKING",
                                 "openingBalance": 100.00, "archived": true}
                                """))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/accounts/overview").cookie(alice.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totals.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.totals.converted.amount").value(14000.00))
                .andExpect(jsonPath("$.archivedTotals.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.archivedTotals.converted.amount").value(600.00));
    }

    @Test
    void theAccountsOverviewReportsAMissingRateWithoutAnAmount() throws Exception {
        account(alice, "Conta USD", "USD", "1200.00");

        mockMvc.perform(get("/api/accounts/overview").cookie(alice.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totals.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.totals.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.totals.converted.missing[0].from").value("USD"));
    }

    // ── the month result combines two converted totals ──────────────────

    /**
     * USD rated, EUR not: one side carries the quotation, the other the gap.
     * Whichever side is the income, the result is PARTIAL with the union of what
     * is known and what is missing, never a 500 from the status invariant.
     */
    private void assertPartialUsdEur(org.springframework.test.web.servlet.ResultActions result)
            throws Exception {
        result.andExpect(status().isOk())
                .andExpect(jsonPath("$.monthResult.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates[0].from").value("USD"))
                .andExpect(jsonPath("$.monthResult.converted.missing", hasSize(1)))
                .andExpect(jsonPath("$.monthResult.converted.missing[0].from").value("EUR"))
                .andExpect(jsonPath("$.savingsRate").doesNotExist());
    }

    @Test
    void aCompleteIncomeWithRatesAgainstAnUnratedExpenseGivesAPartialResult() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "INCOME", "100.00", month.atDay(5), aliceSalary, "USD");
        transaction(alice, "EXPENSE", "50.00", month.atDay(6), aliceFood, "EUR");

        assertPartialUsdEur(dashboard(alice));
    }

    @Test
    void anUnratedIncomeAgainstACompleteExpenseWithRatesGivesAPartialResult() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "INCOME", "50.00", month.atDay(5), aliceSalary, "EUR");
        transaction(alice, "EXPENSE", "100.00", month.atDay(6), aliceFood, "USD");

        assertPartialUsdEur(dashboard(alice));
    }

    @Test
    void aPartialIncomeAgainstAnUnratedExpenseKeepsTheRateAndBothGaps() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "INCOME", "100.00", month.atDay(5), aliceSalary, "USD");
        transaction(alice, "INCOME", "100.00", month.atDay(5), aliceSalary, "EUR");
        transaction(alice, "EXPENSE", "10.00", month.atDay(6), aliceFood, "GBP");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.income.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.expense.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.monthResult.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates[0].from").value("USD"))
                .andExpect(jsonPath("$.monthResult.converted.missing", hasSize(2)))
                .andExpect(jsonPath("$.monthResult.converted.missing[?(@.from == 'EUR')]",
                        hasSize(1)))
                .andExpect(jsonPath("$.monthResult.converted.missing[?(@.from == 'GBP')]",
                        hasSize(1)));
    }

    @Test
    void anUnratedIncomeAgainstAPartialExpenseKeepsTheRateAndBothGaps() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "INCOME", "10.00", month.atDay(5), aliceSalary, "GBP");
        transaction(alice, "EXPENSE", "100.00", month.atDay(6), aliceFood, "USD");
        transaction(alice, "EXPENSE", "100.00", month.atDay(6), aliceFood, "EUR");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.income.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.expense.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.monthResult.converted.status").value("PARTIAL"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(1)))
                .andExpect(jsonPath("$.monthResult.converted.missing", hasSize(2)));
    }

    @Test
    void aBaseOnlyIncomeAgainstAnUnratedExpenseIsRateMissingWithNoRates() throws Exception {
        transaction(alice, "INCOME", "1000.00", month.atDay(5), aliceSalary, "BRL");
        transaction(alice, "EXPENSE", "50.00", month.atDay(6), aliceFood, "EUR");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.monthResult.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(0)))
                .andExpect(jsonPath("$.monthResult.converted.missing[0].from").value("EUR"));
    }

    @Test
    void anUnratedIncomeAgainstABaseOnlyExpenseIsRateMissingWithNoRates() throws Exception {
        transaction(alice, "INCOME", "50.00", month.atDay(5), aliceSalary, "EUR");
        transaction(alice, "EXPENSE", "1000.00", month.atDay(6), aliceFood, "BRL");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.monthResult.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.monthResult.converted.amount").value(nullValue()))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(0)))
                .andExpect(jsonPath("$.monthResult.converted.missing[0].from").value("EUR"));
    }

    @Test
    void twoUnratedSidesStayRateMissingAndMergeTheirGaps() throws Exception {
        transaction(alice, "INCOME", "50.00", month.atDay(5), aliceSalary, "EUR");
        transaction(alice, "EXPENSE", "50.00", month.atDay(6), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.monthResult.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.monthResult.converted.appliedRates", hasSize(0)))
                .andExpect(jsonPath("$.monthResult.converted.missing", hasSize(2)));
    }

    // ── rounding in a zero-decimal base ─────────────────────────────────

    @Test
    void aConvertedTotalInAZeroDecimalBaseIsNotRenormalizedToTwoPlaces() throws Exception {
        mockMvc.perform(put("/api/settings")
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "JPY", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """))
                .andExpect(status().isOk());
        // 20 x 141.6666 = 2833.332: one rounding, to the yen.
        rate(alice, USD, CurrencyCode.JPY, month.atDay(1), "141.6666");
        transaction(alice, "EXPENSE", "20.00", month.atDay(5), aliceFood, "USD");

        String body = dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.currency").value("JPY"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        JsonNode amount = objectMapper.readTree(body).at("/expense/converted/amount");
        assertThat(amount.decimalValue()).isEqualByComparingTo("2833");
        // A whole number on the wire: "2833", not "2833.00".
        assertThat(amount.isIntegralNumber())
                .as("the yen amount has no decimal places: %s", amount).isTrue();
        JsonNode result = objectMapper.readTree(body).at("/monthResult/converted/amount");
        assertThat(result.decimalValue()).isEqualByComparingTo("-2833");
        assertThat(result.isIntegralNumber())
                .as("the yen result has no decimal places: %s", result).isTrue();
    }

    // ── the rate window follows the dates that are converted ────────────

    @Test
    void aFutureMonthStillConvertsTheCardAtTodaysQuotationNotALaterOne() throws Exception {
        long card = createCard(alice, "Cartão USD", "USD");
        // Six installments of 100.00 USD, so a month three ahead has one due.
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", card)
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Parcelada", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": 600.00,
                                 "installmentCount": 6}
                                """.formatted(categoryId(alice, "Compras", CategoryType.EXPENSE),
                                today)))
                .andExpect(status().isCreated());
        // The rate of today, and a later one still before the month the window
        // opens on: the later one must not hide the one that applies today.
        rate(alice, USD, BRL, today.minusDays(5), "4.00");
        rate(alice, USD, BRL, today.plusDays(10), "9.00");

        dashboard(alice, YearMonth.from(today).plusMonths(3)).andExpect(status().isOk())
                .andExpect(jsonPath("$.cards.monthCardExpense.converted.status")
                        .value("COMPLETE"))
                .andExpect(jsonPath("$.cards.monthCardExpense.converted.amount").value(400.00))
                .andExpect(jsonPath("$.expense.converted.amount").value(400.00));
    }

    // ── upcoming commitments: a snapshot converted at today's quotation ─

    private void monthEndCommitment(TestUser owner, String amount, String currency)
            throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Assinatura", "amount": %s, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 31, "startDate": "%s",
                                 "currency": "%s"}
                                """.formatted(amount,
                                categoryId(owner, "Moradia", CategoryType.EXPENSE),
                                today.minusMonths(2), currency)))
                .andExpect(status().isCreated());
    }

    @Test
    void upcomingCommitmentsAreConvertedAtTodaysQuotation() throws Exception {
        // Due on the last day of the month: always inside the window from today.
        monthEndCommitment(alice, "100.00", "USD");
        rate(alice, USD, BRL, today.minusDays(1), "5.00");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.upcomingExpenseTotals.byCurrency[0].currency")
                        .value("USD"))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.status")
                        .value("COMPLETE"))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.amount").value(500.00))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.appliedRates[0].ageDays")
                        .value(1));
    }

    @Test
    void upcomingCommitmentsWithoutAQuotationAreRateMissing() throws Exception {
        monthEndCommitment(alice, "100.00", "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.status")
                        .value("RATE_MISSING"))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.amount")
                        .value(nullValue()))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.missing[0].from")
                        .value("USD"));
    }

    @Test
    void anUpcomingIncomeInACurrencyNoBillUsesIsConvertedToo() throws Exception {
        monthEndCommitment(alice, "100.00", "BRL");
        mockMvc.perform(post("/api/commitments")
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Salário", "amount": 200.00, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 31, "startDate": "%s",
                                 "currency": "USD"}
                                """.formatted(
                                categoryId(alice, "Salário", CategoryType.INCOME),
                                today.minusMonths(2))))
                .andExpect(status().isCreated());
        rate(alice, USD, BRL, today.minusDays(1), "5.00");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.upcomingIncomeTotals.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.upcomingIncomeTotals.converted.amount").value(1000.00))
                .andExpect(jsonPath("$.upcomingExpenseTotals.converted.amount").value(100.00));
    }

    // ── RF-18: the 30-day limit ─────────────────────────────────────────

    @Test
    void aThirtyDayOldQuotationIsStaleButStillActionable() throws Exception {
        rate(alice, USD, BRL, month.atDay(20).minusDays(30), "5.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(20), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.amount").value(500.00))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].ageDays").value(30))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].stale").value(true))
                .andExpect(jsonPath("$.expense.converted.appliedRates[0].actionableBlocked")
                        .value(false));
    }

    // ── ownership and persistence ───────────────────────────────────────

    @Test
    void anotherUsersQuotationsAndMoneyNeverAppear() throws Exception {
        // Bruno has the rate and a USD balance; Alice has neither the rate nor Bruno's money.
        rate(bruno, USD, BRL, month.atDay(1), "5.00");
        Long brunoFood = categoryId(bruno, "Alimentação", CategoryType.EXPENSE);
        transaction(bruno, "EXPENSE", "999.00", month.atDay(4), brunoFood, "USD");
        account(bruno, "Conta USD", "USD", "7777.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(4), aliceFood, "USD");

        dashboard(alice).andExpect(status().isOk())
                // Bruno's 5.00 rate does not convert Alice's dollars.
                .andExpect(jsonPath("$.expense.converted.status").value("RATE_MISSING"))
                .andExpect(jsonPath("$.expense.byCurrency[0].amount").value(100.00))
                .andExpect(jsonPath("$.accountBalances.byCurrency").value(hasSize(0)));
        dashboard(bruno).andExpect(status().isOk())
                .andExpect(jsonPath("$.expense.converted.status").value("COMPLETE"))
                .andExpect(jsonPath("$.expense.converted.amount").value(4995.00));
    }

    @Test
    void readingTheDashboardWritesNoConvertedValueToAnyFinancialTable() throws Exception {
        rate(alice, USD, BRL, month.atDay(1), "5.00");
        transaction(alice, "EXPENSE", "100.00", month.atDay(4), aliceFood, "USD");
        account(alice, "Conta USD", "USD", "1200.00");
        List<Map<String, Object>> transactionsBefore = jdbc.queryForList(
                "select id, amount, currency from transactions where user_id = ? order by id",
                alice.id());
        List<Map<String, Object>> accountsBefore = jdbc.queryForList(
                "select id, opening_balance, currency from accounts where user_id = ? order by id",
                alice.id());
        Integer ratesBefore = jdbc.queryForObject("select count(*) from exchange_rates",
                Integer.class);

        dashboard(alice).andExpect(status().isOk());
        mockMvc.perform(get("/api/accounts/overview").cookie(alice.session()))
                .andExpect(status().isOk());

        assertThat(jdbc.queryForList(
                "select id, amount, currency from transactions where user_id = ? order by id",
                alice.id())).isEqualTo(transactionsBefore);
        assertThat(jdbc.queryForList(
                "select id, opening_balance, currency from accounts where user_id = ? order by id",
                alice.id())).isEqualTo(accountsBefore);
        assertThat(jdbc.queryForObject("select count(*) from exchange_rates", Integer.class))
                .isEqualTo(ratesBefore);
        assertThat(transactionsBefore.get(0).get("currency")).isEqualTo("USD");
        assertThat((BigDecimal) transactionsBefore.get(0).get("amount"))
                .isEqualByComparingTo("100.00");
    }

    // ── card helpers ────────────────────────────────────────────────────

    private long createCard(TestUser owner, String name, String currency) throws Exception {
        String response = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "brand": "VISA", "creditLimit": 10000.00,
                                 "closingDay": 5, "dueDay": 12, "currency": "%s",
                                 "lastFourDigits": "1234"}
                                """.formatted(name, currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private void createPurchase(TestUser owner, long cardId, LocalDate date, String amount)
            throws Exception {
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": %s,
                                 "installmentCount": 1}
                                """.formatted(categoryId(owner, "Compras", CategoryType.EXPENSE),
                                date, amount)))
                .andExpect(status().isCreated());
    }

    private String invoiceReferenceMonth(TestUser owner, long cardId) throws Exception {
        String response = mockMvc.perform(
                        get("/api/credit-cards/{id}/invoices", cardId).cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get(0).get("referenceMonth").asString()
                .substring(0, 7);
    }
}
