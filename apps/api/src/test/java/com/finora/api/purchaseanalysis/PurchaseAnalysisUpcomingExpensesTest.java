package com.finora.api.purchaseanalysis;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;

/**
 * "Posso comprar isso?" reads what the owner already recorded on accounts for
 * the coming days. Every date is derived from the injected business
 * {@link Clock}.
 */
class PurchaseAnalysisUpcomingExpensesTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @Autowired
    private AccountRepository accounts;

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
    void anExpenseRecordedForTomorrowMakesTheCashPurchaseUnsafe() throws Exception {
        expense(checking, "900.00", today.plusDays(1));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(codes(body)).containsExactly("UPCOMING_EXPENSES");
        assertThat(body.at("/options/0/issues/0/blocking").asBoolean()).isTrue();
        assertThat(body.at("/options/0/issues/0/message").asString())
                .startsWith("Com o que você já lançou até " + today.plusDays(1).format(BR_DATE))
                .contains("800,00")
                .contains("700,00")
                .contains("abaixo da reserva mínima de");
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("1000.00");
        assertThat(decimal(body, "/options/0/cashAfterPurchase")).isEqualByComparingTo("200.00");
        assertThat(body.at("/recommendation/type").asString()).isEqualTo("WAIT");
        // 800 up front against a lowest point of 100.
        assertThat(decimal(body, "/recommendation/requiredAdditionalCash"))
                .isEqualByComparingTo("700.00");
    }

    @Test
    void analysingAgainAfterRecordingAFutureExpenseNoLongerSaysItIsSafe() throws Exception {
        long item = cashItem("800.00");
        assertThat(analysis(item).at("/options/0/safe").asBoolean()).isTrue();

        expense(checking, "900.00", today.plusDays(1));

        JsonNode body = analysis(item);
        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(codes(body)).containsExactly("UPCOMING_EXPENSES");
    }

    @Test
    void theMessageCarriesTheDayOfTheLowestPoint() throws Exception {
        expense(checking, "500.00", today.plusDays(3));
        expense(checking, "400.00", today.plusDays(10));
        income(checking, "5000.00", today.plusDays(20));
        expense(checking, "100.00", today.plusDays(25));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.at("/options/0/issues/0/message").asString())
                .contains("até " + today.plusDays(10).format(BR_DATE))
                .contains("700,00");
    }

    @Test
    void anIncomeAlreadyRecordedTodayCoversTheFutureExpense() throws Exception {
        expense(checking, "900.00", today.plusDays(1));
        income(checking, "2000.00", today);

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.at("/options/0/safe").asBoolean()).isTrue();
        assertThat(codes(body)).isEmpty();
        assertThat(body.at("/recommendation/type").asString()).isEqualTo("BUY_CASH");
    }

    @Test
    void anIncomeRecordedBeforeTheExpenseHelps() throws Exception {
        income(checking, "2000.00", today.plusDays(1));
        expense(checking, "900.00", today.plusDays(2));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.at("/options/0/safe").asBoolean()).isTrue();
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("1000.00");
    }

    @Test
    void anIncomeRecordedForTheDayAfterTheExpenseDoesNotHelp() throws Exception {
        expense(checking, "900.00", today.plusDays(1));
        income(checking, "2000.00", today.plusDays(2));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(codes(body)).containsExactly("UPCOMING_EXPENSES");
    }

    @Test
    void onTheSameDayTheExpenseCountsBeforeTheIncome() throws Exception {
        income(checking, "2000.00", today.plusDays(1));
        expense(checking, "900.00", today.plusDays(1));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(codes(body)).containsExactly("UPCOMING_EXPENSES");
    }

    // ── The window ───────────────────────────────────────────────────────────

    @Test
    void anExpenseDatedTodayIsTodaysMoneyAndRaisesNoNewIssue() throws Exception {
        expense(checking, "900.00", today);

        JsonNode body = analysis(cashItem("50.00"));

        assertThat(codes(body)).isEmpty();
        assertThat(decimal(body, "/assumptions/availableCash")).isEqualByComparingTo("100.00");
    }

    @Test
    void theThirtiethDayCountsAndTheThirtyFirstDoesNot() throws Exception {
        long item = cashItem("800.00");
        expense(checking, "900.00", today.plusDays(31));
        assertThat(codes(analysis(item))).isEmpty();

        expense(checking, "900.00", today.plusDays(30));
        assertThat(codes(analysis(item))).containsExactly("UPCOMING_EXPENSES");
    }

    // ── Currencies ───────────────────────────────────────────────────────────

    @Test
    void aFutureExpenseInAnotherCurrencyIsConvertedAtTodaysRate() throws Exception {
        long dollars = account(alice, "Checking", "USD", "0.00");
        expense(dollars, "180.00", today.plusDays(1));
        rate("5.00", today);

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.get("availability").asString()).isEqualTo("AVAILABLE");
        assertThat(codes(body)).containsExactly("UPCOMING_EXPENSES");
        assertThat(body.at("/options/0/issues/0/message").asString()).contains("700,00");
        assertThat(body.get("appliedRates")).hasSize(1);
        assertThat(body.at("/appliedRates/0/from").asString()).isEqualTo("USD");
    }

    @Test
    void aFutureExpenseWithoutARateAsksForTheRate() throws Exception {
        long dollars = account(alice, "Checking", "USD", "0.00");
        expense(dollars, "180.00", today.plusDays(1));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.get("availability").asString()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(body.get("recommendation").isNull()).isTrue();
        assertThat(body.get("options")).isEmpty();
        assertThat(body.get("missingCurrencies")).hasSize(1);
        assertThat(body.at("/missingCurrencies/0").asString()).isEqualTo("USD");
        assertThat(body.at("/unavailableReasons/0/code").asString())
                .isEqualTo("UPCOMING_CASH_INCOMPLETE");
        assertThat(body.at("/unavailableReasons/0/message").asString()).contains("USD");
    }

    @Test
    void aFutureExpenseWithAnOldRateWithholdsTheVerdict() throws Exception {
        long dollars = account(alice, "Checking", "USD", "0.00");
        expense(dollars, "180.00", today.plusDays(1));
        rate("5.00", today.minusDays(31));

        JsonNode body = analysis(cashItem("800.00"));

        assertThat(body.get("availability").asString()).isEqualTo("RATE_STALE");
        assertThat(body.get("recommendation").isNull()).isTrue();
    }

    // ── What changes nothing ─────────────────────────────────────────────────

    @Test
    void anotherUsersRowsChangeNothingAndARowWithoutAnAccountOnlyAddsItsWarning()
            throws Exception {
        long item = cashItem("800.00");
        JsonNode before = analysis(item);

        TestUser bruno = registerUser("Bruno");
        long his = account(bruno, "Conta dele", "BRL", "0.00");
        record(bruno, "EXPENSE", his, "900.00", today.plusDays(1), null);
        assertThat(analysis(item)).isEqualTo(before);

        record(alice, "EXPENSE", null, "900.00", today.plusDays(1), null);

        // It moves no cash, so the only news is that the analysis does not count it.
        JsonNode expected = before.deepCopy();
        ((ArrayNode) expected.at("/recommendation/warnings")).add("O caixa desta análise não conta "
                + "R$\u00a0900,00 em contas previstas e faturas com vencimento até "
                + today.plusDays(30).format(BR_DATE) + ".");
        assertThat(analysis(item)).isEqualTo(expected);
    }

    @Test
    void anArchivedAccountIsOutOfTheCashAndSoAreItsRows() throws Exception {
        long old = account(alice, "Antiga", "BRL", "0.00");
        expense(old, "900.00", today.plusDays(1));
        Account archived = accounts.findById(old).orElseThrow();
        archived.setArchived(true);
        accounts.saveAndFlush(archived);

        assertThat(codes(analysis(cashItem("800.00")))).isEmpty();
    }

    @Test
    void transfersBetweenOwnAccountsChangeNothing() throws Exception {
        long savings = account(alice, "Reserva", "BRL", "0.00");
        long item = cashItem("800.00");
        JsonNode before = analysis(item);

        transfer(checking, savings, "900.00", today.plusDays(1), "BANK_TRANSFER");
        transfer(savings, checking, "950.00", today.plusDays(2), "PIX");

        assertThat(analysis(item)).isEqualTo(before);
    }

    @Test
    void aChainOfTransfersOnOneDayChangesNothing() throws Exception {
        long savings = account(alice, "Reserva", "BRL", "0.00");
        long investment = account(alice, "Investimento", "BRL", "0.00");
        long item = cashItem("800.00");
        JsonNode before = analysis(item);

        // The rows come back in no set order, so each account takes each place once.
        long[][] chains = {
                {checking, savings, investment}, {checking, investment, savings},
                {savings, checking, investment}, {savings, investment, checking},
                {investment, checking, savings}, {investment, savings, checking}};
        for (int i = 0; i < chains.length; i++) {
            LocalDate date = today.plusDays(i + 1);
            transfer(chains[i][0], chains[i][1], "900.00", date, "PIX");
            transfer(chains[i][1], chains[i][2], "900.00", date, "PIX");
        }

        assertThat(analysis(item)).isEqualTo(before);
    }

    @Test
    void oneIncomeCancelsOnlyOneTransferLeg() throws Exception {
        long savings = account(alice, "Reserva", "BRL", "0.00");
        transfer(checking, savings, "900.00", today.plusDays(1), "PIX");
        record(alice, "EXPENSE", checking, "900.00", today.plusDays(1), "PIX");

        assertThat(codes(analysis(cashItem("800.00")))).containsExactly("UPCOMING_EXPENSES");
    }

    @Test
    void equalAmountsThatAreNotATransferStillCountTheExpenseFirst() throws Exception {
        long savings = account(alice, "Reserva", "BRL", "0.00");
        // The same account on both sides, then two accounts without a transfer method.
        transfer(checking, checking, "900.00", today.plusDays(1), "PIX");
        long item = cashItem("800.00");
        assertThat(codes(analysis(item))).containsExactly("UPCOMING_EXPENSES");

        record(alice, "EXPENSE", checking, "950.00", today.plusDays(2), "DEBIT");
        record(alice, "INCOME", savings, "950.00", today.plusDays(2), null);
        assertThat(analysis(item).at("/options/0/issues/0/message").asString())
                .contains("até " + today.plusDays(2).format(BR_DATE));
    }

    // ── Which options the rule reaches ───────────────────────────────────────

    @Test
    void anInstallmentWithOnlyShippingUpFrontFollowsTheSameRule() throws Exception {
        expense(checking, "900.00", today.plusDays(1));
        long item = item("""
                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 600.00,
                 "shipping": 150.00, "fees": 0, "installmentCount": 6,
                 "installmentAmount": 100.00}
                """);

        JsonNode body = analysis(item);

        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(codes(body)).contains("UPCOMING_EXPENSES").doesNotContain("BUFFER_VIOLATION");
        assertThat(decimal(body, "/options/0/cashAfterPurchase")).isEqualByComparingTo("850.00");
    }

    @Test
    void whenTodaysCashAlreadyBreaksTheReserveOnlyThatIssueShows() throws Exception {
        expense(checking, "900.00", today.plusDays(1));

        JsonNode body = analysis(cashItem("1200.00"));

        assertThat(codes(body)).containsExactly("BUFFER_VIOLATION");
        // The wait still has to cover the recorded expense: 1200 − 100.
        assertThat(decimal(body, "/recommendation/requiredAdditionalCash"))
                .isEqualByComparingTo("1100.00");
    }

    @Test
    void withNoFutureRowsTheAnswerIsTheOneOfTodaysCash() throws Exception {
        expense(checking, "100.00", today.minusDays(1));

        JsonNode safe = analysis(cashItem("900.00"));
        assertThat(codes(safe)).isEmpty();
        assertThat(safe.at("/recommendation/type").asString()).isEqualTo("BUY_CASH");

        JsonNode unsafe = analysis(cashItem("1200.00"));
        assertThat(codes(unsafe)).containsExactly("BUFFER_VIOLATION");
        assertThat(decimal(unsafe, "/recommendation/requiredAdditionalCash"))
                .isEqualByComparingTo("300.00");
    }

    // ── Fixtures, through the public API ─────────────────────────────────────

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

    private void expense(long account, String amount, LocalDate date) throws Exception {
        record(alice, "EXPENSE", account, amount, date, null);
    }

    private void income(long account, String amount, LocalDate date) throws Exception {
        record(alice, "INCOME", account, amount, date, null);
    }

    /** There is no transfer entity: it is recorded as an expense and an income. */
    private void transfer(long from, long to, String amount, LocalDate date, String method)
            throws Exception {
        record(alice, "EXPENSE", from, amount, date, method);
        record(alice, "INCOME", to, amount, date, method);
    }

    private void record(TestUser owner, String type, Long account, String amount, LocalDate date,
            String method) throws Exception {
        String category = type.equals("INCOME") ? "Salário" : "Assinaturas";
        create(owner, "/api/transactions", """
                {"type": "%s", "amount": %s, "description": "Lançamento", "date": "%s",
                 "categoryId": %d, "accountId": %s, "paymentMethod": %s}
                """.formatted(type, amount, date,
                categoryId(owner, category, CategoryType.valueOf(type)), account,
                method == null ? "null" : "\"" + method + "\""));
    }

    private void rate(String value, LocalDate date) {
        rates.saveAndFlush(new ExchangeRate(alice.id(), CurrencyCode.USD, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    private long cashItem(String price) throws Exception {
        return item("""
                {"merchant": "Loja", "kind": "CASH", "basePrice": %s, "shipping": 0, "fees": 0}
                """.formatted(price));
    }

    private long item(String option) throws Exception {
        long item = create(alice, "/api/wishlist", """
                {"name": "Notebook", "priority": "MEDIUM"}
                """);
        create(alice, "/api/wishlist/" + item + "/options", option);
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

    private JsonNode analysis(long item) throws Exception {
        String body = mockMvc.perform(get("/api/wishlist/{id}/analysis", item)
                        .cookie(alice.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    /** The issue codes of the item's only option. */
    private static List<String> codes(JsonNode body) {
        assertThat(body.at("/options/0/issues").isArray()).as("issues in %s", body).isTrue();
        List<String> codes = new ArrayList<>();
        body.at("/options/0/issues").forEach(issue -> codes.add(issue.get("code").asString()));
        return codes;
    }

    private static BigDecimal decimal(JsonNode body, String pointer) {
        JsonNode value = body.at(pointer);
        assertThat(value.isNumber()).as("%s in %s", pointer, body).isTrue();
        return value.decimalValue();
    }
}
