package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.occurrence.OccurrenceDtos.ProcessDueResponse;
import com.finora.api.commitment.occurrence.OccurrenceService;
import com.finora.api.common.MutableClock;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * A moved occurrence still answers to its bill: once the bill has ended, or
 * when it lies behind the automation horizon, nothing is posted on its own.
 * Every date comes from the injected clock, which only moves when told to.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceEndedBillTest extends AbstractIntegrationTest {

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock endedBillTestClock() {
            return new MutableClock(Instant.parse("2026-12-10T12:00:00Z"));
        }
    }

    private enum Target { ACCOUNT, CARD }

    @Autowired
    private MutableClock clock;

    @Autowired
    private OccurrenceService occurrenceService;

    private TestUser user;
    private Long expense;
    private long accountId;
    private long cardId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        // Each test starts on the 5th of a later month, so the offsets below
        // stay inside one month whatever the previous test advanced.
        LocalDate previous = LocalDate.now(clock);
        advanceDays(ChronoUnit.DAYS.between(previous, previous.plusMonths(1).withDayOfMonth(5)));
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        cardId = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """);
    }

    // ── automatic processing ─────────────────────────────────────────────────

    @ParameterizedTest
    @EnumSource(Target.class)
    void theSchedulerNeverPostsAMovedOccurrenceOfAnEndedBill(Target target) throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(target, scheduled);

        assertThat(occurrenceService.processDueForUser(user.id()))
                .isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(occurrenceService.processDueForUser(user.id()))
                .isEqualTo(new ProcessDueResponse(0, 0, 0));

        assertThat(posted()).isEmpty();
        assertThat(statusOf(bill, scheduled)).isEqualTo("SCHEDULED");
    }

    @ParameterizedTest
    @EnumSource(Target.class)
    void theEndpointNeverPostsAMovedOccurrenceOfAnEndedBill(Target target) throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(target, scheduled);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));

        assertThat(posted()).isEmpty();
        assertThat(statusOf(bill, scheduled)).isEqualTo("SCHEDULED");
    }

    @Test
    void anOccurrenceScheduledBeforeTheEndAndMovedPastItPostsOnItsDay() throws Exception {
        LocalDate scheduled = today.plusDays(5);
        LocalDate moved = today.plusDays(8);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, moved);
        end(bill, scheduled);

        advanceDays(5);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        advanceDays(3);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 1));

        assertThat(posted()).containsExactly(moved.toString());
    }

    @Test
    void theEndDateItselfStillBelongsToTheBillWhenTheOccurrenceIsPulledEarlier()
            throws Exception {
        LocalDate scheduled = today.plusDays(5);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today);
        end(bill, scheduled);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(posted()).containsExactly(today.toString());
    }

    @Test
    void anOccurrencePulledEarlierPostsOnceAndNotAgainOnItsOriginalDate() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        advanceDays(10);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 1));

        assertThat(posted()).containsExactly(today.toString());
    }

    @Test
    void removingTheEndDateGivesTheOccurrenceBackToTheBill() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        LocalDate start = today.minusDays(6);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));

        update(bill, Target.ACCOUNT, start, scheduled, null);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(posted()).containsExactly(today.toString());
    }

    @Test
    void movingTheEndDateLaterGivesTheOccurrenceBackToTheBill() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));

        end(bill, scheduled);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(posted()).containsExactly(today.toString());
    }

    @Test
    void aMovedOccurrenceBehindTheAutomationHorizonIsNotPostedOnItsOwn() throws Exception {
        LocalDate scheduled = today.minusDays(10);
        long bill = create("/api/commitments", """
                {"description": "Antiga", "amount": 10.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "paymentMethod": "CREDIT"}
                """.formatted(expense, scheduled.getDayOfMonth(), scheduled));
        send(post("/api/commitments/%d/legacy-card-mapping".formatted(bill)), """
                {"creditCardId": %d, "installmentCount": 1, "executionMode": "AUTOMATIC"}
                """.formatted(cardId), 200);
        move(bill, scheduled, today);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(posted()).isEmpty();

        // The horizon limits automation only: the person may still run it.
        send(post(occurrence(bill, scheduled, "materialize")), null, 200);
        assertThat(posted()).hasSize(1);
    }

    @Test
    void aMovedOccurrenceScheduledBeforeTheStartDateIsNotPostedOnItsOwn() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today);
        update(bill, Target.ACCOUNT, scheduled.plusDays(1), scheduled, null);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(posted()).isEmpty();
    }

    @Test
    void skippingAndUnskippingDoesNotGiveTheOccurrenceBackToAnEndedBill() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        send(post(occurrence(bill, scheduled, "skip")), null, 200);
        JsonNode unskipped = send(post(occurrence(bill, scheduled, "unskip")), null, 200);
        assertThat(unskipped.get("status").asString()).isEqualTo("SCHEDULED");

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));

        assertThat(posted()).isEmpty();
        assertThat(statusOf(bill, scheduled)).isEqualTo("SCHEDULED");
    }

    @Test
    void resumingAPausedBillDoesNotPostItsMovedOccurrenceAfterTheEnd() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        send(post("/api/commitments/%d/pause".formatted(bill)), null, 200);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));
        send(post("/api/commitments/%d/resume".formatted(bill)), null, 200);

        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 0, 0));

        assertThat(posted()).isEmpty();
        assertThat(statusOf(bill, scheduled)).isEqualTo("SCHEDULED");
    }

    // ── manual execution ─────────────────────────────────────────────────────

    @ParameterizedTest
    @EnumSource(Target.class)
    void anOccurrenceAfterTheEndCannotBeExecutedOrRetried(Target target) throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(target, scheduled);

        for (String action : List.of("materialize", "retry")) {
            JsonNode problem = send(post(occurrence(bill, scheduled, action)), null, 422);
            assertThat(problem.get("code").asString()).isEqualTo("OCCURRENCE_DATE_INVALID");
        }

        assertThat(posted()).isEmpty();
        assertThat(statusOf(bill, scheduled)).isEqualTo("SCHEDULED");
    }

    @Test
    void anOccurrenceBeforeTheEndMovedPastItCanStillBeExecuted() throws Exception {
        LocalDate scheduled = today.plusDays(5);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today.plusDays(8));
        end(bill, scheduled);

        send(post(occurrence(bill, scheduled, "materialize")), null, 200);

        assertThat(posted()).containsExactly(today.plusDays(8).toString());
    }

    // ── lists and forecast ───────────────────────────────────────────────────

    @Test
    void aMovedOccurrenceAfterTheEndLeavesTheListsAndTheForecast() throws Exception {
        endedBill(Target.ACCOUNT, today.plusDays(10));

        assertThat(read("/api/commitments/upcoming?months=3").get("items")).isEmpty();
        assertThat(read("/api/dashboard").get("upcomingCommitments")).isEmpty();
        assertThat(read("/api/forecast?days=30").get("events")).isEmpty();
    }

    @Test
    void aMovedOccurrenceBeforeTheEndStaysListedPastIt() throws Exception {
        LocalDate scheduled = today.plusDays(5);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today.plusDays(8));
        end(bill, scheduled);

        assertThat(read("/api/commitments/upcoming?months=1").get("items"))
                .extracting(item -> item.get("dueDate").asString())
                .containsExactly(today.plusDays(8).toString());
        assertThat(read("/api/dashboard").get("upcomingCommitments")).hasSize(1);
        assertThat(read("/api/forecast?days=30").get("events")).hasSize(1);
        assertThat(nextDueDate(bill)).isEqualTo(today.plusDays(8).toString());
    }

    // ── what the occurrence answers ──────────────────────────────────────────

    @Test
    void theAnswerSaysTheOccurrenceIsAfterTheEndAndAsksNothing() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        LocalDate start = today.minusDays(6);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        likelyEntry();

        for (JsonNode row : List.of(previewed(bill, scheduled), historical(bill, scheduled))) {
            assertThat(row.get("afterEnd").asBoolean()).isTrue();
            assertThat(row.get("confirmationDue").asBoolean()).isFalse();
            assertThat(row.get("status").asString()).isEqualTo("SCHEDULED");
        }

        update(bill, Target.ACCOUNT, start, scheduled, null);

        for (JsonNode row : List.of(previewed(bill, scheduled), historical(bill, scheduled))) {
            assertThat(row.get("afterEnd").asBoolean()).isFalse();
            assertThat(row.get("confirmationDue").asBoolean()).isTrue();
        }
    }

    @Test
    void theEndDateItselfIsNotAfterTheEnd() throws Exception {
        LocalDate scheduled = today.plusDays(5);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        move(bill, scheduled, today);
        end(bill, scheduled);
        likelyEntry();

        JsonNode row = previewed(bill, scheduled);
        assertThat(row.get("afterEnd").asBoolean()).isFalse();
        assertThat(row.get("confirmationDue").asBoolean()).isTrue();
    }

    @Test
    void everyActionAnswersThatTheOccurrenceIsAfterTheEnd() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = endedBill(Target.ACCOUNT, scheduled);
        long entry = likelyEntry();

        assertAfterEnd(send(post(occurrence(bill, scheduled, "reschedule")),
                "{\"newDate\": \"%s\"}".formatted(today), 200));
        assertAfterEnd(send(post(occurrence(bill, scheduled, "skip")), null, 200));
        assertAfterEnd(send(post(occurrence(bill, scheduled, "unskip")), null, 200));
        assertAfterEnd(send(post(occurrence(bill, scheduled, "link")),
                "{\"transactionId\": %d}".formatted(entry), 200));
        assertAfterEnd(previewed(bill, scheduled));
        assertAfterEnd(send(post(occurrence(bill, scheduled, "unlink")), null, 200));
    }

    @Test
    void anOccurrencePostedBeforeTheBillEndedCanStillBeReversed() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = monthly(Target.ACCOUNT, today.minusDays(1), scheduled);
        JsonNode posted = send(post(occurrence(bill, scheduled, "materialize")), null, 200);
        assertThat(posted.get("afterEnd").asBoolean()).isFalse();
        end(bill, today);

        assertAfterEnd(previewed(bill, scheduled));
        assertAfterEnd(send(post(occurrence(bill, scheduled, "reverse")), null, 200));
    }

    private static void assertAfterEnd(JsonNode row) {
        assertThat(row.get("afterEnd").asBoolean()).as(row.toString()).isTrue();
        assertThat(row.get("confirmationDue").asBoolean()).isFalse();
    }

    /** An unlinked entry that matches the bill today, so the API would ask about it. */
    private long likelyEntry() throws Exception {
        return create("/api/transactions", """
                {"type": "EXPENSE", "amount": 10.00, "description": "Já paga", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(today, expense, accountId));
    }

    private JsonNode previewed(long bill, LocalDate scheduled) throws Exception {
        String url = "/api/commitments/%d/occurrences?from=%s&to=%s"
                .formatted(bill, today.minusDays(31), today.plusDays(60));
        return rowOf(read(url).get("occurrences"), scheduled);
    }

    private JsonNode historical(long bill, LocalDate scheduled) throws Exception {
        String url = "/api/commitments/%d/occurrences/history".formatted(bill);
        return rowOf(read(url).get("content"), scheduled);
    }

    private static JsonNode rowOf(JsonNode rows, LocalDate scheduled) {
        for (JsonNode row : rows) {
            if (row.get("scheduledDate").asString().equals(scheduled.toString())) {
                return row;
            }
        }
        throw new AssertionError("no occurrence scheduled on " + scheduled);
    }

    // ── failures a retry can still clear ─────────────────────────────────────

    @Test
    void aFailedRowAfterTheEndIsNotCountedAsAFailure() throws Exception {
        LocalDate start = today.minusDays(6);
        long bill = failedBill(start);
        assertFailures(bill, 1);

        assertThat(failuresIn(end(bill, today.minusDays(1)))).isZero();

        assertThat(statusOf(bill, today)).isEqualTo("FAILED");
        assertFailures(bill, 0);
        for (String action : List.of("pause", "resume")) {
            String url = "/api/commitments/%d/%s".formatted(bill, action);
            assertThat(failuresIn(send(post(url), null, 200))).as(action).isZero();
        }

        archiveAccount(false);
        assertThat(failuresIn(update(bill, Target.ACCOUNT, start, today, null))).isEqualTo(1);
        assertFailures(bill, 1);
    }

    @Test
    void aFailedRowOnTheEndDateStaysCounted() throws Exception {
        long bill = failedBill(today.minusDays(6));

        assertThat(failuresIn(end(bill, today))).isEqualTo(1);

        assertFailures(bill, 1);
    }

    /** An automatic bill whose occurrence of today failed: its account was archived. */
    private long failedBill(LocalDate start) throws Exception {
        long bill = monthly(Target.ACCOUNT, start, today);
        archiveAccount(true);
        assertThat(processDue()).isEqualTo(new ProcessDueResponse(0, 1, 0));
        return bill;
    }

    private void archiveAccount(boolean archived) throws Exception {
        send(put("/api/accounts/" + accountId), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00,
                 "archived": %s}
                """.formatted(archived), 200);
    }

    /** The count in the bill's own answer, in the list and on the dashboard. */
    private void assertFailures(long bill, int expected) throws Exception {
        assertThat(failuresIn(read("/api/commitments/" + bill))).as("get").isEqualTo(expected);
        assertThat(failuresIn(read("/api/commitments").get(0))).as("list").isEqualTo(expected);
        assertThat(failuresIn(read("/api/dashboard").get("futureCash")))
                .as("dashboard").isEqualTo(expected);
    }

    private static int failuresIn(JsonNode answer) {
        return answer.get("failedOccurrences").asInt();
    }

    // ── next due date ────────────────────────────────────────────────────────

    @Test
    void nextDueDatePassesOverSkippedAndPostedOccurrences() throws Exception {
        long skipped = monthly(Target.ACCOUNT, today, today);
        send(post(occurrence(skipped, today, "skip")), null, 200);
        long executed = monthly(Target.ACCOUNT, today, today);
        send(post(occurrence(executed, today, "materialize")), null, 200);

        assertThat(nextDueDate(skipped)).isEqualTo(today.plusMonths(1).toString());
        assertThat(nextDueDate(executed)).isEqualTo(today.plusMonths(1).toString());
        assertThat(read("/api/commitments"))
                .extracting(item -> item.get("nextDueDate").asString())
                .containsOnly(today.plusMonths(1).toString());
    }

    @Test
    void nextDueDateFollowsAMove() throws Exception {
        long later = monthly(Target.ACCOUNT, today, today.plusDays(3));
        move(later, today.plusDays(3), today.plusDays(9));
        long earlier = monthly(Target.ACCOUNT, today, today.plusDays(10));
        move(earlier, today.plusDays(10), today.plusDays(2));

        assertThat(nextDueDate(later)).isEqualTo(today.plusDays(9).toString());
        assertThat(nextDueDate(earlier)).isEqualTo(today.plusDays(2).toString());
    }

    @Test
    void anEndedOrPausedBillShowsNoNextDueDate() throws Exception {
        long ended = endedBill(Target.ACCOUNT, today.plusDays(10));
        long paused = monthly(Target.ACCOUNT, today, today.plusDays(3));
        move(paused, today.plusDays(3), today.plusDays(4));
        send(post("/api/commitments/%d/pause".formatted(paused)), null, 200);

        assertThat(nextDueDate(ended)).isNull();
        assertThat(nextDueDate(paused)).isNull();
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    /**
     * An automatic monthly bill whose occurrence, scheduled ten days ahead, was
     * moved to today and which then ended five days ago.
     */
    private long endedBill(Target target, LocalDate scheduled) throws Exception {
        long bill = monthly(target, today.minusDays(6), scheduled);
        move(bill, scheduled, today);
        end(bill, today.minusDays(5));
        return bill;
    }

    private long monthly(Target target, LocalDate start, LocalDate scheduled) throws Exception {
        return create("/api/commitments", body(target, start, scheduled, null));
    }

    private JsonNode update(long bill, Target target, LocalDate start, LocalDate scheduled,
                            LocalDate end) throws Exception {
        return send(put("/api/commitments/" + bill), body(target, start, scheduled, end), 200);
    }

    private String body(Target target, LocalDate start, LocalDate scheduled, LocalDate end) {
        String destination = target == Target.ACCOUNT
                ? "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId
                : "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + cardId;
        return """
                {"description": "Conta mensal", "amount": 10.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s", "endDate": %s,
                 "executionMode": "AUTOMATIC", %s}
                """.formatted(expense, scheduled.getDayOfMonth(), start,
                end == null ? "null" : "\"" + end + "\"", destination);
    }

    private void advanceDays(long days) {
        clock.advance(Duration.ofDays(days));
    }

    private static String occurrence(long bill, LocalDate date, String action) {
        return "/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action);
    }

    private void move(long bill, LocalDate date, LocalDate newDate) throws Exception {
        send(post(occurrence(bill, date, "reschedule")),
                "{\"newDate\": \"%s\"}".formatted(newDate), 200);
    }

    private JsonNode end(long bill, LocalDate endDate) throws Exception {
        return send(post("/api/commitments/%d/end".formatted(bill)),
                "{\"endDate\": \"%s\"}".formatted(endDate), 200);
    }

    private ProcessDueResponse processDue() throws Exception {
        JsonNode result = send(post("/api/commitments/process-due"), null, 200);
        return new ProcessDueResponse(result.get("materialized").asInt(),
                result.get("failed").asInt(), result.get("alreadyProcessed").asInt());
    }

    /** Dates of every movement the user has: account transactions and card purchases. */
    private List<String> posted() throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode entry : read("/api/transactions?size=100").get("content")) {
            dates.add(entry.get("date").asString());
        }
        String purchases = "/api/credit-cards/%d/purchases".formatted(cardId);
        for (JsonNode entry : read(purchases).get("content")) {
            dates.add(entry.get("purchaseDate").asString());
        }
        return dates;
    }

    private String statusOf(long bill, LocalDate scheduled) throws Exception {
        String url = "/api/commitments/%d/occurrences/history".formatted(bill);
        for (JsonNode row : read(url).get("content")) {
            if (row.get("scheduledDate").asString().equals(scheduled.toString())) {
                return row.get("status").asString();
            }
        }
        return null;
    }

    private String nextDueDate(long bill) throws Exception {
        JsonNode next = read("/api/commitments/" + bill).get("nextDueDate");
        return next == null || next.isNull() ? null : next.asString();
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
        return text.isBlank() ? null : objectMapper.readTree(text);
    }

    private JsonNode read(String url) throws Exception {
        return send(get(url), null, 200);
    }

    private long create(String url, String json) throws Exception {
        return send(post(url), json, 201).get("id").asLong();
    }
}
