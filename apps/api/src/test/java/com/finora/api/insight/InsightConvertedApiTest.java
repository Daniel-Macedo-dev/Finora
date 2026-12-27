package com.finora.api.insight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * Aggregate insights on converted operands (RF-12) and withheld when the rate
 * behind them is older than 30 days (RF-18).
 *
 * <p>Every date is derived from the injected business {@link Clock}: the month
 * the insights are asked for is the clock's month, flows sit on the first day of
 * a month (never in the future) and a snapshot rate is aged from {@code today}.
 * Fixtures go through the public API, except accounts, transactions and rates,
 * which use the repositories like the neighbouring suites.
 */
class InsightConvertedApiTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private TransactionRepository transactions;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private YearMonth month;
    private YearMonth previous;
    private TestUser user;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today);
        previous = month.minusMonths(1);
        user = registerUser();
    }

    // ── Fixtures ─────────────────────────────────────────────────────────────

    private JsonNode insights(TestUser owner) throws Exception {
        String body = mockMvc.perform(get("/api/insights")
                        .cookie(owner.session()).param("month", month.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private static JsonNode find(JsonNode response, String type) {
        for (JsonNode insight : response.get("insights")) {
            if (insight.get("type").asString().equals(type)) {
                return insight;
            }
        }
        return null;
    }

    private static List<String> strings(JsonNode array) {
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.asString()));
        return values;
    }

    private static List<String> titles(JsonNode response) {
        List<String> titles = new ArrayList<>();
        response.get("insights").forEach(insight -> titles.add(insight.get("title").asString()));
        return titles;
    }

    private static List<String> unavailable(JsonNode response) {
        return strings(response.at("/aggregateCoverage/unavailableRules"));
    }

    private static List<String> stale(JsonNode response) {
        return strings(response.at("/aggregateCoverage/staleRules"));
    }

    private static List<String> missing(JsonNode response) {
        return strings(response.at("/aggregateCoverage/missingCurrencies"));
    }

    private static boolean complete(JsonNode response) {
        return response.at("/aggregateCoverage/complete").asBoolean();
    }

    private static BigDecimal amount(JsonNode insight) {
        return insight.get("amount").decimalValue();
    }

    private static String shortDate(LocalDate date) {
        return date.format(BR_DATE);
    }

    private void rate(TestUser owner, CurrencyCode from, CurrencyCode to, LocalDate date,
            String value) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, date, new BigDecimal(value),
                RateSource.MANUAL));
    }

    private void account(TestUser owner, String name, String balance, CurrencyCode currency) {
        accounts.save(new Account(owner.id(), name, AccountType.CHECKING,
                new BigDecimal(balance), 0, currency));
    }

    private void expense(TestUser owner, String categoryName, String amount, LocalDate date,
            CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(owner.id(), categoryName,
                        CategoryType.EXPENSE)
                .orElseThrow();
        Transaction transaction = new Transaction(owner.id(), TransactionType.EXPENSE,
                new BigDecimal(amount), "Despesa", date, category);
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    /** One income per month over the whole context window; returns the dates used. */
    private List<LocalDate> incomeHistory(TestUser owner, String amount, CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(owner.id(), "Salário", CategoryType.INCOME)
                .orElseThrow();
        List<LocalDate> dates = new ArrayList<>();
        for (int back = 1; back <= 3; back++) {
            LocalDate date = month.minusMonths(back).atDay(5);
            Transaction transaction = new Transaction(owner.id(), TransactionType.INCOME,
                    new BigDecimal(amount), "Receita", date, category);
            transaction.setCurrency(currency);
            transactions.save(transaction);
            dates.add(date);
        }
        return dates;
    }

    private void commitment(TestUser owner, String amount, CurrencyCode currency)
            throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Aluguel", "amount": %s, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 10, "startDate": "%s",
                                 "currency": "%s"}
                                """.formatted(amount,
                                categoryId(owner, "Moradia", CategoryType.EXPENSE),
                                month.minusMonths(6).atDay(10), currency.name())))
                .andExpect(status().isCreated());
    }

    private long card(TestUser owner, CurrencyCode currency) throws Exception {
        return card(owner, currency, 10, 17);
    }

    private long card(TestUser owner, CurrencyCode currency, int closingDay, int dueDay)
            throws Exception {
        String response = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão %s", "brand": "VISA", "creditLimit": 20000,
                                 "closingDay": %d, "dueDay": %d, "currency": "%s"}
                                """.formatted(currency.name(), closingDay, dueDay,
                                currency.name())))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    /** Three installments from today: exactly one lands on next month's invoice. */
    private void spreadPurchase(TestUser owner, long cardId, String total) throws Exception {
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Parcelada", "merchant": "Loja", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": %s, "installmentCount": 3}
                                """.formatted(categoryId(owner, "Compras", CategoryType.EXPENSE),
                                today, total)))
                .andExpect(status().isCreated());
    }

    private void goal(TestUser owner, String name, String target, CurrencyCode currency)
            throws Exception {
        mockMvc.perform(post("/api/goals")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "targetAmount": %s, "currentAmount": 0,
                                 "targetDate": "%s", "currency": "%s"}
                                """.formatted(name, target, month.plusMonths(1).atDay(28),
                                currency.name())))
                .andExpect(status().isCreated());
    }

    private void wishlistItem(TestUser owner, String name, String price, CurrencyCode currency)
            throws Exception {
        String response = mockMvc.perform(post("/api/wishlist")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "priority": "MEDIUM", "status": "MONITORING",
                                 "currency": "%s"}
                                """.formatted(name, currency.name())))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long itemId = objectMapper.readTree(response).get("id").asLong();
        mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Loja", "kind": "CASH", "basePrice": %s,
                                 "shipping": 0, "fees": 0}
                                """.formatted(price)))
                .andExpect(status().isCreated());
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

    /** A month of 1 000 in reais, then 1 500 with 100 dollars in it: +50%. */
    private void growingMonthWithDollars() {
        expense(user, "Alimentação", "1000.00", previous.atDay(1), CurrencyCode.BRL);
        expense(user, "Alimentação", "1000.00", month.atDay(1), CurrencyCode.BRL);
        expense(user, "Lazer", "100.00", month.atDay(1), CurrencyCode.USD);
    }

    // ── RF-12: complete converted operands produce the insight ───────────────

    @Test
    void expenseGrowthAndDominanceAreComputedOnTheConvertedMonth() throws Exception {
        growingMonthWithDollars();
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atDay(1), "5.00");

        JsonNode response = insights(user);

        // 1 000 + 100 USD x 5 = 1 500 against 1 000.
        JsonNode growth = find(response, "EXPENSE_INCREASE");
        assertThat(growth).isNotNull();
        assertThat(amount(growth)).isEqualByComparingTo("500.00");
        assertThat(growth.get("currency").asString()).isEqualTo("BRL");
        assertThat(growth.get("message").asString()).contains("50%");
        // The denominator is the whole converted month: 1 000 of 1 500.
        JsonNode dominant = find(response, "CATEGORY_DOMINANT");
        assertThat(dominant).isNotNull();
        assertThat(dominant.get("message").asString()).contains("Alimentação", "67%");
        assertThat(amount(dominant)).isEqualByComparingTo("1000.00");
        assertThat(complete(response)).isTrue();
        assertThat(unavailable(response)).isEmpty();
        assertThat(stale(response)).isEmpty();
    }

    @Test
    void aForeignCategoryCanBeTheDominantOneOnceConverted() throws Exception {
        expense(user, "Alimentação", "100.00", month.atDay(1), CurrencyCode.BRL);
        expense(user, "Lazer", "100.00", month.atDay(1), CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atDay(1), "5.00");

        JsonNode dominant = find(insights(user), "CATEGORY_DOMINANT");

        // 500 of 600: the dollar category, stated in reais.
        assertThat(dominant).isNotNull();
        assertThat(dominant.get("message").asString()).contains("Lazer", "83%");
        assertThat(amount(dominant)).isEqualByComparingTo("500.00");
        assertThat(dominant.get("currency").asString()).isEqualTo("BRL");
    }

    @Test
    void aForeignCommitmentIsComparedWithIncomeOnceConverted() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        commitment(user, "100.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        JsonNode share = find(response, "COMMITMENT_SHARE_HIGH");
        assertThat(share).isNotNull();
        assertThat(amount(share)).isEqualByComparingTo("500.00");
        assertThat(share.get("currency").asString()).isEqualTo("BRL");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void foreignNextMonthInstallmentsAreComparedWithIncomeOnceConverted() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        spreadPurchase(user, card(user, CurrencyCode.USD), "300.00");
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        // One installment of 100 USD on next month's invoice: 500 of 1 000.
        JsonNode burden = find(response, "CARD_INSTALLMENT_BURDEN_HIGH");
        assertThat(burden).isNotNull();
        assertThat(amount(burden)).isEqualByComparingTo("500.00");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aGoalIsComparedWithASurplusEarnedInDollars() throws Exception {
        // 200 USD a month, each converted on its own day: a 1 000 surplus.
        for (LocalDate date : incomeHistory(user, "200.00", CurrencyCode.USD)) {
            rate(user, CurrencyCode.USD, CurrencyCode.BRL, date, "5.00");
        }
        goal(user, "Pequena", "800.00", CurrencyCode.BRL);
        goal(user, "Grande", "1200.00", CurrencyCode.BRL);

        JsonNode response = insights(user);

        JsonNode offPace = find(response, "GOAL_OFF_PACE");
        assertThat(offPace).isNotNull();
        assertThat(offPace.get("title").asString()).contains("Grande");
        assertThat(titles(response)).noneMatch(title -> title.contains("Pequena"));
        assertThat(complete(response)).isTrue();
    }

    // ── RF-12: a partial or missing operand withholds the rule ───────────────

    @Test
    void aMonthWithoutAnyRateWithholdsGrowthAndDominanceAndNamesTheCurrency() throws Exception {
        growingMonthWithDollars();

        JsonNode response = insights(user);

        assertThat(find(response, "EXPENSE_INCREASE")).isNull();
        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(unavailable(response)).contains("EXPENSE_INCREASE", "CATEGORY_DOMINANT");
        assertThat(missing(response)).containsExactly("USD");
        assertThat(stale(response)).isEmpty();
        assertThat(complete(response)).isFalse();
    }

    @Test
    void aPartiallyConvertedMonthIsWithheldAndBlamesOnlyTheCurrencyWithoutARate()
            throws Exception {
        growingMonthWithDollars();
        expense(user, "Lazer", "50.00", month.atDay(1), CurrencyCode.EUR);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atDay(1), "5.00");

        JsonNode response = insights(user);

        assertThat(find(response, "EXPENSE_INCREASE")).isNull();
        assertThat(unavailable(response)).contains("EXPENSE_INCREASE", "CATEGORY_DOMINANT");
        // The dollar converted: only the euro lacks a quotation.
        assertThat(missing(response)).containsExactly("EUR");
        assertThat(stale(response)).isEmpty();
    }

    @Test
    void partiallyConvertedCashWithholdsAffordabilityAndBlamesOnlyTheMissingCurrency()
            throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        account(user, "Conta USD", "100.00", CurrencyCode.USD);
        account(user, "Conta EUR", "100.00", CurrencyCode.EUR);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");
        wishlistItem(user, "Notebook", "1000.00", CurrencyCode.BRL);

        JsonNode response = insights(user);

        assertThat(find(response, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).containsExactly("EUR");
        assertThat(stale(response)).isEmpty();
    }

    @Test
    void aForeignCommitmentWithoutARateWithholdsTheShareAndNamesTheCurrency() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        commitment(user, "100.00", CurrencyCode.USD);

        JsonNode response = insights(user);

        assertThat(find(response, "COMMITMENT_SHARE_HIGH")).isNull();
        assertThat(unavailable(response)).contains("COMMITMENT_SHARE_HIGH");
        assertThat(missing(response)).containsExactly("USD");
        assertThat(stale(response)).isEmpty();
    }

    @Test
    void noPreviousMonthIsStillAnAbsenceNotARateProblem() throws Exception {
        expense(user, "Alimentação", "1000.00", month.atDay(1), CurrencyCode.BRL);
        expense(user, "Lazer", "100.00", month.atDay(1), CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atDay(1), "5.00");

        JsonNode response = insights(user);

        assertThat(find(response, "EXPENSE_INCREASE")).isNull();
        assertThat(unavailable(response)).doesNotContain("EXPENSE_INCREASE");
        assertThat(complete(response)).isTrue();
    }

    // ── RF-18: the age of the rate, at the boundaries ────────────────────────

    /** Age in days, whether the text owns up to an old rate, whether the rule is withheld. */
    @ParameterizedTest(name = "a snapshot rate aged {0} days: defasada={1}, withheld={2}")
    @CsvSource({
            "7,  false, false",
            "8,  true,  false",
            "30, true,  false",
            "31, true,  true",
    })
    void aWishlistItemFollowsTheAgeOfTodaysRate(int ageDays, boolean old, boolean withheld)
            throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Câmera importada", "100.00", CurrencyCode.USD);
        LocalDate rateDate = today.minusDays(ageDays);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, rateDate, "5.00");

        JsonNode response = insights(user);

        JsonNode viable = find(response, "WISHLIST_AFFORDABLE");
        if (withheld) {
            assertThat(viable).isNull();
            assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
            assertThat(stale(response)).containsExactly("WISHLIST_AFFORDABLE");
            // The rate exists: no currency is blamed.
            assertThat(missing(response)).isEmpty();
            assertThat(complete(response)).isFalse();
            return;
        }
        assertThat(viable).isNotNull();
        assertThat(amount(viable)).isEqualByComparingTo("500.00");
        assertThat(viable.get("message").asString())
                .contains("taxa 5,00 de " + shortDate(rateDate));
        if (old) {
            assertThat(viable.get("message").asString()).contains("defasada");
        } else {
            assertThat(viable.get("message").asString()).doesNotContain("defasada");
        }
        assertThat(stale(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @ParameterizedTest(name = "a dated rate aged {0} days: defasada={1}, withheld={2}")
    @CsvSource({
            "7,  false, false",
            "8,  true,  false",
            "30, true,  false",
            "31, true,  true",
    })
    void expenseGrowthFollowsTheAgeOfTheRateOfTheDay(int ageDays, boolean old, boolean withheld)
            throws Exception {
        growingMonthWithDollars();
        LocalDate rateDate = month.atDay(1).minusDays(ageDays);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, rateDate, "5.00");

        JsonNode response = insights(user);

        JsonNode growth = find(response, "EXPENSE_INCREASE");
        if (withheld) {
            assertThat(growth).isNull();
            assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
            assertThat(stale(response)).contains("EXPENSE_INCREASE", "CATEGORY_DOMINANT");
            assertThat(missing(response)).isEmpty();
            assertThat(complete(response)).isFalse();
            return;
        }
        assertThat(growth).isNotNull();
        assertThat(amount(growth)).isEqualByComparingTo("500.00");
        if (old) {
            assertThat(growth.get("message").asString())
                    .contains("Cotação defasada", "taxa 5,00 de " + shortDate(rateDate));
        } else {
            assertThat(growth.get("message").asString()).doesNotContain("defasada");
        }
        assertThat(stale(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aMissingRateOnAnotherItemKeepsTheRuleOutOfTheStaleList() throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Câmera importada", "100.00", CurrencyCode.USD);
        wishlistItem(user, "Relógio europeu", "100.00", CurrencyCode.EUR);
        // USD is too old, EUR has no rate at all: a fresh USD rate alone would not release it.
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(31), "5.00");

        JsonNode response = insights(user);

        assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
        assertThat(stale(response)).doesNotContain("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).containsExactly("EUR");
    }

    // ── goalPace for a goal in another currency ──────────────────────────────

    @Test
    void aDollarGoalOverTheSurplusIsOffPaceInReais() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        goal(user, "Viagem", "90000.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        // 90 000 USD in one installment x 5 = 450 000 against a 1 000 surplus.
        JsonNode offPace = find(response, "GOAL_OFF_PACE");
        assertThat(offPace).isNotNull();
        assertThat(amount(offPace)).isEqualByComparingTo("450000.00");
        assertThat(offPace.get("currency").asString()).isEqualTo("BRL");
        assertThat(offPace.get("message").asString())
                .contains("US$", "taxa 5,00 de " + shortDate(today));
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aDollarGoalWithinTheSurplusRaisesNothingAndWithholdsNothing() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        goal(user, "Fundo", "100.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        // 100 USD x 5 = 500 against 1 000: on pace.
        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aGoalInACurrencyWithoutARateIsWithheldAndListed() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        goal(user, "Viagem", "90000.00", CurrencyCode.EUR);

        JsonNode response = insights(user);

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(unavailable(response)).contains("GOAL_OFF_PACE");
        assertThat(missing(response)).containsExactly("EUR");
        assertThat(stale(response)).isEmpty();
    }

    @Test
    void aDollarGoalOnARatePastTheLimitIsWithheldForAge() throws Exception {
        incomeHistory(user, "1000.00", CurrencyCode.BRL);
        goal(user, "Viagem", "90000.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(31), "5.00");

        JsonNode response = insights(user);

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(stale(response)).containsExactly("GOAL_OFF_PACE");
        assertThat(missing(response)).isEmpty();
    }

    // ── affordableWishlist for an item in another currency ───────────────────

    @Test
    void aDollarItemWithinTheCashIsAffordableInReais() throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Câmera importada", "100.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        JsonNode viable = find(response, "WISHLIST_AFFORDABLE");
        assertThat(viable).isNotNull();
        assertThat(amount(viable)).isEqualByComparingTo("500.00");
        assertThat(viable.get("currency").asString()).isEqualTo("BRL");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aDollarItemOverTheCashIsNotAffordableAndNotWithheld() throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Câmera cara", "3000.00", CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights(user);

        // 15 000 against 10 000: a real answer ("no"), so nothing is reported.
        assertThat(find(response, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aDollarItemWithoutARateIsWithheldAndListed() throws Exception {
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Câmera importada", "100.00", CurrencyCode.USD);

        JsonNode response = insights(user);

        assertThat(find(response, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).containsExactly("USD");
        assertThat(stale(response)).isEmpty();
    }

    // ── dominant category: the category figures follow the rate rules too ───

    /** A rate of {@code ageDays} days, counted from today, the day card charges convert on. */
    @ParameterizedTest(name = "category-only rate aged {0} days: defasada={1}, withheld={2}")
    @CsvSource({
            "0,  false, false",
            "15, true,  false",
            "45, true,  true",
    })
    void aCategoryFollowsTheAgeOfItsRateWhenTheMonthTotalUsesNone(int ageDays, boolean old,
            boolean withheld) throws Exception {
        foreignPurchaseCancelledByAnUncategorizedRefund(CurrencyCode.USD);
        LocalDate rateDate = today.minusDays(ageDays);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, rateDate, "5.00");

        JsonNode response = insights(user);

        JsonNode dominant = find(response, "CATEGORY_DOMINANT");
        assertThat(missing(response)).isEmpty();
        if (withheld) {
            assertThat(dominant).isNull();
            assertThat(unavailable(response)).containsExactly("CATEGORY_DOMINANT");
            assertThat(stale(response)).containsExactly("CATEGORY_DOMINANT");
            assertThat(complete(response)).isFalse();
            return;
        }
        assertThat(dominant).isNotNull();
        assertThat(amount(dominant)).isEqualByComparingTo("5000.00");
        assertThat(dominant.get("message").asString()).contains("Compras", "100%");
        if (old) {
            assertThat(dominant.get("message").asString())
                    .contains("Cotação defasada", "taxa 5,00 de " + shortDate(rateDate));
        } else {
            assertThat(dominant.get("message").asString()).doesNotContain("defasada");
        }
        assertThat(stale(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aCategoryWithoutARateWithholdsDominanceWhenTheMonthTotalNeedsNone() throws Exception {
        foreignPurchaseCancelledByAnUncategorizedRefund(CurrencyCode.USD);

        JsonNode response = insights(user);

        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(unavailable(response)).containsExactly("CATEGORY_DOMINANT");
        assertThat(stale(response)).isEmpty();
        assertThat(missing(response)).containsExactly("USD");
        assertThat(complete(response)).isFalse();
    }

    /** The category compared need not be the top one: the ranking depends on it. */
    @Test
    void aStaleRateOnASmallerCategoryWithholdsDominanceToo() throws Exception {
        foreignPurchaseCancelledByAnUncategorizedRefund(CurrencyCode.USD);
        expense(user, "Alimentação", "9000.00", month.atDay(1), CurrencyCode.BRL);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(45), "5.00");

        JsonNode response = insights(user);

        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(stale(response)).containsExactly("CATEGORY_DOMINANT");
    }

    @Test
    void aMissingCategoryRateWinsOverAStaleOne() throws Exception {
        foreignPurchaseCancelledByAnUncategorizedRefund(CurrencyCode.USD);
        expense(user, "Lazer", "10.00", month.atDay(1), CurrencyCode.EUR);
        rate(user, CurrencyCode.EUR, CurrencyCode.BRL, month.atDay(1).minusDays(45), "6.00");

        JsonNode response = insights(user);

        // The euro is in the month total (old); the dollar only in a category (absent).
        assertThat(unavailable(response)).contains("CATEGORY_DOMINANT");
        assertThat(stale(response)).doesNotContain("CATEGORY_DOMINANT");
        assertThat(missing(response)).containsExactly("USD");
    }

    /**
     * 1 000 of a foreign purchase in "Compras", refunded without a category on the
     * same invoice, plus 100 reais: the month total nets to 100 and uses no rate,
     * while "Compras" still holds the foreign amount.
     */
    private void foreignPurchaseCancelledByAnUncategorizedRefund(CurrencyCode currency)
            throws Exception {
        long cardId = card(user, currency, 27, 28);
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                                 "totalAmount": 1000.00, "installmentCount": 1}
                                """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                                month.atDay(1))))
                .andExpect(status().isCreated());
        String invoices = mockMvc.perform(get("/api/credit-cards/{id}/invoices", cardId)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long invoiceId = 0;
        for (JsonNode invoice : objectMapper.readTree(invoices)) {
            if (invoice.get("referenceMonth").asString().startsWith(month.toString())) {
                invoiceId = invoice.get("id").asLong();
            }
        }
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/adjustments", cardId, invoiceId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"kind": "REFUND", "description": "Estorno", "amount": 1000.00}
                                """))
                .andExpect(status().isCreated());
        expense(user, "Alimentação", "100.00", month.atDay(1), CurrencyCode.BRL);
    }

    // ── Budgets: the words of the alert ──────────────────────────────────────

    private void budget(TestUser owner, String categoryName, String limit) throws Exception {
        mockMvc.perform(post("/api/budgets")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"month": "%s", "categoryId": %d, "limitAmount": %s}
                                """.formatted(month,
                                categoryId(owner, categoryName, CategoryType.EXPENSE), limit)))
                .andExpect(status().isCreated());
    }

    @Test
    void aBudgetSpentExactlyToItsLimitSaysItWasReachedNotPassed() throws Exception {
        budget(user, "Lazer", "200.00");
        expense(user, "Lazer", "200.00", month.atDay(1), CurrencyCode.BRL);

        JsonNode reached = find(insights(user), "BUDGET_EXCEEDED");

        assertThat(reached).isNotNull();
        assertThat(reached.get("title").asString()).isEqualTo("Limite atingido: Lazer");
        assertThat(reached.get("message").asString())
                .contains("O orçamento de Lazer chegou ao limite")
                .doesNotContain("ultrapassado", "defasada");
        assertThat(reached.get("severity").asString()).isEqualTo("CRITICAL");
        assertThat(amount(reached)).isEqualByComparingTo("0");
    }

    @Test
    void aBudgetOneCentOverStillSaysItWasPassed() throws Exception {
        budget(user, "Lazer", "200.00");
        expense(user, "Lazer", "200.01", month.atDay(1), CurrencyCode.BRL);

        JsonNode over = find(insights(user), "BUDGET_EXCEEDED");

        assertThat(over).isNotNull();
        assertThat(over.get("title").asString()).isEqualTo("Orçamento estourado: Lazer");
        assertThat(over.get("message").asString()).contains("foi ultrapassado");
        assertThat(amount(over)).isEqualByComparingTo("0.01");
    }

    @ParameterizedTest(name = "budget alerts on a rate aged {0} days: defasada={1}, withheld={2}")
    @CsvSource({
            "5,  false, false",
            "15, true,  false",
            "31, true,  true",
    })
    void budgetAlertsOwnUpToAnOldRate(int ageDays, boolean old, boolean withheld)
            throws Exception {
        // 100 dollars x 5 = 500 in each: over a limit of 400, near a limit of 600.
        budget(user, "Lazer", "400.00");
        budget(user, "Alimentação", "600.00");
        expense(user, "Lazer", "100.00", month.atDay(1), CurrencyCode.USD);
        expense(user, "Alimentação", "100.00", month.atDay(1), CurrencyCode.USD);
        LocalDate rateDate = month.atDay(1).minusDays(ageDays);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, rateDate, "5.00");

        JsonNode response = insights(user);

        for (String type : List.of("BUDGET_EXCEEDED", "BUDGET_NEAR_LIMIT")) {
            JsonNode alert = find(response, type);
            if (withheld) {
                assertThat(alert).as(type).isNull();
                continue;
            }
            assertThat(alert).as(type).isNotNull();
            if (old) {
                assertThat(alert.get("message").asString()).as(type).endsWith(
                        " Cotação defasada usada na conversão: USD para BRL, taxa 5,00 de %s."
                                .formatted(shortDate(rateDate)));
            } else {
                assertThat(alert.get("message").asString()).as(type).doesNotContain("defasada");
            }
        }
        if (withheld) {
            assertThat(unavailable(response)).contains("BUDGET_STATUS");
            // The rate exists: no currency is blamed.
            assertThat(missing(response)).isEmpty();
        }
    }

    @Test
    void aBudgetHeldOnlyForAnOldRateIsAStaleRuleUnlessAnotherLacksARate() throws Exception {
        budget(user, "Lazer", "400.00");
        expense(user, "Lazer", "100.00", month.atDay(1), CurrencyCode.USD);
        rate(user, CurrencyCode.USD, CurrencyCode.BRL, month.atDay(1).minusDays(31), "5.00");

        JsonNode oldOnly = insights(user);

        assertThat(unavailable(oldOnly)).contains("BUDGET_STATUS");
        assertThat(stale(oldOnly)).contains("BUDGET_STATUS");
        assertThat(missing(oldOnly)).isEmpty();

        // A second budget with no rate at all: a fresh dollar rate would not release the rule.
        budget(user, "Alimentação", "600.00");
        expense(user, "Alimentação", "10.00", month.atDay(1), CurrencyCode.GBP);

        JsonNode beside = insights(user);

        assertThat(unavailable(beside)).contains("BUDGET_STATUS");
        assertThat(stale(beside)).doesNotContain("BUDGET_STATUS");
        assertThat(missing(beside)).containsExactly("GBP");
    }

    // ── JPY: the converted figures keep the yen's zero decimals ──────────────

    @Test
    void aConvertedYenExpenseDifferenceHasNoDecimals() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        expense(user, "Alimentação", "100000", previous.atDay(1), CurrencyCode.JPY);
        expense(user, "Alimentação", "100000", month.atDay(1), CurrencyCode.JPY);
        expense(user, "Lazer", "1000.00", month.atDay(1), CurrencyCode.USD);
        // 1 000 x 141.6666 = 141 666.6: one rounding, to the yen.
        rate(user, CurrencyCode.USD, CurrencyCode.JPY, month.atDay(1), "141.6666");

        JsonNode growth = find(insights(user), "EXPENSE_INCREASE");

        assertThat(growth).isNotNull();
        assertThat(growth.get("currency").asString()).isEqualTo("JPY");
        // 241 667 against 100 000: the difference is 141 667, a whole number on the wire.
        assertThat(amount(growth)).isEqualByComparingTo("141667");
        assertThat(growth.get("amount").isIntegralNumber())
                .as("the yen amount has no decimal places: %s", growth.get("amount"))
                .isTrue();
    }

    @Test
    void aConvertedYenWishlistCostHasNoDecimals() throws Exception {
        setBaseCurrency(user, CurrencyCode.JPY);
        account(user, "Conta", "100000", CurrencyCode.JPY);
        wishlistItem(user, "Câmera importada", "20.00", CurrencyCode.USD);
        // 20 x 141.6666 = 2 833.332: one rounding, to the yen.
        rate(user, CurrencyCode.USD, CurrencyCode.JPY, today, "141.6666");

        JsonNode viable = find(insights(user), "WISHLIST_AFFORDABLE");

        assertThat(viable).isNotNull();
        assertThat(amount(viable)).isEqualByComparingTo("2833");
        assertThat(viable.get("amount").isIntegralNumber())
                .as("the yen amount has no decimal places: %s", viable.get("amount"))
                .isTrue();
    }

    // ── ownership ────────────────────────────────────────────────────────────

    @Test
    void anotherOwnersRatesAndDataNeverReachMine() throws Exception {
        // Mine: a dollar item and no rate of my own.
        account(user, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(user, "Minha câmera", "100.00", CurrencyCode.USD);

        TestUser other = registerUser();
        account(other, "Conta", "10000.00", CurrencyCode.BRL);
        wishlistItem(other, "Câmera deles", "100.00", CurrencyCode.USD);
        rate(other, CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        // Their rate does not convert my item.
        JsonNode mine = insights(user);
        assertThat(find(mine, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(unavailable(mine)).contains("WISHLIST_AFFORDABLE");
        assertThat(missing(mine)).containsExactly("USD");

        // And my item does not appear in theirs.
        JsonNode theirs = insights(other);
        JsonNode viable = find(theirs, "WISHLIST_AFFORDABLE");
        assertThat(viable).isNotNull();
        assertThat(viable.get("title").asString()).contains("Câmera deles");
        assertThat(titles(theirs)).noneMatch(title -> title.contains("Minha"));
        assertThat(complete(theirs)).isTrue();
    }
}
