package com.finora.api.insight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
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
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * "Compra viável" reads the same recorded coming days as "Posso comprar isso?".
 * Every date is derived from the injected business {@link Clock}.
 */
class InsightWishlistUpcomingExpensesTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private TestUser alice;
    private long checking;

    @BeforeEach
    void aThousandInTheAccountAndNoReserve() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
        reserve("0");
        checking = account(alice, "Conta", "BRL", "1000.00");
    }

    // ── The lowest point of the coming days ──────────────────────────────────

    @Test
    void anExpenseRecordedForTomorrowTakesTheInsightAwayAsTheAnalysisDoes() throws Exception {
        long item = item("Notebook", "800.00", "BRL");
        expense(checking, "900.00", today.plusDays(1));

        JsonNode response = insights();

        assertThat(viable(response)).isEmpty();
        // Money short is an answer, not something withheld.
        assertThat(response.at("/aggregateCoverage/complete").asBoolean()).isTrue();
        assertThat(analysis(item).at("/options/0/safe").asBoolean()).isFalse();
    }

    @Test
    void theReserveIsKeptAboveTheLowestPoint() throws Exception {
        reserve("50");
        item("Cabe", "50.00", "BRL");
        item("Não cabe", "50.01", "BRL");
        expense(checking, "900.00", today.plusDays(1));

        assertThat(viable(insights())).containsExactly("Compra viável: Cabe");
    }

    @Test
    void anIncomeRecordedForTodayCoversTheFutureExpense() throws Exception {
        item("Notebook", "800.00", "BRL");
        expense(checking, "900.00", today.plusDays(1));
        income(checking, "2000.00", today);

        assertThat(viable(insights())).containsExactly("Compra viável: Notebook");
    }

    @Test
    void anIncomeRecordedForTheDayAfterTheExpenseDoesNotHelp() throws Exception {
        item("Notebook", "800.00", "BRL");
        expense(checking, "900.00", today.plusDays(1));
        income(checking, "2000.00", today.plusDays(2));

        assertThat(viable(insights())).isEmpty();
    }

    // ── What changes nothing ─────────────────────────────────────────────────

    @Test
    void anExpenseThirtyOneDaysAheadIsOutOfTheWindow() throws Exception {
        item("Notebook", "800.00", "BRL");
        expense(checking, "900.00", today.plusDays(31));

        assertThat(viable(insights())).containsExactly("Compra viável: Notebook");
    }

    @Test
    void anotherUsersExpenseChangesNothing() throws Exception {
        item("Notebook", "800.00", "BRL");
        TestUser bruno = registerUser("Bruno");
        long his = account(bruno, "Conta dele", "BRL", "0.00");
        record(bruno, "EXPENSE", his, "900.00", today.plusDays(1), null);

        assertThat(viable(insights())).containsExactly("Compra viável: Notebook");
    }

    @Test
    void aTransferBetweenOwnAccountsChangesNothing() throws Exception {
        item("Notebook", "800.00", "BRL");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        record(alice, "EXPENSE", checking, "900.00", today.plusDays(1), "PIX");
        record(alice, "INCOME", savings, "900.00", today.plusDays(1), "PIX");

        assertThat(viable(insights())).containsExactly("Compra viável: Notebook");
    }

    // ── Currencies of the coming days ────────────────────────────────────────

    @Test
    void aFutureExpenseInAnotherCurrencyCountsConverted() throws Exception {
        item("Cabe", "100.00", "BRL");
        item("Não cabe", "800.00", "BRL");
        expense(dollarAccount(), "180.00", today.plusDays(1));
        rate("5.00", today);

        JsonNode response = insights();

        // 1 000 − 180 × 5 = 100.
        assertThat(viable(response)).containsExactly("Compra viável: Cabe");
        assertThat(response.at("/aggregateCoverage/complete").asBoolean()).isTrue();
        assertThat(message(response)).doesNotContain("defasada");
    }

    @Test
    void aFutureExpenseWithoutARateWithholdsTheRuleAndNamesTheCurrencies() throws Exception {
        item("Notebook", "800.00", "BRL");
        item("Câmera europeia", "10.00", "EUR");
        expense(dollarAccount(), "1.00", today.plusDays(1));

        JsonNode response = insightsOfLastMonth();

        assertThat(viable(response)).isEmpty();
        assertThat(strings(response.at("/aggregateCoverage/unavailableRules")))
                .containsExactly("WISHLIST_AFFORDABLE");
        // The item's own currency is listed too: a dollar rate alone would not do.
        assertThat(strings(response.at("/aggregateCoverage/missingCurrencies")))
                .containsExactlyInAnyOrder("USD", "EUR");
        assertThat(strings(response.at("/aggregateCoverage/staleRules"))).isEmpty();
    }

    @Test
    void aFutureExpenseWithARatePastTheLimitWithholdsTheRuleForAge() throws Exception {
        item("Notebook", "800.00", "BRL");
        expense(dollarAccount(), "1.00", today.plusDays(1));
        rate("5.00", today.minusDays(31));

        JsonNode response = insightsOfLastMonth();

        assertThat(viable(response)).isEmpty();
        assertThat(strings(response.at("/aggregateCoverage/unavailableRules")))
                .containsExactly("WISHLIST_AFFORDABLE");
        assertThat(strings(response.at("/aggregateCoverage/staleRules")))
                .containsExactly("WISHLIST_AFFORDABLE");
        assertThat(strings(response.at("/aggregateCoverage/missingCurrencies"))).isEmpty();
    }

    @Test
    void aStaleRateOfAFutureRowIsCited() throws Exception {
        item("Notebook", "800.00", "BRL");
        expense(dollarAccount(), "1.00", today.plusDays(1));
        LocalDate rateDate = today.minusDays(8);
        rate("5.00", rateDate);

        JsonNode response = insights();

        assertThat(viable(response)).containsExactly("Compra viável: Notebook");
        assertThat(message(response)).contains(
                "Cotação defasada usada na conversão: USD para BRL, taxa 5,00 de "
                        + rateDate.format(BR_DATE));
    }

    // ── Several items ────────────────────────────────────────────────────────

    @Test
    void onlyTheItemThatFitsUnderTheLowestPointAppears() throws Exception {
        item("Cabe", "100.00", "BRL");
        item("Não cabe", "800.00", "BRL");
        expense(checking, "900.00", today.plusDays(1));

        assertThat(viable(insights())).containsExactly("Compra viável: Cabe");
    }

    @Test
    void anItemInAnotherCurrencyFollowsTheSameRule() throws Exception {
        item("Cabo", "20.00", "USD");
        item("Câmera", "160.00", "USD");
        expense(checking, "900.00", today.plusDays(1));
        rate("5.00", today);

        // 100 and 800 reais against a lowest point of 100.
        assertThat(viable(insights())).containsExactly("Compra viável: Cabo");
    }

    // ── Fixtures, through the public API ─────────────────────────────────────
    // Exchange rates use the repository, like the neighbouring suites.

    private void reserve(String amount) throws Exception {
        mockMvc.perform(put("/api/settings")
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "BRL", "minimumCashBuffer": %s,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """.formatted(amount)))
                .andExpect(status().isOk());
    }

    private long account(TestUser owner, String name, String currency, String opening)
            throws Exception {
        return create(owner, "/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "currency": "%s"}
                """.formatted(name, opening, currency));
    }

    private long dollarAccount() throws Exception {
        return account(alice, "Checking", "USD", "0.00");
    }

    private void expense(long account, String amount, LocalDate date) throws Exception {
        record(alice, "EXPENSE", account, amount, date, null);
    }

    private void income(long account, String amount, LocalDate date) throws Exception {
        record(alice, "INCOME", account, amount, date, null);
    }

    private void record(TestUser owner, String type, long account, String amount, LocalDate date,
            String method) throws Exception {
        String category = type.equals("INCOME") ? "Salário" : "Assinaturas";
        create(owner, "/api/transactions", """
                {"type": "%s", "amount": %s, "description": "Lançamento", "date": "%s",
                 "categoryId": %d, "accountId": %d, "paymentMethod": %s}
                """.formatted(type, amount, date,
                categoryId(owner, category, CategoryType.valueOf(type)), account,
                method == null ? "null" : "\"" + method + "\""));
    }

    private void rate(String value, LocalDate date) {
        rates.saveAndFlush(new ExchangeRate(alice.id(), CurrencyCode.USD, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    /** A wishlist item with one cash option. */
    private long item(String name, String price, String currency) throws Exception {
        long item = create(alice, "/api/wishlist", """
                {"name": "%s", "priority": "MEDIUM", "currency": "%s"}
                """.formatted(name, currency));
        create(alice, "/api/wishlist/" + item + "/options", """
                {"merchant": "Loja", "kind": "CASH", "basePrice": %s, "shipping": 0, "fees": 0}
                """.formatted(price));
        return item;
    }

    private long create(TestUser owner, String path, String body) throws Exception {
        String response = mockMvc.perform(post(path)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private JsonNode insights() throws Exception {
        return insightsOf(YearMonth.from(today));
    }

    /**
     * Last month holds none of these rows, so its monthly rules stay silent and
     * the coverage reports the wishlist rule alone.
     */
    private JsonNode insightsOfLastMonth() throws Exception {
        return insightsOf(YearMonth.from(today).minusMonths(1));
    }

    private JsonNode insightsOf(YearMonth month) throws Exception {
        return read(get("/api/insights").cookie(alice.session())
                .param("month", month.toString()));
    }

    private JsonNode analysis(long item) throws Exception {
        return read(get("/api/wishlist/{id}/analysis", item).cookie(alice.session()));
    }

    private JsonNode read(org.springframework.test.web.servlet.RequestBuilder request)
            throws Exception {
        String body = mockMvc.perform(request)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    /** The titles of the "Compra viável" insights. */
    private static List<String> viable(JsonNode response) {
        assertThat(response.get("insights").isArray()).as("insights in %s", response).isTrue();
        List<String> titles = new ArrayList<>();
        response.get("insights").forEach(insight -> {
            if (insight.get("type").asString().equals("WISHLIST_AFFORDABLE")) {
                titles.add(insight.get("title").asString());
            }
        });
        return titles;
    }

    /** The message of the first "Compra viável" insight. */
    private static String message(JsonNode response) {
        for (JsonNode insight : response.get("insights")) {
            if (insight.get("type").asString().equals("WISHLIST_AFFORDABLE")) {
                return insight.get("message").asString();
            }
        }
        throw new AssertionError("no WISHLIST_AFFORDABLE in " + response);
    }

    private static List<String> strings(JsonNode array) {
        assertThat(array.isArray()).isTrue();
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.asString()));
        return values;
    }
}
