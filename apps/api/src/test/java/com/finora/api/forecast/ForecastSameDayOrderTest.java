package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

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
 * Inside one day every outflow counts before every inflow, so the lowest
 * balance, its date, the first negative date and the cash-risk alert never
 * depend on what the entries are called.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastSameDayOrderTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private Long income;
    private long accountId;
    private LocalDate today;
    private LocalDate day;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        day = today.plusDays(3);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        income = categoryId(user, "Salário", CategoryType.INCOME);
        accountId = create("/api/accounts", """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 100.00}
                """);
    }

    @Test
    void theBillCountsBeforeTheIncomeOfTheSameDay() throws Exception {
        recurring("Aluguel recebido", "620.00", income, day);
        recurring("Vivo", "150.00", expense, day);

        JsonNode forecast = forecast();

        assertDipOn(forecast, day);
        assertThat(forecast.get("events")).extracting(e -> e.get("description").asString())
                .containsExactly("Vivo", "Aluguel recebido");
        assertThat(forecast.get("events")).extracting(e -> e.get("balanceAfter").asDouble())
                .containsExactly(-50.0, 570.0);
    }

    @Test
    void swappingTheNamesChangesNoFigure() throws Exception {
        recurring("Vivo", "620.00", income, day);
        recurring("Aluguel recebido", "150.00", expense, day);

        assertDipOn(forecast(), day);
    }

    @Test
    void aLateBillCountsBeforeAnIncomeDueToday() throws Exception {
        recurring("Aluguel recebido", "620.00", income, today);
        recurring("Vivo", "150.00", expense, today.minusDays(5));

        JsonNode forecast = forecast();

        assertDipOn(forecast, today);
        assertThat(forecast.get("events")).extracting(e -> e.get("dueStatus").asString())
                .containsExactly("LATE", "DUE_TODAY");
    }

    @Test
    void aCardInvoiceCountsBeforeASalaryOfTheSameDay() throws Exception {
        int closingDay = today.plusDays(5).getDayOfMonth();
        int dueDay = today.plusDays(12).getDayOfMonth();
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": %d, "dueDay": %d, "defaultPaymentAccountId": %d}
                """.formatted(closingDay, dueDay, accountId));
        create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 150.00, "installmentCount": 1}
                """.formatted(expense, today));
        LocalDate due = InvoiceCycleCalculator
                .cycleForPurchase(closingDay, dueDay, today).dueDate();
        recurring("Adiantamento salarial", "620.00", income, due);

        JsonNode forecast = forecast();

        assertDipOn(forecast, due);
        assertThat(forecast.get("events")).extracting(e -> e.get("source").asString())
                .containsExactly("CARD_INVOICE", "RECURRING_ACCOUNT_OCCURRENCE");
    }

    @Test
    void anEntryWithNoAccountOnTheSameDayChangesNoFigure() throws Exception {
        recurring("Aluguel recebido", "620.00", income, day);
        recurring("Vivo", "150.00", expense, day);
        create("/api/commitments", """
                {"description": "Estimativa", "amount": 900.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(expense, day));

        assertDipOn(forecast(), day);
    }

    @Test
    void equalDescriptionsKeepTheSameOrderAfterARowIsRewritten() throws Exception {
        long first = recurring("Vivo", "10.00", expense, day);
        recurring("Vivo", "20.00", expense, day);
        // Rewriting the first row moves it in the table: the order must not follow.
        send(put("/api/commitments/" + first), commitmentJson("Vivo", "30.00", expense, day), 200);

        // Creation order, not amount or table order.
        assertThat(forecast().get("events")).extracting(e -> e.get("amount").asDouble())
                .containsExactly(-30.0, -20.0);
    }

    @Test
    void theCashRiskAlertDoesNotDependOnTheNames() throws Exception {
        long received = recurring("Aluguel recebido", "620.00", income, day);
        long bill = recurring("Vivo", "150.00", expense, day);

        assertCashRisk();

        send(put("/api/commitments/" + received),
                commitmentJson("Salário Z", "620.00", income, day), 200);
        assertCashRisk();

        send(put("/api/commitments/" + received),
                commitmentJson("Vivo", "620.00", income, day), 200);
        send(put("/api/commitments/" + bill),
                commitmentJson("Aluguel recebido", "150.00", expense, day), 200);
        assertCashRisk();
    }

    // ── assertions ───────────────────────────────────────────────────────────

    /** 100 today, 150 out and 620 in on {@code date}. */
    private static void assertDipOn(JsonNode forecast, LocalDate date) {
        assertThat(forecast.get("lowestBalance").decimalValue()).isEqualByComparingTo("-50.00");
        assertThat(forecast.get("lowestBalanceDate").asString()).isEqualTo(date.toString());
        assertThat(forecast.get("firstNegativeDate").asString()).isEqualTo(date.toString());
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("570.00");
    }

    private void assertCashRisk() throws Exception {
        List<JsonNode> risks = new ArrayList<>();
        for (JsonNode event : send(get("/api/events/due"), null, 200).get("events")) {
            if (event.get("type").asString().equals("INSUFFICIENT_CASH_PROJECTED")) {
                risks.add(event);
            }
        }
        assertThat(risks).hasSize(1);
        assertThat(risks.getFirst().get("date").asString()).isEqualTo(day.toString());
        assertThat(risks.getFirst().get("amount").decimalValue()).isEqualByComparingTo("-50.00");
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private long recurring(String description, String amount, Long category, LocalDate date)
            throws Exception {
        return create("/api/commitments", commitmentJson(description, amount, category, date));
    }

    private String commitmentJson(String description, String amount, Long category,
                                  LocalDate date) {
        return """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(description, amount, category, date, accountId);
    }

    private JsonNode forecast() throws Exception {
        return send(get("/api/forecast?days=60"), null, 200);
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
