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
 * One forecast answer says what each pending bill is: when it was really due,
 * which occurrence to act on, and whether the balance is provisional because an
 * equal entry may already exist. Every date comes from the injected
 * {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastPendingBillsTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = account(user, "Conta", "BRL");
    }

    @Test
    void lateDueTodayAndAheadKeepTheirRealDueDate() throws Exception {
        long late = bill("Atrasada", "10.00", today.minusDays(10));
        long now = bill("De hoje", "20.00", today);
        long ahead = bill("Futura", "30.00", today.plusDays(8));

        JsonNode forecast = forecast("days=60");

        assertPending(only(forecast, late), today, today.minusDays(10), "LATE");
        assertPending(only(forecast, now), today, today, "DUE_TODAY");
        assertPending(only(forecast, ahead), today.plusDays(8), today.plusDays(8), "AHEAD");
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("940.00");
    }

    @Test
    void anActualFutureTransactionIsDueWhenItOccurred() throws Exception {
        entry(user, accountId, expense, "15.00", today.plusDays(3));

        JsonNode event = forecast("days=30").get("events").get(0);

        assertThat(event.get("source").asString()).isEqualTo("ACTUAL_TRANSACTION");
        assertThat(event.get("dueDate").asString()).isEqualTo(today.plusDays(3).toString());
        assertThat(event.get("dueStatus").asString()).isEqualTo("AHEAD");
        assertThat(event.get("scheduledDate").isNull()).isTrue();
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    @Test
    void twoLateMonthsOfOneBillAreToldApart() throws Exception {
        LocalDate first = today.plusDays(5);
        LocalDate second = first.plusMonths(1);
        long bill = create(user, "/api/commitments", """
                {"description": "Aluguel", "amount": 100.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, first.getDayOfMonth(), first, accountId));
        reschedule(bill, first, today.minusDays(3));
        reschedule(bill, second, today.minusDays(2));

        List<JsonNode> events = eventsOf(forecast("days=60"), bill);

        assertThat(events).hasSize(2);
        assertThat(events).extracting(e -> e.get("scheduledDate").asString())
                .containsExactly(first.toString(), second.toString());
        assertThat(events).extracting(e -> e.get("dueDate").asString())
                .containsExactly(today.minusDays(3).toString(), today.minusDays(2).toString());
        assertThat(events).allSatisfy(e -> {
            assertThat(e.get("date").asString()).isEqualTo(today.toString());
            assertThat(e.get("dueStatus").asString()).isEqualTo("LATE");
        });

        // One equal entry is a question for both months: two bills, not one.
        entry(user, accountId, expense, "100.00", today.minusDays(2));
        assertProvisional(summary(forecast("days=60"), "BRL"), true, 2, "-200.00");
    }

    @Test
    void anOverdueInvoiceCarriesItsRealDueDate() throws Exception {
        Card card = card(today.minusDays(5), today.minusDays(2));
        LocalDate purchase = today.minusDays(10);
        purchase(card, "45.00", purchase);
        LocalDate due = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), purchase).dueDate();
        assertThat(due).isBefore(today);

        JsonNode event = forecast("days=30").get("events").get(0);

        assertThat(event.get("source").asString()).isEqualTo("CARD_INVOICE");
        assertPending(event, today, due, "LATE", true);
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    @Test
    void aLikelyEntryMakesTheBalanceProvisionalUntilTheBillIsSettled() throws Exception {
        LocalDate due = today.minusDays(2);
        long bill = bill("Internet", "99.90", due);
        long entry = entry(user, accountId, expense, "99.90", due);

        assertQuestion(bill, "800.20");

        act(bill, due, "link", "{\"transactionId\": %d}".formatted(entry));
        assertSettled("900.10");

        act(bill, due, "unlink", null);
        assertQuestion(bill, "800.20");

        act(bill, due, "skip", null);
        assertSettled("900.10");

        act(bill, due, "unskip", null);
        assertQuestion(bill, "800.20");

        act(bill, due, "materialize", null);
        assertSettled("800.20");
    }

    @Test
    void theNetTotalIsSignedLikeTheEvents() throws Exception {
        Long income = categoryId(user, "Salário", CategoryType.INCOME);
        bill("Internet", "99.90", today);
        create(user, "/api/commitments", """
                {"description": "Salário", "amount": 500.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(income, today, accountId));
        entry(user, accountId, expense, "99.90", today);
        create(user, "/api/transactions", """
                {"type": "INCOME", "amount": 500.00, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(today, income, accountId));

        assertProvisional(summary(forecast("days=30"), "BRL"), true, 2, "400.10");
    }

    @Test
    void aCardBillInInstallmentsCountsOnce() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        LocalDate date = today.minusDays(2);
        long bill = create(user, "/api/commitments", """
                {"description": "Curso", "amount": 90.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "CREDIT_CARD_PURCHASE",
                 "creditCardId": %d, "installmentCount": 3}
                """.formatted(expense, date, card.id()));
        purchase(card, "90.00", date);

        JsonNode forecast = forecast("days=180");
        List<JsonNode> events = eventsOf(forecast, bill);

        var first = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date);
        assertThat(events).hasSize(3);
        for (int i = 0; i < events.size(); i++) {
            LocalDate due = InvoiceCycleCalculator.cycleFor(card.closingDay(), card.dueDay(),
                    first.referenceMonth().plusMonths(i)).dueDate();
            assertThat(events.get(i).get("dueDate").asString()).isEqualTo(due.toString());
            assertThat(events.get(i).get("scheduledDate").asString()).isEqualTo(date.toString());
            assertThat(events.get(i).get("likelyRecorded").asBoolean()).isTrue();
        }
        assertProvisional(summary(forecast, "BRL"), true, 1, "-90.00");
        assertProvisionalFrom(summary(forecast, "BRL"), first.dueDate());
    }

    @Test
    void aLateBillMakesTheBalanceProvisionalFromToday() throws Exception {
        bill("Internet", "99.90", today.minusDays(2));
        entry(user, accountId, expense, "99.90", today.minusDays(2));

        assertProvisionalFrom(summary(forecast("days=30"), "BRL"), today);
    }

    @Test
    void aBillAheadMakesTheBalanceProvisionalFromItsDateNotFromToday() throws Exception {
        bill("Internet", "99.90", today.plusDays(3));
        entry(user, accountId, expense, "99.90", today);

        JsonNode summary = summary(forecast("days=30"), "BRL");

        assertProvisional(summary, true, 1, "-99.90");
        assertProvisionalFrom(summary, today.plusDays(3));
    }

    @Test
    void theEarliestLikelyBillDatesTheProvisionalBalance() throws Exception {
        bill("Depois", "50.00", today.plusDays(5));
        bill("Antes", "60.00", today.plusDays(2));
        bill("Sem lançamento", "70.00", today);
        entry(user, accountId, expense, "50.00", today);
        entry(user, accountId, expense, "60.00", today);

        JsonNode summary = summary(forecast("days=30"), "BRL");

        assertProvisional(summary, true, 2, "-110.00");
        assertProvisionalFrom(summary, today.plusDays(2));
    }

    @Test
    void anUnassignedBillNeverMakesABalanceProvisional() throws Exception {
        long bill = create(user, "/api/commitments", """
                {"description": "Estimativa", "amount": 70.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(expense, today));
        entry(user, accountId, expense, "70.00", today);

        JsonNode forecast = forecast("days=30");

        assertThat(only(forecast, bill).get("likelyRecorded").asBoolean()).isTrue();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");

        // The unassigned event of today never dates a balance it does not move.
        bill("Internet", "99.90", today.plusDays(3));
        entry(user, accountId, expense, "99.90", today);
        assertProvisionalFrom(summary(forecast("days=30"), "BRL"), today.plusDays(3));
    }

    @Test
    void oneCurrencyBeingProvisionalDoesNotMarkAnother() throws Exception {
        long dollars = account(user, "Checking", "USD");
        bill("Internet", "99.90", today);
        create(user, "/api/commitments", """
                {"description": "Hosting", "amount": 40.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, today, dollars));
        entry(user, accountId, expense, "99.90", today);

        JsonNode forecast = forecast("days=30");

        assertProvisional(summary(forecast, "BRL"), true, 1, "-99.90");
        assertProvisionalFrom(summary(forecast, "BRL"), today);
        assertProvisional(summary(forecast, "USD"), false, 0, "0.00");
        assertThat(summary(forecast, "USD").get("closingBalance").decimalValue())
                .isEqualByComparingTo("960.00");

        JsonNode filtered = forecast("days=30&accountId=" + dollars);
        assertThat(filtered.get("byCurrency")).hasSize(1);
        assertProvisional(summary(filtered, "USD"), false, 0, "0.00");
    }

    @Test
    void anotherUsersBillsAndEntriesNeverAppear() throws Exception {
        long mine = bill("Internet", "99.90", today);
        TestUser other = registerUser();
        Long theirCategory = categoryId(other, "Assinaturas", CategoryType.EXPENSE);
        long theirAccount = account(other, "Outra", "BRL");
        create(other, "/api/commitments", """
                {"description": "Alheia", "amount": 99.90, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(theirCategory, today, theirAccount));
        entry(other, theirAccount, theirCategory, "99.90", today);

        JsonNode forecast = forecast("days=30");

        assertThat(forecast.get("events")).hasSize(1);
        assertThat(only(forecast, mine).get("likelyRecorded").asBoolean()).isFalse();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
    }

    // ── assertions ───────────────────────────────────────────────────────────

    private static void assertPending(JsonNode event, LocalDate date, LocalDate due,
                                      String status) {
        assertPending(event, date, due, status, false);
        assertThat(event.get("scheduledDate").asString()).isEqualTo(due.toString());
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    private static void assertPending(JsonNode event, LocalDate date, LocalDate due,
                                      String status, boolean noOccurrence) {
        assertThat(event.get("date").asString()).isEqualTo(date.toString());
        assertThat(event.get("dueDate").asString()).isEqualTo(due.toString());
        assertThat(event.get("dueStatus").asString()).isEqualTo(status);
        if (noOccurrence) {
            assertThat(event.get("scheduledDate").isNull()).isTrue();
        }
    }

    private static void assertProvisional(JsonNode summary, boolean provisional, int count,
                                          String total) {
        assertThat(summary.get("provisional").asBoolean()).isEqualTo(provisional);
        assertThat(summary.get("likelyRecordedCount").asInt()).isEqualTo(count);
        assertThat(summary.get("likelyRecordedTotal").decimalValue())
                .isEqualByComparingTo(total);
        if (!provisional) {
            assertThat(summary.get("provisionalFrom").isNull()).isTrue();
        }
    }

    private static void assertProvisionalFrom(JsonNode summary, LocalDate from) {
        assertThat(summary.get("provisionalFrom").asString()).isEqualTo(from.toString());
    }

    private void assertQuestion(long bill, String closing) throws Exception {
        JsonNode forecast = forecast("days=30");
        assertThat(only(forecast, bill).get("likelyRecorded").asBoolean()).isTrue();
        assertProvisional(summary(forecast, "BRL"), true, 1, "-99.90");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo(closing);
    }

    private void assertSettled(String closing) throws Exception {
        JsonNode forecast = forecast("days=30");
        assertThat(forecast.get("events")).isEmpty();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo(closing);
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private record Card(long id, int closingDay, int dueDay) {
    }

    private JsonNode send(TestUser who, MockHttpServletRequestBuilder request, String json,
                          int expected) throws Exception {
        request.cookie(who.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }

    private long create(TestUser who, String url, String json) throws Exception {
        return send(who, post(url), json, 201).get("id").asLong();
    }

    private long account(TestUser who, String name, String currency) throws Exception {
        return create(who, "/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": 1000.00, "currency": "%s"}
                """.formatted(name, currency));
    }

    private long bill(String description, String amount, LocalDate date) throws Exception {
        return create(user, "/api/commitments", """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(description, amount, expense, date, accountId));
    }

    private long entry(TestUser who, long account, Long category, String amount, LocalDate date)
            throws Exception {
        return create(who, "/api/transactions", """
                {"type": "EXPENSE", "amount": %s, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(amount, date, category, account));
    }

    private Card card(LocalDate closing, LocalDate due) throws Exception {
        long id = create(user, "/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": %d, "dueDay": %d, "defaultPaymentAccountId": %d}
                """.formatted(closing.getDayOfMonth(), due.getDayOfMonth(), accountId));
        return new Card(id, closing.getDayOfMonth(), due.getDayOfMonth());
    }

    private void purchase(Card card, String amount, LocalDate date) throws Exception {
        create(user, "/api/credit-cards/%d/purchases".formatted(card.id()), """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": 1}
                """.formatted(expense, date, amount));
    }

    private void act(long bill, LocalDate date, String action, String json) throws Exception {
        send(user, post("/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action)),
                json, 200);
    }

    private void reschedule(long bill, LocalDate date, LocalDate newDate) throws Exception {
        act(bill, date, "reschedule", "{\"newDate\": \"%s\"}".formatted(newDate));
    }

    private JsonNode forecast(String query) throws Exception {
        return send(user, get("/api/forecast?" + query), null, 200);
    }

    private static List<JsonNode> eventsOf(JsonNode forecast, long bill) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (!event.get("commitmentId").isNull() && event.get("commitmentId").asLong() == bill) {
                events.add(event);
            }
        }
        return events;
    }

    private static JsonNode only(JsonNode forecast, long bill) {
        List<JsonNode> events = eventsOf(forecast, bill);
        assertThat(events).hasSize(1);
        return events.getFirst();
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
