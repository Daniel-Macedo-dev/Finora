package com.finora.api.commitment;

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
 * The upcoming list follows each occurrence: settled ones leave it and a moved
 * one is listed on its effective date. Every date comes from the injected
 * {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class UpcomingOccurrencesTest extends AbstractIntegrationTest {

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
        accountId = create(user, "/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
    }

    @Test
    void settledOccurrencesLeaveTheListAndTheDashboard() throws Exception {
        long posted = bill("Lançada", today);
        act(posted, today, "materialize", null);
        long reversed = bill("Estornada", today);
        act(reversed, today, "materialize", null);
        act(reversed, today, "reverse", null);
        long skipped = bill("Pulada", today);
        act(skipped, today, "skip", null);
        long linked = bill("Vinculada", today);
        long entry = create(user, "/api/transactions", """
                {"type": "EXPENSE", "amount": 10.00, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(today, expense, accountId));
        act(linked, today, "link", "{\"transactionId\": %d}".formatted(entry));
        bill("Pendente", today);

        assertThat(items("months=1")).containsExactly(item("Pendente", today, today));
        JsonNode dashboard = read(user, "/api/dashboard");
        assertThat(items(dashboard.get("upcomingCommitments")))
                .containsExactly(item("Pendente", today, today));
        assertThat(dashboard.get("upcomingExpenseTotals").get("baseTotal").decimalValue())
                .isEqualByComparingTo("10.00");
    }

    @Test
    void aFailedOccurrenceStays() throws Exception {
        long failed = bill("Falhou", today);
        archiveAccount(true);
        send(user, post(occurrence(failed, today, "materialize")), null, 422);
        archiveAccount(false);

        assertThat(items("months=1")).containsExactly(item("Falhou", today, today));
    }

    @Test
    void skippingOneMonthKeepsTheNextOnes() throws Exception {
        long monthly = create(user, "/api/commitments", """
                {"description": "Mensal", "amount": 10.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s"}
                """.formatted(expense, today.getDayOfMonth(), today));
        act(monthly, today, "skip", null);

        assertThat(items("months=3")).extracting(Item::due)
                .containsExactly(today.plusMonths(1).toString(), today.plusMonths(2).toString());
    }

    @Test
    void aRescheduledOccurrenceIsListedOnItsEffectiveDate() throws Exception {
        move(bill("Adiada", today.plusDays(5)), today.plusDays(5), today.plusDays(9));
        move(bill("Antecipada", today.plusDays(200)), today.plusDays(200), today.plusDays(4));
        move(bill("Trazida", today.minusDays(100)), today.minusDays(100), today.plusDays(6));
        move(bill("Saiu", today.plusDays(2)), today.plusDays(2), today.plusDays(200));

        JsonNode response = read(user, "/api/commitments/upcoming?months=3");

        assertThat(items(response.get("items"))).containsExactly(
                item("Antecipada", today.plusDays(4), today.plusDays(200)),
                item("Trazida", today.plusDays(6), today.minusDays(100)),
                item("Adiada", today.plusDays(9), today.plusDays(5)));
        assertThat(response.get("expenseTotals").get("baseTotal").decimalValue())
                .isEqualByComparingTo("30.00");
    }

    @Test
    void theDashboardFollowsAMoveIntoAndOutOfItsWindow() throws Exception {
        move(bill("Entrou", today.plusDays(40)), today.plusDays(40), today);
        move(bill("Saiu", today), today, today.plusDays(40));

        assertThat(items(read(user, "/api/dashboard").get("upcomingCommitments")))
                .containsExactly(item("Entrou", today, today.plusDays(40)));
    }

    @Test
    void anotherUsersOccurrencesNeverAppear() throws Exception {
        bill("Minha", today);
        TestUser other = registerUser();
        long theirs = create(other, "/api/commitments", """
                {"description": "Alheia", "amount": 10.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(categoryId(other, "Assinaturas", CategoryType.EXPENSE),
                today.plusDays(40)));
        send(other, post(occurrence(theirs, today.plusDays(40), "reschedule")),
                "{\"newDate\": \"%s\"}".formatted(today), 200);

        assertThat(items("months=1")).containsExactly(item("Minha", today, today));
        assertThat(items(read(user, "/api/dashboard").get("upcomingCommitments")))
                .containsExactly(item("Minha", today, today));
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private record Item(String description, String due, String scheduled) {
    }

    private static Item item(String description, LocalDate due, LocalDate scheduled) {
        return new Item(description, due.toString(), scheduled.toString());
    }

    private static List<Item> items(JsonNode nodes) {
        List<Item> items = new ArrayList<>();
        for (JsonNode node : nodes) {
            items.add(new Item(node.get("description").asString(),
                    node.get("dueDate").asString(),
                    node.get("scheduledDate").asString()));
        }
        return items;
    }

    private List<Item> items(String query) throws Exception {
        return items(read(user, "/api/commitments/upcoming?" + query).get("items"));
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

    private JsonNode read(TestUser who, String url) throws Exception {
        return send(who, get(url), null, 200);
    }

    private long create(TestUser who, String url, String json) throws Exception {
        return send(who, post(url), json, 201).get("id").asLong();
    }

    private long bill(String description, LocalDate date) throws Exception {
        return create(user, "/api/commitments", """
                {"description": "%s", "amount": 10.00, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(description, expense, date, accountId));
    }

    private void archiveAccount(boolean archived) throws Exception {
        send(user, put("/api/accounts/" + accountId), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00,
                 "archived": %s}
                """.formatted(archived), 200);
    }

    private static String occurrence(long bill, LocalDate date, String action) {
        return "/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action);
    }

    private void act(long bill, LocalDate date, String action, String json) throws Exception {
        send(user, post(occurrence(bill, date, action)), json, 200);
    }

    private void move(long bill, LocalDate date, LocalDate newDate) throws Exception {
        act(bill, date, "reschedule", "{\"newDate\": \"%s\"}".formatted(newDate));
    }
}
