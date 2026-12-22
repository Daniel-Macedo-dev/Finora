package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * A moved occurrence is warned about on its new date, wherever it was
 * scheduled. Every date comes from the injected {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class DueEventMovedOccurrenceTest extends AbstractIntegrationTest {

    /** Offsets from today of a scheduled date before and after the default feed. */
    private static final int BEFORE = -20;
    private static final int AFTER = 40;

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

    @ParameterizedTest
    @ValueSource(ints = {BEFORE, AFTER})
    void movedIntoTheWindowIsDueSoonTodayOrOverdue(int origin) throws Exception {
        LocalDate scheduled = today.plusDays(origin);
        long soon = movedBill("Em breve", "10.00", scheduled, today.plusDays(1));
        long now = movedBill("Hoje", "20.00", scheduled, today);
        long late = movedBill("Vencida", "30.00", scheduled, today.minusDays(2));

        JsonNode feed = feed("");

        assertEvent(feed, soon, "RECURRING_DUE_SOON", scheduled, today.plusDays(1));
        assertEvent(feed, now, "RECURRING_DUE_TODAY", scheduled, today);
        assertEvent(feed, late, "RECURRING_OVERDUE", scheduled, today.minusDays(2));
    }

    @ParameterizedTest
    @ValueSource(ints = {BEFORE, AFTER})
    void movedIntoTheWindowAfterAFailureIsReportedAsFailed(int origin) throws Exception {
        LocalDate scheduled = today.plusDays(origin);
        long bill = movedBill("Falhou", "10.00", scheduled, today);
        fail(bill, scheduled);

        assertEvent(feed(""), bill, "RECURRING_FAILED", scheduled, today);
    }

    @ParameterizedTest
    @ValueSource(ints = {BEFORE, AFTER})
    void movedIntoTheWindowWithALikelyEntryAsksForConfirmation(int origin) throws Exception {
        LocalDate scheduled = today.plusDays(origin);
        long ahead = movedBill("A vencer", "11.00", scheduled, today.plusDays(2));
        long late = movedBill("Atrasada", "22.00", scheduled, today.minusDays(3));
        entry("11.00", today);
        entry("22.00", today.minusDays(3));

        JsonNode feed = feed("");

        assertEvent(feed, ahead, "RECURRING_CONFIRM_POSTED", scheduled, today.plusDays(2));
        assertEvent(feed, late, "RECURRING_CONFIRM_POSTED", scheduled, today.minusDays(3));
    }

    @Test
    void theWindowBoundsApplyToTheNewDate() throws Exception {
        LocalDate scheduled = today.plusDays(AFTER);
        long first = movedBill("Primeiro dia", "10.00", scheduled, today.minusDays(7));
        long last = movedBill("Último dia", "20.00", scheduled, today.plusDays(7));
        movedBill("Um dia antes", "30.00", scheduled, today.minusDays(8));
        movedBill("Um dia depois", "40.00", scheduled, today.plusDays(8));

        assertThat(recurring(feed("")))
                .extracting(e -> e.get("resourceId").asLong())
                .containsExactly(first, last);
    }

    @Test
    void anAskedPeriodFollowsTheNewDate() throws Exception {
        LocalDate scheduled = today.plusDays(100);
        long bill = movedBill("Antecipada", "10.00", scheduled, today.minusDays(25));

        JsonNode feed = feed("?from=%s&to=%s".formatted(today.minusDays(30), today.minusDays(20)));

        assertEvent(feed, bill, "RECURRING_OVERDUE", scheduled, today.minusDays(25));
    }

    @Test
    void movedToALaterDateAfterTheWindowGivesNoEvent() throws Exception {
        LocalDate target = today.plusDays(AFTER);
        movedBill("A vencer", "10.00", today.plusDays(2), target);
        movedBill("Hoje", "20.00", today, target);
        movedBill("Vencida", "30.00", today.minusDays(2), target);
        long failed = bill(user, "Falhou", "40.00", today);
        fail(failed, today);
        move(user, failed, today, target);
        movedBill("Com lançamento", "50.00", today, target);
        entry("50.00", today);
        entry("50.00", target);

        assertThat(recurring(feed(""))).isEmpty();
    }

    /** An unanswered bill of the period must not go silent. */
    @Test
    void movedBackOutOfTheWindowKeepsOneEventOnTheNewDate() throws Exception {
        LocalDate target = today.minusDays(20);
        LocalDate first = today.minusDays(7);
        LocalDate last = today.plusDays(7);
        long start = movedBill("Primeiro dia", "10.00", first, target);
        long end = movedBill("Último dia", "20.00", last, target);
        long late = movedBill("Vencida", "30.00", today.minusDays(2), target);
        long failed = bill(user, "Falhou", "40.00", today);
        fail(failed, today);
        move(user, failed, today, target);
        long asked = movedBill("Com lançamento", "50.00", today, target);
        entry("50.00", target);

        JsonNode feed = feed("");

        assertThat(recurring(feed)).hasSize(5);
        assertEvent(feed, start, "RECURRING_OVERDUE", first, target);
        assertEvent(feed, end, "RECURRING_OVERDUE", last, target);
        assertEvent(feed, late, "RECURRING_OVERDUE", today.minusDays(2), target);
        assertEvent(feed, failed, "RECURRING_FAILED", today, target);
        assertEvent(feed, asked, "RECURRING_CONFIRM_POSTED", today, target);
    }

    @Test
    void movedBackWithTheScheduledDateOutsideTheWindowGivesNoEvent() throws Exception {
        LocalDate target = today.minusDays(20);
        movedBill("Logo depois", "10.00", today.plusDays(8), target);
        movedBill("Bem depois", "20.00", today.plusDays(AFTER), target);
        movedBill("Antes", "30.00", today.minusDays(8), target);

        assertThat(recurring(feed(""))).isEmpty();
    }

    @Test
    void appearsOnceAndKeepsTheScheduledIdentity() throws Exception {
        long ahead = movedBill("Adiada", "10.00", today.plusDays(2), today.plusDays(4));
        long late = movedBill("Trazida", "20.00", today.minusDays(3), today.plusDays(3));
        long back = movedBill("De volta", "30.00", today.plusDays(1), today.plusDays(5));
        move(user, back, today.plusDays(1), today.plusDays(1));
        long outside = movedBill("De fora", "40.00", today.plusDays(AFTER), today.plusDays(6));

        assertThat(recurring(feed("")))
                .extracting(e -> e.get("id").asString(), e -> e.get("sourceKey").asString(),
                        e -> e.get("date").asString())
                .containsExactly(
                        identity(back, today.plusDays(1), today.plusDays(1)),
                        identity(late, today.minusDays(3), today.plusDays(3)),
                        identity(ahead, today.plusDays(2), today.plusDays(4)),
                        identity(outside, today.plusDays(AFTER), today.plusDays(6)));
    }

    @Test
    void anInactiveCommitmentNeverAppears() throws Exception {
        LocalDate scheduled = today.plusDays(AFTER);
        long paused = movedBill("Pausada", "10.00", scheduled, today.plusDays(1));
        send(user, post("/api/commitments/%d/pause".formatted(paused)), null, 200);
        long ended = movedBill("Encerrada", "20.00", today.plusDays(BEFORE), today.plusDays(1));
        send(user, put("/api/commitments/" + ended), """
                {"description": "Encerrada", "amount": 20.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION",
                 "accountId": %d, "active": false}
                """.formatted(expense, today.plusDays(BEFORE), accountId), 200);

        assertThat(recurring(feed(""))).isEmpty();
    }

    /** Ending keeps the commitment active: only the dates after the end are gone. */
    @Test
    void anOccurrenceScheduledAfterTheEndNeverAppears() throws Exception {
        LocalDate first = today.minusDays(7);
        long bill = create(user, "/api/commitments", """
                {"description": "Semanal", "amount": 10.00, "categoryId": %d,
                 "cadence": "WEEKLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, first, accountId));
        move(user, bill, first, today.plusDays(2));
        move(user, bill, today.plusDays(7), today.plusDays(1));
        move(user, bill, today.plusDays(28), today.plusDays(3));
        send(user, post("/api/commitments/%d/end".formatted(bill)),
                "{\"endDate\": \"%s\"}".formatted(today), 200);

        // Today's occurrence and the one moved from before the end remain owed.
        assertThat(recurring(feed("")))
                .extracting(e -> e.get("sourceKey").asString())
                .containsExactly("COMMITMENT:%d:%s".formatted(bill, today),
                        "COMMITMENT:%d:%s".formatted(bill, first));
    }

    @Test
    void theForecastDropsOnlyMovedOccurrencesScheduledAfterTheEnd() throws Exception {
        LocalDate first = today.minusDays(7);
        long bill = create(user, "/api/commitments", """
                {"description": "Semanal", "amount": 10.00, "categoryId": %d,
                 "cadence": "WEEKLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, first, accountId));
        // Scheduled before and on the end date, both moved past it.
        move(user, bill, first, today.plusDays(2));
        move(user, bill, today, today.plusDays(5));
        // Scheduled after the end date.
        move(user, bill, today.plusDays(7), today.plusDays(1));
        move(user, bill, today.plusDays(28), today.plusDays(3));
        send(user, post("/api/commitments/%d/end".formatted(bill)),
                "{\"endDate\": \"%s\"}".formatted(today), 200);

        assertThat(read(user, "/api/forecast?days=60").get("events"))
                .extracting(e -> e.get("scheduledDate").asString())
                .containsExactly(first.toString(), today.toString());
    }

    @Test
    void anotherUsersMovedBillNeverAppears() throws Exception {
        TestUser other = registerUser();
        LocalDate scheduled = today.plusDays(AFTER);
        long theirs = create(other, "/api/commitments", """
                {"description": "Alheia", "amount": 10.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(categoryId(other, "Assinaturas", CategoryType.EXPENSE), scheduled));
        move(other, theirs, scheduled, today.plusDays(1));

        assertThat(recurring(feed(""))).isEmpty();
        assertThat(recurring(read(other, "/api/events/due"))).hasSize(1);
    }

    @Test
    void aSettledMovedOccurrenceGivesNoEvent() throws Exception {
        LocalDate scheduled = today.plusDays(AFTER);
        long skipped = movedBill("Pulada", "10.00", scheduled, today);
        act(user, skipped, scheduled, "skip", null);
        long posted = movedBill("Lançada", "20.00", today.plusDays(BEFORE), today);
        act(user, posted, today.plusDays(BEFORE), "materialize", null);

        assertThat(recurring(feed(""))).isEmpty();
    }

    // ── assertions ───────────────────────────────────────────────────────────

    private static void assertEvent(JsonNode feed, long bill, String type, LocalDate scheduled,
                                    LocalDate due) {
        assertThat(recurring(feed))
                .filteredOn(e -> e.get("resourceId").asLong() == bill)
                .extracting(e -> e.get("type").asString(), e -> e.get("id").asString(),
                        e -> e.get("date").asString())
                .containsExactly(tuple(type,
                        "%s:COMMITMENT:%d:%s".formatted(type, bill, scheduled), due.toString()));
    }

    private static org.assertj.core.groups.Tuple identity(long bill, LocalDate scheduled,
                                                          LocalDate due) {
        String key = "COMMITMENT:%d:%s".formatted(bill, scheduled);
        return tuple("RECURRING_DUE_SOON:" + key, key, due.toString());
    }

    private static List<JsonNode> recurring(JsonNode feed) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : feed.get("events")) {
            if (event.get("resourceType").asString().equals("COMMITMENT")) {
                events.add(event);
            }
        }
        return events;
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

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

    private JsonNode feed(String query) throws Exception {
        return read(user, "/api/events/due" + query);
    }

    private long create(TestUser who, String url, String json) throws Exception {
        return send(who, post(url), json, 201).get("id").asLong();
    }

    private long bill(TestUser who, String description, String amount, LocalDate date)
            throws Exception {
        return create(who, "/api/commitments", """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(description, amount, expense, date, accountId));
    }

    private long movedBill(String description, String amount, LocalDate scheduled,
                           LocalDate newDate) throws Exception {
        long bill = bill(user, description, amount, scheduled);
        move(user, bill, scheduled, newDate);
        return bill;
    }

    private void act(TestUser who, long bill, LocalDate date, String action, String json)
            throws Exception {
        send(who, post("/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action)),
                json, 200);
    }

    private void move(TestUser who, long bill, LocalDate date, LocalDate newDate)
            throws Exception {
        act(who, bill, date, "reschedule", "{\"newDate\": \"%s\"}".formatted(newDate));
    }

    /** Posting against an archived account records the occurrence as FAILED. */
    private void fail(long bill, LocalDate scheduled) throws Exception {
        archiveAccount(true);
        send(user, post("/api/commitments/%d/occurrences/%s/materialize"
                .formatted(bill, scheduled)), null, 422);
        archiveAccount(false);
    }

    private void archiveAccount(boolean archived) throws Exception {
        send(user, put("/api/accounts/" + accountId), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00,
                 "archived": %s}
                """.formatted(archived), 200);
    }

    private void entry(String amount, LocalDate date) throws Exception {
        create(user, "/api/transactions", """
                {"type": "EXPENSE", "amount": %s, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(amount, date, expense, accountId));
    }
}
