package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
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
 * An archived account is out of the forecast, balance and movements alike: what
 * was recorded on it for later leaves the answer, and a recurring line pointing
 * at it is still owed, but no account settles it. Every date comes from the
 * injected {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastArchivedAccountTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private Long income;
    /** Stays open in every test. */
    private long keptId;
    /** The one that gets archived. */
    private long closedId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        income = categoryId(user, "Salário", CategoryType.INCOME);
        keptId = account("Fica", "BRL");
        closedId = account("Encerrada", "BRL");
    }

    @Test
    void aFutureExpenseOfAnArchivedAccountLeavesTheForecast() throws Exception {
        entry("EXPENSE", expense, "200.00", closedId);
        assertThat(summary(forecast(), "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("1800.00");

        archive(closedId, "Encerrada", true);

        assertOnlyTheKeptBalance(forecast());
    }

    @Test
    void aFutureIncomeOfAnArchivedAccountLeavesTheForecast() throws Exception {
        entry("INCOME", income, "200.00", closedId);
        assertThat(summary(forecast(), "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("2200.00");

        archive(closedId, "Encerrada", true);

        assertOnlyTheKeptBalance(forecast());
    }

    @Test
    void aRecurringBillOfAnArchivedAccountIsStillOwedByNoAccount() throws Exception {
        long bill = monthly("Aluguel", "100.00", expense, today.plusDays(5), closedId);

        archive(closedId, "Encerrada", true);
        JsonNode forecast = forecast();

        assertUnassigned(only(forecast, bill), -100.00);
        JsonNode summary = summary(forecast, "BRL");
        assertThat(summary.get("unassignedOutflows").decimalValue()).isEqualByComparingTo("100.00");
        assertNothingMoved(summary);
    }

    @Test
    void aRecurringIncomeOfAnArchivedAccountIsStillExpectedByNoAccount() throws Exception {
        long salary = monthly("Salário", "500.00", income, today.plusDays(5), closedId);

        archive(closedId, "Encerrada", true);
        JsonNode forecast = forecast();

        assertUnassigned(only(forecast, salary), 500.00);
        JsonNode summary = summary(forecast, "BRL");
        assertThat(summary.get("unassignedInflows").decimalValue()).isEqualByComparingTo("500.00");
        assertNothingMoved(summary);
    }

    @Test
    void aLateBillOfAnArchivedAccountIsStillLateAndMovesNothing() throws Exception {
        long bill = monthly("Luz", "100.00", expense, today.minusDays(3), closedId);

        archive(closedId, "Encerrada", true);
        // Short of the next month's occurrence.
        JsonNode forecast = forecast("days=20");

        JsonNode event = only(forecast, bill);
        assertUnassigned(event, -100.00);
        assertThat(event.get("dueStatus").asString()).isEqualTo("LATE");
        JsonNode summary = summary(forecast, "BRL");
        assertThat(summary.get("lateCount").asInt()).isEqualTo(1);
        assertThat(summary.get("lateTotal").decimalValue()).isEqualByComparingTo("-100.00");
        assertNothingMoved(summary);
    }

    @Test
    void reopeningTheAccountBringsBothLinesBackIntoTheBalance() throws Exception {
        entry("EXPENSE", expense, "200.00", closedId);
        monthly("Aluguel", "100.00", expense, today.plusDays(5), closedId);
        JsonNode before = forecast();
        assertThat(summary(before, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("1700.00");

        archive(closedId, "Encerrada", true);
        assertThat(summary(forecast(), "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("1000.00");
        archive(closedId, "Encerrada", false);

        assertThat(forecast()).isEqualTo(before);
    }

    @Test
    void archivingAnAccountLeavesTheOtherCurrencyUntouched() throws Exception {
        long dollars = account("Checking", "USD");
        entry("EXPENSE", expense, "200.00", keptId);
        monthly("Aluguel", "100.00", expense, today.plusDays(5), keptId);
        entry("EXPENSE", expense, "70.00", dollars);
        monthly("Hosting", "40.00", expense, today.plusDays(5), dollars);
        JsonNode before = forecast();

        archive(dollars, "Checking", true);
        JsonNode after = forecast();

        assertThat(summary(after, "BRL")).isEqualTo(summary(before, "BRL"));
        assertThat(eventsIn(after, "BRL")).isEqualTo(eventsIn(before, "BRL"));
        JsonNode usd = summary(after, "USD");
        assertThat(usd.get("unassignedOutflows").decimalValue()).isEqualByComparingTo("40.00");
        assertThat(usd.get("accountExpenses").decimalValue()).isEqualByComparingTo("0.00");
        assertThat(usd.get("closingBalance").decimalValue()).isEqualByComparingTo("0.00");
        assertThat(usd.get("firstNegativeDate").isNull()).isTrue();
    }

    // ── assertions ───────────────────────────────────────────────────────────

    /** No line at all, and the figures of the open account alone. */
    private void assertOnlyTheKeptBalance(JsonNode forecast) {
        assertThat(forecast.get("events")).isEmpty();
        JsonNode summary = summary(forecast, "BRL");
        assertNothingMoved(summary);
        assertThat(summary.get("unassignedInflows").decimalValue()).isEqualByComparingTo("0.00");
        assertThat(summary.get("unassignedOutflows").decimalValue()).isEqualByComparingTo("0.00");
    }

    private void assertNothingMoved(JsonNode summary) {
        assertThat(summary.get("openingBalance").decimalValue()).isEqualByComparingTo("1000.00");
        assertThat(summary.get("closingBalance").decimalValue()).isEqualByComparingTo("1000.00");
        assertThat(summary.get("lowestBalance").decimalValue()).isEqualByComparingTo("1000.00");
        assertThat(summary.get("lowestBalanceDate").asString()).isEqualTo(today.toString());
        assertThat(summary.get("income").decimalValue()).isEqualByComparingTo("0.00");
        assertThat(summary.get("accountExpenses").decimalValue()).isEqualByComparingTo("0.00");
        assertThat(summary.get("assignedEventCount").asInt()).isZero();
    }

    private static void assertUnassigned(JsonNode event, double amount) {
        assertThat(event.get("source").asString()).isEqualTo("RECURRING_ACCOUNT_OCCURRENCE");
        assertThat(event.get("amount").asDouble()).isEqualTo(amount);
        assertThat(event.get("unassigned").asBoolean()).isTrue();
        assertThat(event.get("accountId").isNull()).isTrue();
        assertThat(event.get("accountName").isNull()).isTrue();
        assertThat(event.get("balanceAfter").isNull()).isTrue();
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private JsonNode send(MockHttpServletRequestBuilder request, String json, int expected)
            throws Exception {
        request.cookie(user.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }

    private long account(String name, String currency) throws Exception {
        return send(post("/api/accounts"), """
                {"name": "%s", "type": "CHECKING", "openingBalance": 1000.00, "currency": "%s"}
                """.formatted(name, currency), 201).get("id").asLong();
    }

    private void archive(long account, String name, boolean archived) throws Exception {
        send(put("/api/accounts/" + account), """
                {"name": "%s", "type": "CHECKING", "openingBalance": 1000.00, "archived": %s}
                """.formatted(name, archived), 200);
    }

    /** A transaction recorded now for ten days ahead. */
    private void entry(String type, Long category, String amount, long account) throws Exception {
        send(post("/api/transactions"), """
                {"type": "%s", "amount": %s, "description": "Agendado", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(type, amount, today.plusDays(10), category, account), 201);
    }

    private long monthly(String description, String amount, Long category, LocalDate start,
                         long account) throws Exception {
        return send(post("/api/commitments"), """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "MONTHLY",
                 "dueDay": %d, "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION",
                 "accountId": %d}
                """.formatted(description, amount, category, start.getDayOfMonth(), start, account),
                201).get("id").asLong();
    }

    /** Short enough to hold a single occurrence of a bill starting in five days. */
    private JsonNode forecast() throws Exception {
        return forecast("days=30");
    }

    private JsonNode forecast(String query) throws Exception {
        return send(get("/api/forecast?" + query), null, 200);
    }

    private static JsonNode only(JsonNode forecast, long bill) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (!event.get("commitmentId").isNull() && event.get("commitmentId").asLong() == bill) {
                events.add(event);
            }
        }
        assertThat(events).hasSize(1);
        return events.getFirst();
    }

    private static List<JsonNode> eventsIn(JsonNode forecast, String currency) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (event.get("currency").asString().equals(currency)) {
                events.add(event);
            }
        }
        return events;
    }

    private static JsonNode summary(JsonNode forecast, String currency) {
        for (JsonNode summary : forecast.get("byCurrency")) {
            if (summary.get("currency").asString().equals(currency)) {
                return summary;
            }
        }
        throw new AssertionError("Sem resumo em " + currency);
    }
}
