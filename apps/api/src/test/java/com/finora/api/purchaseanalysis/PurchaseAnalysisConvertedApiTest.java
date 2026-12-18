package com.finora.api.purchaseanalysis;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import tools.jackson.databind.JsonNode;
import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The purchase analysis of an item priced in another currency, converted into
 * the owner's base currency through the owner's own quotations.
 *
 * <p>Every date is derived from the injected business {@link Clock}, never from
 * the calendar: CI runs in UTC and a developer machine may not. Quotations are
 * created relative to "today", so the age of a rate (and therefore whether it
 * warns or withholds the verdict) does not depend on when the suite runs.
 */
class PurchaseAnalysisConvertedApiTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private TransactionRepository transactions;

    @Autowired
    private JdbcTemplate jdbc;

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

    // ── Fixtures ─────────────────────────────────────────────────────────────

    private void rate(TestUser owner, CurrencyCode from, CurrencyCode to, LocalDate date,
            String value) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, date, new BigDecimal(value),
                RateSource.MANUAL));
    }

    private void account(TestUser owner, String name, String balance, CurrencyCode currency) {
        accounts.save(new Account(owner.id(), name, AccountType.CHECKING,
                new BigDecimal(balance), 0, currency));
    }

    private void income(TestUser owner, String amount, LocalDate date, CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(owner.id(), "Salário", CategoryType.INCOME)
                .orElseThrow();
        Transaction transaction = new Transaction(owner.id(), TransactionType.INCOME,
                new BigDecimal(amount), "Receita", date, category);
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    private long item(TestUser owner, String name, String currency) throws Exception {
        String response = mockMvc.perform(post("/api/wishlist")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "priority": "MEDIUM", "currency": "%s"}
                                """.formatted(name, currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private void cashOption(TestUser owner, long itemId, String price) throws Exception {
        mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Store", "kind": "CASH", "basePrice": %s,
                                 "shipping": 0, "fees": 0}
                                """.formatted(price)))
                .andExpect(status().isCreated());
    }

    private JsonNode analysis(TestUser owner, long itemId) throws Exception {
        String body = mockMvc.perform(get("/api/wishlist/{id}/analysis", itemId)
                        .cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private static BigDecimal decimal(JsonNode node, String pointer) {
        JsonNode value = node.at(pointer);
        assertThat(value.isMissingNode() || value.isNull())
                .as("%s is present in %s", pointer, node)
                .isFalse();
        return value.decimalValue();
    }

    private LocalDate daysAgo(int days) {
        return today.minusDays(days);
    }

    /** The one scenario most tests start from: R$ 20.000 in cash, a US$ 1.000 item. */
    private long usdItemWithBrlCash(String price) throws Exception {
        account(alice, "Conta", "20000.00", CurrencyCode.BRL);
        long itemId = item(alice, "Câmera", "USD");
        cashOption(alice, itemId, price);
        return itemId;
    }

    // ── Converted ────────────────────────────────────────────────────────────

    @Test
    void convertsTheItemAtTodaysRateAndKeepsBothCurrenciesApart() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.get("itemCurrency").asText()).isEqualTo("USD");
        assertThat(body.get("baseCurrency").asText()).isEqualTo("BRL");
        JsonNode option = body.at("/options/0");
        assertThat(option.get("currency").asText()).isEqualTo("USD");
        assertThat(decimal(option, "/nominalCost")).isEqualByComparingTo("1000.00");
        assertThat(decimal(option, "/presentValue")).isEqualByComparingTo("1000.00");
        assertThat(decimal(option, "/nominalCostBase")).isEqualByComparingTo("5432.10");
        assertThat(decimal(option, "/upfrontCostBase")).isEqualByComparingTo("5432.10");
        assertThat(decimal(option, "/cashAfterPurchase")).isEqualByComparingTo("14567.90");
        assertThat(body.at("/recommendation/type").asText()).isEqualTo("BUY_CASH");
    }

    @Test
    void listsTheAppliedRateAndCitesItWithDateAndRateInPortuguese() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("appliedRates")).hasSize(1);
        JsonNode applied = body.at("/appliedRates/0");
        assertThat(applied.get("from").asText()).isEqualTo("USD");
        assertThat(applied.get("to").asText()).isEqualTo("BRL");
        assertThat(applied.get("rateDate").asText()).isEqualTo(today.toString());
        assertThat(applied.get("ageDays").asInt()).isZero();
        String explanation = body.at("/recommendation/explanation").asText();
        assertThat(explanation).contains("5,4321").contains(today.format(BR_DATE));
    }

    @Test
    void anInverseQuotationConvertsWithOneDivision() throws Exception {
        long itemId = usdItemWithBrlCash("100.00");
        // Only BRL→USD is stored: 100 USD / 0.20 = 500 BRL.
        rate(alice, CurrencyCode.BRL, CurrencyCode.USD, today, "0.20");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(decimal(body, "/options/0/nominalCostBase")).isEqualByComparingTo("500.00");
        assertThat(body.at("/appliedRates/0/direction").asText()).isEqualTo("INVERSE");
    }

    @Test
    void anItemInTheBaseCurrencyNeedsNoRateAndCitesNone() throws Exception {
        account(alice, "Conta", "20000.00", CurrencyCode.BRL);
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.get("appliedRates")).isEmpty();
        assertThat(decimal(body, "/options/0/nominalCostBase"))
                .isEqualByComparingTo(decimal(body, "/options/0/nominalCost"));
        assertThat(decimal(body, "/options/0/cashAfterPurchase")).isEqualByComparingTo("15200.00");
        assertThat(body.at("/recommendation/explanation").asText()).doesNotContain("cotação");
    }

    @Test
    void aForeignAccountBalanceIsConvertedIntoTheAvailableCash() throws Exception {
        account(alice, "Conta", "10000.00", CurrencyCode.BRL);
        account(alice, "Checking USD", "1000.00", CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("15000.00");
        assertThat(body.get("appliedRates")).hasSize(1);
    }

    @Test
    void foreignHistoryIsAveragedOverOneDivisorOfMonthsWithAnyMovement() throws Exception {
        account(alice, "Conta", "10000.00", CurrencyCode.BRL);
        YearMonth older = YearMonth.from(today).minusMonths(2);
        YearMonth recent = YearMonth.from(today).minusMonths(1);
        income(alice, "3000.00", older.atDay(5), CurrencyCode.BRL);
        income(alice, "1000.00", recent.atDay(5), CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, recent.atDay(5), "5.00");
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");

        JsonNode body = analysis(alice, itemId);

        // (3000 + 1000 × 5) / 2 months, not 3000 / 1 + 5000 / 1.
        assertThat(body.at("/assumptions/historyMonthsUsed").asInt()).isEqualTo(2);
        assertThat(decimal(body, "/assumptions/avgMonthlyIncome")).isEqualByComparingTo("4000.00");
        assertThat(decimal(body, "/assumptions/avgMonthlySurplus")).isEqualByComparingTo("4000.00");
    }

    @Test
    void foreignHistoryWithOnlyALaterRateStaysUnavailable() throws Exception {
        account(alice, "Conta", "10000.00", CurrencyCode.BRL);
        YearMonth recent = YearMonth.from(today).minusMonths(1);
        income(alice, "1000.00", recent.atDay(5), CurrencyCode.USD);
        // The only quotation is dated after the income: no quotation applies to it.
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, recent.atEndOfMonth().plusDays(1), "5.00");
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(body.get("unavailableReasons").toString())
                .contains("INCOME_HISTORY_INCOMPLETE");
    }

    // ── Age of the rate ──────────────────────────────────────────────────────

    @Test
    void aRateOlderThanThirtyDaysKeepsTheFiguresAndWithholdsTheVerdict() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, daysAgo(31), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("RATE_STALE");
        assertThat(body.get("recommendation").isNull()).isTrue();
        assertThat(body.get("options")).hasSize(1);
        assertThat(decimal(body, "/options/0/nominalCostBase")).isEqualByComparingTo("5432.10");
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("20000.00");
        assertThat(body.get("unavailableReasons")).hasSize(1);
        assertThat(body.at("/unavailableReasons/0/code").asText()).isEqualTo("RATE_STALE");
        assertThat(body.at("/unavailableReasons/0/message").asText())
                .contains(daysAgo(31).format(BR_DATE))
                .contains("31 dias");
        assertThat(body.at("/appliedRates/0/actionableBlocked").asBoolean()).isTrue();
    }

    @Test
    void theThirtyDayBoundaryStillGivesAVerdict() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, daysAgo(30), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/recommendation/warnings").toString()).contains("30 dias");
    }

    @Test
    void aTwelveDayRateGivesAVerdictWithAWarningThatCitesTheAge() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, daysAgo(12), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/recommendation/warnings").toString())
                .contains("12 dias")
                .contains(daysAgo(12).format(BR_DATE));
        assertThat(body.at("/appliedRates/0/stale").asBoolean()).isTrue();
    }

    @Test
    void aSevenDayRateWarnsAboutNothing() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, daysAgo(7), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/recommendation/warnings").toString()).doesNotContain("dias antes");
        assertThat(body.at("/appliedRates/0/stale").asBoolean()).isFalse();
    }

    // F4: RF-18 8-day case (7 fresh, 8 warns, 30 warns, 31 withheld).
    @Test
    void anEightDayRateIsTheFirstOneThatWarns() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, daysAgo(8), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/appliedRates/0/ageDays").asInt()).isEqualTo(8);
        assertThat(body.at("/appliedRates/0/stale").asBoolean()).isTrue();
        assertThat(body.at("/appliedRates/0/actionableBlocked").asBoolean()).isFalse();
        assertThat(body.at("/recommendation/warnings").toString())
                .contains("8 dias")
                .contains(daysAgo(8).format(BR_DATE));
    }

    // ── F1: one quotation reused on several dates keeps its OLDEST age ───────

    private void expense(TestUser owner, String amount, LocalDate date, CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(owner.id(), "Moradia", CategoryType.EXPENSE)
                .orElseThrow();
        Transaction transaction = new Transaction(owner.id(), TransactionType.EXPENSE,
                new BigDecimal(amount), "Despesa", date, category);
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    private long brlItemWithBrlCash() throws Exception {
        account(alice, "Conta", "20000.00", CurrencyCode.BRL);
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");
        return itemId;
    }

    @Test
    void aQuoteReusedAcrossMonthsKeepsTheAgeOfItsOldestUse() throws Exception {
        long itemId = brlItemWithBrlCash();
        LocalDate first = YearMonth.from(today).minusMonths(3).atDay(1);
        LocalDate last = YearMonth.from(today).minusMonths(1).atDay(1);
        // The later income goes in first: the result must not depend on the order
        // the groups come out of the database.
        income(alice, "1000.00", last, CurrencyCode.USD);
        income(alice, "1000.00", first, CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, first, "5.00");
        long age = java.time.temporal.ChronoUnit.DAYS.between(first, last);

        JsonNode body = analysis(alice, itemId);

        assertThat(age).isGreaterThan(30);
        assertThat(body.get("availability").asText()).isEqualTo("RATE_STALE");
        assertThat(body.get("recommendation").isNull()).isTrue();
        assertThat(body.get("appliedRates")).hasSize(1);
        assertThat(body.at("/appliedRates/0/rateDate").asText()).isEqualTo(first.toString());
        assertThat(body.at("/appliedRates/0/ageDays").asLong()).isEqualTo(age);
        assertThat(body.at("/appliedRates/0/actionableBlocked").asBoolean()).isTrue();
    }

    @Test
    void aQuoteReusedByIncomeAndByExpenseKeepsTheAgeOfItsOldestUse() throws Exception {
        long itemId = brlItemWithBrlCash();
        LocalDate first = YearMonth.from(today).minusMonths(3).atDay(1);
        LocalDate last = YearMonth.from(today).minusMonths(1).atDay(1);
        income(alice, "1000.00", first, CurrencyCode.USD);
        expense(alice, "100.00", last, CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, first, "5.00");
        long age = java.time.temporal.ChronoUnit.DAYS.between(first, last);

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("RATE_STALE");
        assertThat(body.get("appliedRates")).hasSize(1);
        assertThat(body.at("/appliedRates/0/ageDays").asLong()).isEqualTo(age);
    }

    @Test
    void aQuoteReusedInsideTheWarnWindowStaysAvailableWithItsOldestAge() throws Exception {
        long itemId = brlItemWithBrlCash();
        LocalDate day = YearMonth.from(today).minusMonths(1).atDay(1);
        income(alice, "1000.00", day, CurrencyCode.USD);
        income(alice, "1000.00", day.plusDays(24), CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, day, "5.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.get("appliedRates")).hasSize(1);
        assertThat(body.at("/appliedRates/0/ageDays").asInt()).isEqualTo(24);
        assertThat(body.at("/appliedRates/0/stale").asBoolean()).isTrue();
        assertThat(body.at("/appliedRates/0/actionableBlocked").asBoolean()).isFalse();
    }

    @Test
    void aSnapshotAndAHistoryUseOfTheSameQuoteKeepTheOldestAge() throws Exception {
        // A USD balance is converted today (age 40: withheld); the USD income of the
        // quote's own day is converted at age 0. The merged list keeps 40.
        account(alice, "Conta", "20000.00", CurrencyCode.BRL);
        account(alice, "Checking USD", "1000.00", CurrencyCode.USD);
        LocalDate day = daysAgo(40);
        income(alice, "1000.00", day, CurrencyCode.USD);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, day, "5.00");
        long itemId = item(alice, "Notebook", "BRL");
        cashOption(alice, itemId, "4800.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("RATE_STALE");
        assertThat(body.get("appliedRates")).hasSize(1);
        assertThat(body.at("/appliedRates/0/ageDays").asInt()).isEqualTo(40);
    }

    // ── F3: a base currency with no cents ────────────────────────────────────

    @Test
    void aYenBaseSerializesEveryConvertedFigureWithoutCents() throws Exception {
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/settings")
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "JPY", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """))
                .andExpect(status().isOk());
        account(alice, "Conta", "100000", CurrencyCode.JPY);
        long itemId = item(alice, "Câmera", "USD");
        cashOption(alice, itemId, "20.00");
        // 20 USD × 141.65 = 2833 JPY.
        rate(alice, CurrencyCode.USD, CurrencyCode.JPY, today, "141.65");

        String raw = mockMvc.perform(get("/api/wishlist/{id}/analysis", itemId)
                        .cookie(alice.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        // The raw JSON number: 2833, never 2833.00.
        assertThat(raw).contains("\"nominalCostBase\":2833,");
        assertThat(raw).contains("\"upfrontCostBase\":2833,");
        assertThat(raw).contains("\"cashAfterPurchase\":97167,");
        assertThat(raw).contains("\"availableCash\":100000,");
        assertThat(raw).doesNotContain("2833.0").doesNotContain("97167.0");
    }

    // ── The response scale of the item and card figures ──────────────────────

    private void setBaseCurrency(TestUser owner, CurrencyCode currency) throws Exception {
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/settings")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "%s", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """.formatted(currency.name())))
                .andExpect(status().isOk());
    }

    private long card(TestUser owner, CurrencyCode currency) throws Exception {
        String response = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Card %s", "brand": "VISA", "creditLimit": 20000,
                                 "closingDay": 10, "dueDay": 17, "currency": "%s"}
                                """.formatted(currency, currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private void installmentOption(TestUser owner, long itemId, long cardId, String price,
            String installment) throws Exception {
        mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Store", "kind": "INSTALLMENT", "basePrice": %s,
                                 "shipping": 0, "fees": 0, "installmentCount": 3,
                                 "installmentAmount": %s, "creditCardId": %d}
                                """.formatted(price, installment, cardId)))
                .andExpect(status().isCreated());
    }

    private String rawAnalysis(TestUser owner, long itemId) throws Exception {
        return mockMvc.perform(get("/api/wishlist/{id}/analysis", itemId)
                        .cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    /** The field's raw JSON number text, so a scale that numeric equality ignores still fails. */
    private static void assertRawNumber(String body, String field, String expected) {
        java.util.regex.Matcher found = java.util.regex.Pattern
                .compile("\"" + field + "\":(-?[0-9.]+)").matcher(body);
        assertThat(found.find()).as("%s is present in %s", field, body).isTrue();
        assertThat(found.group(1)).as("%s raw JSON number in %s", field, body)
                .isEqualTo(expected);
    }

    @Test
    void aYenItemAndCardSerializeMonthlyBurdenAndAvailableLimitWithoutCents() throws Exception {
        setBaseCurrency(alice, CurrencyCode.JPY);
        account(alice, "Conta", "100000", CurrencyCode.JPY);
        long itemId = item(alice, "Câmera", "JPY");
        installmentOption(alice, itemId, card(alice, CurrencyCode.JPY), "3000", "1000");

        String raw = rawAnalysis(alice, itemId);

        assertRawNumber(raw, "monthlyBurden", "1000");
        assertRawNumber(raw, "availableLimit", "20000");
        assertRawNumber(raw, "availableLimitAfter", "17000");
    }

    @Test
    void aRealItemAndCardKeepTwoDigitsOnMonthlyBurdenAndAvailableLimit() throws Exception {
        account(alice, "Conta", "10000.00", CurrencyCode.BRL);
        long itemId = item(alice, "Notebook", "BRL");
        installmentOption(alice, itemId, card(alice, CurrencyCode.BRL), "3000.00", "1000.00");

        String raw = rawAnalysis(alice, itemId);

        assertRawNumber(raw, "monthlyBurden", "1000.00");
        assertRawNumber(raw, "availableLimit", "20000.00");
        assertRawNumber(raw, "availableLimitAfter", "17000.00");
    }

    // ── A foreign item with an installment option ────────────────────────────

    private static JsonNode optionOfKind(JsonNode body, String kind) {
        for (JsonNode option : body.get("options")) {
            if (kind.equals(option.get("kind").asText())) {
                return option;
            }
        }
        throw new AssertionError("no " + kind + " option in " + body);
    }

    private static java.util.List<String> issueCodes(JsonNode option) {
        java.util.List<String> codes = new java.util.ArrayList<>();
        option.get("issues").forEach(issue -> codes.add(issue.get("code").asText()));
        return codes;
    }

    @Test
    void aUsdItemIsBoughtInInstallmentsWhenItsConvertedCashPriceBreaksTheBuffer() throws Exception {
        setBaseCurrency(alice, CurrencyCode.BRL);
        account(alice, "Conta", "1000.00", CurrencyCode.BRL);
        income(alice, "3000.00", YearMonth.from(today).minusMonths(1).atDay(5), CurrencyCode.BRL);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");
        long itemId = item(alice, "Câmera", "USD");
        // US$ 450 in cash = R$ 2.250 > the R$ 1.000 in the account.
        cashOption(alice, itemId, "450.00");
        // 3 × US$ 150 = R$ 750 a month, against an R$ 3.000 surplus and income.
        installmentOption(alice, itemId, card(alice, CurrencyCode.USD), "450.00", "150.00");

        String raw = rawAnalysis(alice, itemId);
        JsonNode body = objectMapper.readTree(raw);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/recommendation/type").asText()).isEqualTo("BUY_INSTALLMENT");
        JsonNode cash = optionOfKind(body, "CASH");
        JsonNode installment = optionOfKind(body, "INSTALLMENT");
        assertThat(body.at("/recommendation/recommendedOptionId").asLong())
                .isEqualTo(installment.get("optionId").asLong());
        assertThat(body.at("/recommendation/reasonCodes").toString())
                .contains("PRESERVES_LIQUIDITY");

        // The cash price converts to R$ 2.250 and leaves the account R$ 1.250 short.
        assertThat(decimal(cash, "/nominalCost")).isEqualByComparingTo("450.00");
        assertThat(decimal(cash, "/nominalCostBase")).isEqualByComparingTo("2250.00");
        assertThat(decimal(cash, "/upfrontCostBase")).isEqualByComparingTo("2250.00");
        assertThat(decimal(cash, "/cashAfterPurchase")).isEqualByComparingTo("-1250.00");
        assertThat(cash.get("safe").asBoolean()).isFalse();
        assertThat(issueCodes(cash)).contains("BUFFER_VIOLATION");

        // The installment option pays nothing upfront: the account is untouched.
        assertThat(installment.get("currency").asText()).isEqualTo("USD");
        assertThat(decimal(installment, "/nominalCost")).isEqualByComparingTo("450.00");
        assertThat(decimal(installment, "/nominalCostBase")).isEqualByComparingTo("2250.00");
        assertThat(decimal(installment, "/upfrontCost")).isEqualByComparingTo("0.00");
        assertThat(decimal(installment, "/upfrontCostBase")).isEqualByComparingTo("0.00");
        assertThat(decimal(installment, "/cashAfterPurchase")).isEqualByComparingTo("1000.00");
        assertThat(installment.get("safe").asBoolean()).isTrue();
        assertThat(issueCodes(installment)).doesNotContain("INSTALLMENT_EXCEEDS_SURPLUS",
                "INSTALLMENT_PRESSURE_HIGH", "BUFFER_VIOLATION");
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("1000.00");
        assertThat(body.at("/appliedRates/0/from").asText()).isEqualTo("USD");

        // The converted base figures keep the BRL scale of two digits. The three
        // fields of one option are contiguous in its JSON, which scopes the check
        // to that option (the two options share some values, never all three).
        assertThat(raw).contains("\"nominalCostBase\":2250.00,\"upfrontCostBase\":2250.00,"
                + "\"cashAfterPurchase\":-1250.00,");
        assertThat(raw).contains("\"nominalCostBase\":2250.00,\"upfrontCostBase\":0.00,"
                + "\"cashAfterPurchase\":1000.00,");

        // The monthly burden and the card figures stay in the item's currency, at
        // two digits; only the installment option carries them.
        assertRawNumber(raw, "monthlyBurden", "150.00");
        assertRawNumber(raw, "availableLimit", "20000.00");
        assertRawNumber(raw, "availableLimitAfter", "19550.00");
    }

    @Test
    void aUsdItemWithNoSafeOptionWaitsWithTheShortfallInReais() throws Exception {
        setBaseCurrency(alice, CurrencyCode.BRL);
        account(alice, "Conta", "1000.00", CurrencyCode.BRL);
        YearMonth lastMonth = YearMonth.from(today).minusMonths(1);
        income(alice, "3000.00", lastMonth.atDay(5), CurrencyCode.BRL);
        expense(alice, "2000.00", lastMonth.atDay(10), CurrencyCode.BRL);
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");
        long itemId = item(alice, "Câmera", "USD");
        // US$ 900 in cash = R$ 4.500, R$ 3.500 more than the account holds.
        cashOption(alice, itemId, "900.00");
        // 3 × US$ 300 = R$ 1.500 a month, above the R$ 1.000 monthly surplus.
        installmentOption(alice, itemId, card(alice, CurrencyCode.USD), "900.00", "300.00");

        String raw = rawAnalysis(alice, itemId);
        JsonNode body = objectMapper.readTree(raw);

        assertThat(body.get("availability").asText()).isEqualTo("AVAILABLE");
        assertThat(body.at("/recommendation/type").asText()).isEqualTo("WAIT");
        assertThat(body.at("/recommendation/recommendedOptionId").isNull()).isTrue();
        assertThat(body.at("/recommendation/reasonCodes").toString()).contains("NO_SAFE_OPTION");
        // The gap is the converted cash price less the cash: R$ 4.500 − R$ 1.000.
        assertThat(decimal(body, "/recommendation/requiredAdditionalCash"))
                .isEqualByComparingTo("3500.00");
        // 3.500 / 1.000 of monthly surplus = 3,5, rounded up.
        assertThat(body.at("/recommendation/estimatedMonthsToAfford").asInt()).isEqualTo(4);
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("1000.00");
        assertThat(decimal(body, "/assumptions/avgMonthlySurplus")).isEqualByComparingTo("1000.00");

        JsonNode cash = optionOfKind(body, "CASH");
        assertThat(decimal(cash, "/nominalCostBase")).isEqualByComparingTo("4500.00");
        assertThat(decimal(cash, "/upfrontCostBase")).isEqualByComparingTo("4500.00");
        assertThat(decimal(cash, "/cashAfterPurchase")).isEqualByComparingTo("-3500.00");
        assertThat(cash.get("safe").asBoolean()).isFalse();
        assertThat(issueCodes(cash)).contains("BUFFER_VIOLATION");

        JsonNode installment = optionOfKind(body, "INSTALLMENT");
        assertThat(decimal(installment, "/nominalCostBase")).isEqualByComparingTo("4500.00");
        assertThat(decimal(installment, "/upfrontCostBase")).isEqualByComparingTo("0.00");
        assertThat(decimal(installment, "/cashAfterPurchase")).isEqualByComparingTo("1000.00");
        assertThat(installment.get("safe").asBoolean()).isFalse();
        assertThat(issueCodes(installment)).contains("INSTALLMENT_EXCEEDS_SURPLUS");

        // The converted base figures keep the BRL scale of two digits. The three
        // fields of one option are contiguous in its JSON, which scopes the check
        // to that option (the two options share some values, never all three).
        assertRawNumber(raw, "requiredAdditionalCash", "3500.00");
        assertThat(raw).contains("\"nominalCostBase\":4500.00,\"upfrontCostBase\":4500.00,"
                + "\"cashAfterPurchase\":-3500.00,");
        assertThat(raw).contains("\"nominalCostBase\":4500.00,\"upfrontCostBase\":0.00,"
                + "\"cashAfterPurchase\":1000.00,");
    }

    @Test
    void anInstallmentUsdItemWithoutAnyRateStaysUnavailableWithNoVerdict() throws Exception {
        account(alice, "Conta", "20000.00", CurrencyCode.BRL);
        long itemId = item(alice, "Câmera", "USD");
        installmentOption(alice, itemId, card(alice, CurrencyCode.USD), "450.00", "150.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(body.get("recommendation").isNull()).isTrue();
        assertThat(body.get("options")).isEmpty();
        assertThat(body.get("appliedRates")).isEmpty();
        assertThat(body.at("/missingCurrencies/0").asText()).isEqualTo("USD");
    }

    // ── Without a usable rate ────────────────────────────────────────────────

    @Test
    void withoutAnyRateTheAnalysisStaysExactlyAsUnavailableAsBefore() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(body.get("assumptions").isNull()).isTrue();
        assertThat(body.get("recommendation").isNull()).isTrue();
        assertThat(body.get("options")).isEmpty();
        assertThat(body.get("appliedRates")).isEmpty();
        assertThat(body.get("missingCurrencies")).hasSize(1);
        assertThat(body.at("/missingCurrencies/0").asText()).isEqualTo("USD");
        assertThat(body.at("/unavailableReasons/0/code").asText())
                .isEqualTo("ITEM_CURRENCY_DIFFERS_FROM_BASE");
        assertThat(body.at("/unavailableReasons/0/message").asText())
                .contains("está em USD e sua análise financeira é feita em BRL");
    }

    @Test
    void aRateDatedInTheFutureIsNeverUsed() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today.plusDays(1), "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("EXCHANGE_RATE_REQUIRED");
    }

    @Test
    void anotherOwnersRateNeverConvertsMyItem() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(bruno, CurrencyCode.USD, CurrencyCode.BRL, today, "5.4321");

        JsonNode body = analysis(alice, itemId);

        assertThat(body.get("availability").asText()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(body.get("appliedRates")).isEmpty();
    }

    @Test
    void anotherOwnersItemIsNotFoundEvenWhenTheRateExists() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.4321");

        mockMvc.perform(get("/api/wishlist/{id}/analysis", itemId).cookie(bruno.session()))
                .andExpect(status().isNotFound());
    }

    // ── Nothing converted is stored ──────────────────────────────────────────

    @Test
    void analysingWritesNothingToAnyFinancialTable() throws Exception {
        long itemId = usdItemWithBrlCash("1000.00");
        rate(alice, CurrencyCode.USD, CurrencyCode.BRL, today, "5.4321");
        String before = fingerprint();

        analysis(alice, itemId);
        analysis(alice, itemId);

        assertThat(fingerprint()).isEqualTo(before);
    }

    /**
     * A hash of every column of every row of every business table: amounts,
     * currencies, versions, dates. A row that is rewritten with other values (or a
     * version bump) changes it, which a row count would never notice. Session
     * tables are left out on purpose: the authenticated call itself touches them.
     */
    private String fingerprint() {
        java.util.List<String> tables = jdbc.queryForList("""
                select table_name from information_schema.tables
                where table_schema = 'public' and table_type = 'BASE TABLE'
                  and table_name not like '%session%'
                  and table_name <> 'flyway_schema_history'
                order by table_name
                """, String.class);
        StringBuilder state = new StringBuilder();
        for (String table : tables) {
            String hash = jdbc.queryForObject(
                    "select coalesce(md5(string_agg(r::text, '|' order by r::text)), 'empty')"
                            + " from " + table + " r", String.class);
            state.append(table).append('=').append(hash).append(';');
        }
        return state.toString();
    }
}
