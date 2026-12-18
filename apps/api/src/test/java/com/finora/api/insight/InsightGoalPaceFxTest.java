package com.finora.api.insight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import com.finora.api.financialcontext.FinancialContext;
import com.finora.api.financialcontext.FinancialContext.CurrencyAverage;
import com.finora.api.financialcontext.FinancialContext.HistoricalAverage;
import com.finora.api.financialcontext.FinancialContextService;
import com.finora.api.goal.Goal;
import com.finora.api.goal.GoalRepository;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;

/**
 * Goal pace and wishlist affordability when foreign figures sit on either side
 * of the comparison (FX-S8 follow-up).
 *
 * <p>Four things are pinned. A history whose only foreign operand is an expense
 * is converted like any other. A foreign history that nets to exactly zero is a
 * surplus of zero, never a silent "nothing to say". When the surplus (or the
 * cash) cannot be read, every foreign candidate is still resolved, so a
 * currency without a quotation is listed whichever operand failed first. And a
 * foreign goal that asks for nothing is not an off-pace goal.
 *
 * <p>Every date is derived from the injected business {@link Clock}. Fixtures go
 * through the public API where it can express them, and through the
 * repositories where it cannot (a goal asking for less than a cent, a window
 * whose totals the database constraints would never let net to zero).
 */
class InsightGoalPaceFxTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private TransactionRepository transactions;

    @Autowired
    private GoalRepository goalRepository;

    @Autowired
    private Clock clock;

    /** A spy over the real service: untouched unless a test stubs the context. */
    @MockitoSpyBean
    private FinancialContextService contextService;

    private LocalDate today;
    private YearMonth month;
    private TestUser user;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today);
        user = registerUser();
    }

    // ── Fixtures ─────────────────────────────────────────────────────────────

    private JsonNode insights() throws Exception {
        String body = mockMvc.perform(get("/api/insights")
                        .cookie(user.session()).param("month", month.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private static List<JsonNode> all(JsonNode response, String type) {
        List<JsonNode> found = new ArrayList<>();
        for (JsonNode insight : response.get("insights")) {
            if (insight.get("type").asString().equals(type)) {
                found.add(insight);
            }
        }
        return found;
    }

    private static JsonNode find(JsonNode response, String type) {
        List<JsonNode> found = all(response, type);
        return found.isEmpty() ? null : found.get(0);
    }

    private static List<String> strings(JsonNode array) {
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.asString()));
        return values;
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

    private void rate(CurrencyCode from, CurrencyCode to, LocalDate date, String value) {
        rates.saveAndFlush(new ExchangeRate(user.id(), from, to, date, new BigDecimal(value),
                RateSource.MANUAL));
    }

    private void account(String name, String balance, CurrencyCode currency) {
        accounts.save(new Account(user.id(), name, AccountType.CHECKING,
                new BigDecimal(balance), 0, currency));
    }

    private LocalDate incomeDay(int back) {
        return month.minusMonths(back).atDay(5);
    }

    private LocalDate expenseDay(int back) {
        return month.minusMonths(back).atDay(6);
    }

    private void income(String amount, int back, CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(user.id(), "Salário", CategoryType.INCOME)
                .orElseThrow();
        Transaction transaction = new Transaction(user.id(), TransactionType.INCOME,
                new BigDecimal(amount), "Receita", incomeDay(back), category);
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    private void expense(String amount, int back, CurrencyCode currency) {
        var category = categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(user.id(), "Alimentação",
                        CategoryType.EXPENSE)
                .orElseThrow();
        Transaction transaction = new Transaction(user.id(), TransactionType.EXPENSE,
                new BigDecimal(amount), "Despesa", expenseDay(back), category);
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    /** The same income on the 5th of each of the three months of the window. */
    private void incomeHistory(String amount, CurrencyCode currency) {
        for (int back = 1; back <= 3; back++) {
            income(amount, back, currency);
        }
    }

    /** The same expense on the 6th of each of the three months of the window. */
    private void expenseHistory(String amount, CurrencyCode currency) {
        for (int back = 1; back <= 3; back++) {
            expense(amount, back, currency);
        }
    }

    private void rateOnEveryExpenseDay(CurrencyCode from, String value) {
        for (int back = 1; back <= 3; back++) {
            rate(from, CurrencyCode.BRL, expenseDay(back), value);
        }
    }

    /** One quotation so old that every day of the window reads it as past the limit. */
    private void staleRateForTheWholeWindow(CurrencyCode from) {
        rate(from, CurrencyCode.BRL, incomeDay(3).minusDays(31), "5.00");
    }

    /** A goal due next month: its suggested contribution is the whole remainder. */
    private void goal(String name, String target, CurrencyCode currency) throws Exception {
        mockMvc.perform(post("/api/goals")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "targetAmount": %s, "currentAmount": 0,
                                 "targetDate": "%s", "currency": "%s"}
                                """.formatted(name, target, month.plusMonths(1).atDay(28),
                                currency.name())))
                .andExpect(status().isCreated());
    }

    /** A goal the API cannot express: three monthly installments of a fraction of a cent. */
    private void tinyGoal(String name, String target, CurrencyCode currency) {
        Goal goal = new Goal(user.id(), name, new BigDecimal(target), BigDecimal.ZERO,
                today.plusMonths(3));
        goal.setCurrency(currency);
        goalRepository.saveAndFlush(goal);
    }

    private void wishlistItem(String name, String price, CurrencyCode currency) throws Exception {
        String response = mockMvc.perform(post("/api/wishlist")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "priority": "MEDIUM", "status": "MONITORING",
                                 "currency": "%s"}
                                """.formatted(name, currency.name())))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long itemId = objectMapper.readTree(response).get("id").asLong();
        mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Loja", "kind": "CASH", "basePrice": %s,
                                 "shipping": 0, "fees": 0}
                                """.formatted(price)))
                .andExpect(status().isCreated());
    }

    /**
     * Makes the real context report a history whose foreign activity nets to zero
     * in every flow: no base average, base-complete, yet history exists. The
     * database constraints keep a real window from netting to zero in a flow, so
     * the shape is injected at the one seam the insights read it through.
     */
    private void stubZeroNetForeignHistory() {
        doAnswer(invocation -> {
            FinancialContext real = (FinancialContext) invocation.callRealMethod();
            HistoricalAverage zeroNet = new HistoricalAverage(
                    List.of(new CurrencyAverage("USD", BigDecimal.ZERO.setScale(2), 1)),
                    true, true, null, 0, List.of());
            return new FinancialContext(real.baseCurrency(), real.availableCash(), zeroNet,
                    zeroNet, zeroNet, real.monthlyCommitments(), real.cardOutstanding(),
                    real.nextMonthCardInstallments(), real.missingCurrencies());
        }).when(contextService).buildConverted(any(), any());
    }

    // ── Item 1, end to end: base income, dollar expenses ─────────────────────

    @Test
    void aGoalIsMeasuredAgainstASurplusWhoseOnlyForeignOperandIsAnExpense() throws Exception {
        incomeHistory("1000.00", CurrencyCode.BRL);
        expenseHistory("100.00", CurrencyCode.USD);
        rateOnEveryExpenseDay(CurrencyCode.USD, "2.00");
        // 1 000 of income less 100 USD x 2 = 200: a 800 surplus a month.
        goal("Grande", "900.00", CurrencyCode.BRL);
        goal("Pequena", "700.00", CurrencyCode.BRL);

        JsonNode response = insights();

        List<JsonNode> offPace = all(response, "GOAL_OFF_PACE");
        assertThat(offPace).hasSize(1);
        assertThat(offPace.get(0).get("title").asString()).contains("Grande");
        assertThat(amount(offPace.get(0))).isEqualByComparingTo("900.00");
        assertThat(offPace.get(0).get("message").asString()).contains("800,00");
        assertThat(unavailable(response)).doesNotContain("GOAL_OFF_PACE");
        assertThat(missing(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void withoutTheDollarRateTheGoalIsWithheldAndTheDollarIsListed() throws Exception {
        incomeHistory("1000.00", CurrencyCode.BRL);
        expenseHistory("100.00", CurrencyCode.USD);
        goal("Grande", "900.00", CurrencyCode.BRL);

        JsonNode response = insights();

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(unavailable(response)).contains("GOAL_OFF_PACE");
        assertThat(missing(response)).containsExactly("USD");
        assertThat(stale(response)).isEmpty();
        assertThat(complete(response)).isFalse();
    }

    // ── Item 2: a foreign history that nets to zero ──────────────────────────

    @Test
    void aDollarHistoryThatNetsToZeroIsAZeroSurplusAndABaseGoalIsOffPace() throws Exception {
        for (int back = 1; back <= 3; back++) {
            income("10.00", back, CurrencyCode.USD);
            expense("10.00", back, CurrencyCode.USD);
            rate(CurrencyCode.USD, CurrencyCode.BRL, incomeDay(back), "5.00");
            rate(CurrencyCode.USD, CurrencyCode.BRL, expenseDay(back), "5.00");
        }
        goal("Reserva", "300.00", CurrencyCode.BRL);

        JsonNode response = insights();

        JsonNode offPace = find(response, "GOAL_OFF_PACE");
        assertThat(offPace).as("a zero surplus cannot fund a goal").isNotNull();
        assertThat(offPace.get("message").asString()).contains("sobra média mensal de", "0,00");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void anInjectedZeroNetForeignHistoryIsAZeroSurplusForABaseGoal() throws Exception {
        stubZeroNetForeignHistory();
        goal("Reserva", "300.00", CurrencyCode.BRL);

        JsonNode response = insights();

        JsonNode offPace = find(response, "GOAL_OFF_PACE");
        assertThat(offPace).as("a usable operand without an amount is a zero, not silence")
                .isNotNull();
        assertThat(amount(offPace)).isEqualByComparingTo("300.00");
        assertThat(offPace.get("message").asString()).contains("sobra média mensal de", "0,00");
        assertThat(unavailable(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void anInjectedZeroNetForeignHistoryIsAZeroSurplusForAForeignGoalToo() throws Exception {
        stubZeroNetForeignHistory();
        rate(CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");
        goal("Viagem", "100.00", CurrencyCode.USD);

        JsonNode response = insights();

        JsonNode offPace = find(response, "GOAL_OFF_PACE");
        assertThat(offPace).isNotNull();
        // 100 USD in one installment x 5, against nothing to spare.
        assertThat(amount(offPace)).isEqualByComparingTo("500.00");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aGoalWithNothingLeftToSaveIsNotOffPaceAgainstAZeroSurplus() throws Exception {
        stubZeroNetForeignHistory();
        // Already reached: not in progress, so there is no contribution to compare.
        mockMvc.perform(post("/api/goals")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Pronta", "targetAmount": 100.00, "currentAmount": 100.00,
                                 "targetDate": "%s", "currency": "BRL"}
                                """.formatted(month.plusMonths(1).atDay(28))))
                .andExpect(status().isCreated());

        assertThat(find(insights(), "GOAL_OFF_PACE")).isNull();
    }

    @Test
    void aGenuinelyAbsentHistoryStaysAnOrdinarySilence() throws Exception {
        goal("Reserva", "300.00", CurrencyCode.BRL);

        JsonNode response = insights();

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(unavailable(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    // ── A1: every candidate is resolved before the rule is withheld ──────────

    @Test
    void aStaleSurplusStillListsTheCurrencyOfAGoalWithoutARate() throws Exception {
        incomeHistory("200.00", CurrencyCode.USD);
        staleRateForTheWholeWindow(CurrencyCode.USD);
        goal("Viagem", "90000.00", CurrencyCode.EUR);

        JsonNode response = insights();

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(unavailable(response)).contains("GOAL_OFF_PACE");
        assertThat(missing(response)).containsExactly("EUR");
        // A fresh dollar rate alone would not release it: the euro has none.
        assertThat(stale(response)).doesNotContain("GOAL_OFF_PACE");
        assertThat(complete(response)).isFalse();
    }

    @Test
    void aMissingSurplusRateAndAGoalWithoutARateListBothCurrencies() throws Exception {
        incomeHistory("200.00", CurrencyCode.USD);
        goal("Viagem", "90000.00", CurrencyCode.EUR);

        JsonNode response = insights();

        assertThat(unavailable(response)).contains("GOAL_OFF_PACE");
        assertThat(missing(response)).containsExactlyInAnyOrder("USD", "EUR");
        assertThat(stale(response)).doesNotContain("GOAL_OFF_PACE");
    }

    @Test
    void aStaleSurplusWithGoalsThatHaveRatesStaysWithheldForAgeOnly() throws Exception {
        incomeHistory("200.00", CurrencyCode.USD);
        staleRateForTheWholeWindow(CurrencyCode.USD);
        goal("Viagem", "90000.00", CurrencyCode.USD);
        goal("Reserva", "300.00", CurrencyCode.BRL);

        JsonNode response = insights();

        assertThat(find(response, "GOAL_OFF_PACE")).isNull();
        assertThat(stale(response)).containsExactly("GOAL_OFF_PACE");
        assertThat(missing(response)).isEmpty();
    }

    @Test
    void staleCashStillListsTheCurrencyOfAWishlistItemWithoutARate() throws Exception {
        account("Conta USD", "100.00", CurrencyCode.USD);
        rate(CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(31), "5.00");
        wishlistItem("Relógio europeu", "100.00", CurrencyCode.EUR);

        JsonNode response = insights();

        assertThat(find(response, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).containsExactly("EUR");
        assertThat(stale(response)).doesNotContain("WISHLIST_AFFORDABLE");
        assertThat(complete(response)).isFalse();
    }

    @Test
    void missingCashRateAndAWishlistItemWithoutARateListBothCurrencies() throws Exception {
        account("Conta USD", "100.00", CurrencyCode.USD);
        wishlistItem("Relógio europeu", "100.00", CurrencyCode.EUR);

        JsonNode response = insights();

        assertThat(unavailable(response)).contains("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).containsExactlyInAnyOrder("USD", "EUR");
    }

    @Test
    void staleCashWithItemsThatHaveRatesStaysWithheldForAgeOnly() throws Exception {
        account("Conta USD", "100.00", CurrencyCode.USD);
        rate(CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(31), "5.00");
        wishlistItem("Câmera importada", "10.00", CurrencyCode.USD);

        JsonNode response = insights();

        assertThat(find(response, "WISHLIST_AFFORDABLE")).isNull();
        assertThat(stale(response)).containsExactly("WISHLIST_AFFORDABLE");
        assertThat(missing(response)).isEmpty();
    }

    // ── A2: a foreign goal that asks for nothing is not off pace ─────────────

    @Test
    void aYenGoalWithAZeroContributionIsSkippedAgainstANegativeSurplus() throws Exception {
        expenseHistory("1000.00", CurrencyCode.BRL);
        // 0.01 yen over three installments rounds to a contribution of 0.00.
        tinyGoal("Iene", "0.01", CurrencyCode.JPY);

        JsonNode response = insights();

        assertThat(all(response, "GOAL_OFF_PACE")).isEmpty();
        response.get("insights").forEach(insight ->
                assertThat(insight.get("message").asString()).doesNotContain(", )"));
        assertThat(unavailable(response)).isEmpty();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aForeignGoalWhoseConvertedAmountRoundsToZeroIsSkipped() throws Exception {
        expenseHistory("1000.00", CurrencyCode.BRL);
        // 1.50 yen over three installments is 0.50 a month: 0.00005 reais, a zero.
        tinyGoal("Iene", "1.50", CurrencyCode.JPY);
        rate(CurrencyCode.JPY, CurrencyCode.BRL, today, "0.0001");

        JsonNode response = insights();

        assertThat(all(response, "GOAL_OFF_PACE")).isEmpty();
        response.get("insights").forEach(insight ->
                assertThat(insight.get("message").asString()).doesNotContain("R$ 0,00,"));
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aRealForeignGoalNextToAZeroOneIsStillOffPace() throws Exception {
        expenseHistory("1000.00", CurrencyCode.BRL);
        tinyGoal("Iene", "0.01", CurrencyCode.JPY);
        goal("Viagem", "100.00", CurrencyCode.USD);
        rate(CurrencyCode.USD, CurrencyCode.BRL, today, "5.00");

        JsonNode response = insights();

        List<JsonNode> offPace = all(response, "GOAL_OFF_PACE");
        assertThat(offPace).hasSize(1);
        assertThat(offPace.get(0).get("title").asString()).contains("Viagem");
        assertThat(amount(offPace.get(0))).isEqualByComparingTo("500.00");
    }
}
