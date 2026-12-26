package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * A transfer between the person's own accounts is recorded as an expense and an
 * income. No money leaves, so the pair does not move the running balance: the
 * lowest balance, the first negative date and the cash-risk alert ignore it,
 * while every total still counts both legs.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastOwnTransferTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private Long income;
    private LocalDate today;
    private LocalDate day;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        day = today.plusDays(3);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        income = categoryId(user, "Salário", CategoryType.INCOME);
    }

    // ── a pair ───────────────────────────────────────────────────────────────

    @Test
    void aRecordedTransferDoesNotLowerTheLowestBalance() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        transfer(checking, savings, "400.00");

        JsonNode forecast = forecast("days=60");

        assertUntouched(forecast, "500.00");
        assertThat(forecast.get("events")).extracting(e -> e.get("balanceAfter").asDouble())
                .containsExactly(500.0, 500.0);
        assertThat(forecast.get("events")).extracting(e -> e.get("amount").asDouble())
                .containsExactly(-400.0, 400.0);
        // Both legs stay in every total.
        assertThat(forecast.get("projectedIncome").decimalValue()).isEqualByComparingTo("400.00");
        assertThat(forecast.get("projectedAccountExpenses").decimalValue())
                .isEqualByComparingTo("400.00");
        assertThat(forecast.get("byCurrency").get(0).get("assignedEventCount").asInt())
                .isEqualTo(2);
        JsonNode month = forecast.get("months").get(0);
        assertThat(month.get("inflows").decimalValue()).isEqualByComparingTo("400.00");
        assertThat(month.get("outflows").decimalValue()).isEqualByComparingTo("400.00");
        assertThat(month.get("endBalance").decimalValue()).isEqualByComparingTo("500.00");
    }

    @Test
    void aTransferRaisesNoCashRiskAlert() throws Exception {
        long checking = account("Corrente", "300.00");
        long savings = account("Poupança", "200.00");
        transfer(checking, savings, "400.00");

        assertUntouched(forecast("days=60"), "500.00");
        assertThat(cashRisks()).isEmpty();
    }

    @Test
    void aTransferLargerThanTheWholeCashRaisesNoCashRiskAlert() throws Exception {
        long checking = account("Corrente", "300.00");
        long savings = account("Poupança", "0.00");
        transfer(checking, savings, "400.00");

        assertUntouched(forecast("days=60"), "300.00");
        assertThat(cashRisks()).isEmpty();
    }

    @Test
    void theForecastOfOneAccountShowsTheMoneyLeavingIt() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        transfer(checking, savings, "400.00");

        JsonNode forecast = forecast("days=60&accountId=" + checking);

        assertThat(forecast.get("lowestBalance").decimalValue()).isEqualByComparingTo("100.00");
        assertThat(forecast.get("lowestBalanceDate").asString()).isEqualTo(day.toString());
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("100.00");
    }

    @Test
    void aMonthlyRecurringTransferIsAPairInEveryMonth() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        monthly("Guardar", "400.00", expense, checking, "PIX");
        monthly("Guardado", "400.00", income, savings, "BANK_TRANSFER");

        JsonNode forecast = forecast("days=75");

        assertUntouched(forecast, "500.00");
        assertThat(forecast.get("events")).hasSize(6)
                .allSatisfy(e -> assertThat(e.get("balanceAfter").asDouble()).isEqualTo(500.0));
        assertThat(forecast.get("months")).hasSize(3).allSatisfy(month -> assertThat(
                month.get("endBalance").decimalValue()).isEqualByComparingTo("500.00"));
    }

    @Test
    void aRecordedExpenseAndARecurringIncomeAreAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        entry("EXPENSE", "400.00", checking, "PIX");
        monthly("Guardado", "400.00", income, savings, "PIX");

        assertUntouched(forecast("days=20"), "500.00");
    }

    @Test
    void aRecurringExpenseAndARecordedIncomeAreAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        monthly("Guardar", "400.00", expense, checking, "BANK_TRANSFER");
        entry("INCOME", "400.00", savings, "BANK_TRANSFER");

        assertUntouched(forecast("days=20"), "500.00");
    }

    @Test
    void aChainOfTransfersDoesNotLowerTheLowestBalance() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        long investment = account("Investimento", "0.00");
        // Recorded so that checking's expense meets investment's income first.
        entry("EXPENSE", "400.00", checking, "PIX");
        entry("EXPENSE", "400.00", savings, "PIX");
        entry("INCOME", "400.00", investment, "PIX");
        entry("INCOME", "400.00", savings, "PIX");

        assertUntouched(forecast("days=60"), "500.00");
        assertThat(cashRisks()).isEmpty();
    }

    // ── not a pair: both legs count, the expense first ───────────────────────

    @Test
    void anExpenseAndAnIncomeOnTheSameAccountAreNotAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        transfer(checking, checking, "400.00");

        assertDip(forecast("days=60"), "100.00", "500.00");
    }

    @Test
    void differentAmountsAreNotAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        entry("EXPENSE", "400.00", checking, "PIX");
        entry("INCOME", "399.99", savings, "PIX");

        assertDip(forecast("days=60"), "100.00", "499.99");
    }

    @Test
    void differentCurrenciesAreNotAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        long dollars = account("Checking", "0.00", "USD");
        transfer(checking, dollars, "400.00");

        JsonNode forecast = forecast("days=60");

        JsonNode reais = summary(forecast, "BRL");
        assertThat(reais.get("lowestBalance").decimalValue()).isEqualByComparingTo("100.00");
        assertThat(reais.get("closingBalance").decimalValue()).isEqualByComparingTo("100.00");
        assertThat(summary(forecast, "USD").get("closingBalance").decimalValue())
                .isEqualByComparingTo("400.00");
    }

    @Test
    void anotherPaymentMethodOnEitherSideIsNotAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        entry("EXPENSE", "400.00", checking, "DEBIT");
        entry("INCOME", "400.00", savings, "PIX");
        LocalDate first = day;
        day = day.plusDays(1);
        entry("EXPENSE", "450.00", checking, "PIX");
        entry("INCOME", "450.00", savings, null);

        JsonNode forecast = forecast("days=60");

        assertThat(forecast.get("events")).extracting(e -> e.get("balanceAfter").asDouble())
                .containsExactly(100.0, 500.0, 50.0, 500.0);
        assertThat(forecast.get("lowestBalanceDate").asString())
                .isEqualTo(first.plusDays(1).toString());
    }

    @Test
    void aLegWithNoAccountIsNotAPair() throws Exception {
        long checking = account("Corrente", "500.00");
        entry("EXPENSE", "400.00", checking, "PIX");
        entry("INCOME", "400.00", null, "PIX");

        assertDip(forecast("days=60"), "100.00", "100.00");
    }

    @Test
    void aCardInvoiceIsNeverALeg() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        int closingDay = today.plusDays(5).getDayOfMonth();
        int dueDay = today.plusDays(12).getDayOfMonth();
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": %d, "dueDay": %d, "defaultPaymentAccountId": %d}
                """.formatted(closingDay, dueDay, checking));
        create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 400.00, "installmentCount": 1}
                """.formatted(expense, today));
        day = InvoiceCycleCalculator.cycleForPurchase(closingDay, dueDay, today).dueDate();
        entry("INCOME", "400.00", savings, "PIX");

        assertDip(forecast("days=60"), "100.00", "500.00");
    }

    // ── one pair at a time ───────────────────────────────────────────────────

    @Test
    void oneIncomeCancelsOneExpenseOnly() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        entry("EXPENSE", "400.00", checking, "PIX");
        transfer(checking, savings, "400.00");

        JsonNode forecast = forecast("days=60");

        assertDip(forecast, "100.00", "100.00");
        assertThat(forecast.get("firstNegativeDate").isNull()).isTrue();
    }

    @Test
    void aBillOnTheSameDayLowersTheBalanceByItsAmountOnly() throws Exception {
        long checking = account("Corrente", "500.00");
        long savings = account("Poupança", "0.00");
        transfer(checking, savings, "400.00");
        entry("EXPENSE", "150.00", checking, "PIX");

        assertDip(forecast("days=60"), "350.00", "350.00");
    }

    // ── assertions ───────────────────────────────────────────────────────────

    /** The balance never leaves {@code balance}: today stays the lowest day. */
    private void assertUntouched(JsonNode forecast, String balance) {
        assertThat(forecast.get("lowestBalance").decimalValue()).isEqualByComparingTo(balance);
        assertThat(forecast.get("lowestBalanceDate").asString()).isEqualTo(today.toString());
        assertThat(forecast.get("firstNegativeDate").isNull()).isTrue();
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo(balance);
    }

    private static void assertDip(JsonNode forecast, String lowest, String closing) {
        assertThat(forecast.get("lowestBalance").decimalValue()).isEqualByComparingTo(lowest);
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo(closing);
    }

    private List<JsonNode> cashRisks() throws Exception {
        List<JsonNode> risks = new ArrayList<>();
        for (JsonNode event : send(get("/api/events/due"), null, 200).get("events")) {
            if (event.get("type").asString().equals("INSUFFICIENT_CASH_PROJECTED")) {
                risks.add(event);
            }
        }
        return risks;
    }

    private static JsonNode summary(JsonNode forecast, String currency) {
        for (JsonNode summary : forecast.get("byCurrency")) {
            if (summary.get("currency").asString().equals(currency)) {
                return summary;
            }
        }
        throw new AssertionError("Sem resumo em " + currency);
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private long account(String name, String openingBalance) throws Exception {
        return account(name, openingBalance, "BRL");
    }

    private long account(String name, String openingBalance, String currency) throws Exception {
        return create("/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "currency": "%s"}
                """.formatted(name, openingBalance, currency));
    }

    /** A PIX of {@code amount} recorded on {@code day}. */
    private void transfer(long from, long to, String amount) throws Exception {
        entry("EXPENSE", amount, from, "PIX");
        entry("INCOME", amount, to, "PIX");
    }

    /** A transaction recorded now for {@code day}. */
    private void entry(String type, String amount, Long account, String method) throws Exception {
        create("/api/transactions", """
                {"type": "%s", "amount": %s, "description": "Agendado", "date": "%s",
                 "categoryId": %d, "accountId": %s, "paymentMethod": %s}
                """.formatted(type, amount, day, type.equals("EXPENSE") ? expense : income,
                account, method == null ? null : "\"" + method + "\""));
    }

    /** A monthly commitment whose first occurrence falls on {@code day}. */
    private void monthly(String description, String amount, Long category, long account,
                         String method) throws Exception {
        create("/api/commitments", """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "MONTHLY",
                 "dueDay": %d, "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION",
                 "accountId": %d, "paymentMethod": "%s"}
                """.formatted(description, amount, category, day.getDayOfMonth(), day, account,
                method));
    }

    private JsonNode forecast(String query) throws Exception {
        return send(get("/api/forecast?" + query), null, 200);
    }

    private long create(String url, String json) throws Exception {
        return send(post(url), json, 201).get("id").asLong();
    }

    private JsonNode send(MockHttpServletRequestBuilder request, String json, int expected)
            throws Exception {
        request.cookie(user.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return objectMapper.readTree(text);
    }
}
