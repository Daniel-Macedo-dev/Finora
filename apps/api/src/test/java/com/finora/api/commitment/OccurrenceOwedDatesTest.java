package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.MutableClock;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.financialcontext.FinancialContextService;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * A date that is still owed stays owed when the bill changes: it is in the next
 * bills, the forecast, the notices and next month's sum, once, and saving the
 * bill again does not delete it.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceOwedDatesTest extends AbstractIntegrationTest {

    @TestConfiguration
    static class ClockConfig {
        /** Late in a month, so day 1 of the next one is inside the notice days. */
        @Bean
        @Primary
        MutableClock owedDatesTestClock() {
            return new MutableClock(Instant.parse("2027-03-28T12:00:00Z"));
        }
    }

    private enum Release { ENTRY_DELETED, UNLINKED }

    private enum Settle { POSTED, SKIPPED, LINKED }

    @Autowired
    private MutableClock clock;

    @Autowired
    private FinancialContextService context;

    @Autowired
    private JdbcTemplate jdbc;

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;
    /** Days 1 and 15 of next month. */
    private LocalDate first;
    private LocalDate fifteenth;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        first = today.plusMonths(1).withDayOfMonth(1);
        fifteenth = first.withDayOfMonth(15);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 5000.00}");
    }

    // ── released after the new due day ───────────────────────────────────────

    @ParameterizedTest
    @EnumSource(Release.class)
    void aReleasedDateOffTheCalendarStaysOwedOnce(Release way) throws Exception {
        Bill bill = releasedOffTheCalendar(way);

        assertOwedOnce(bill, first);

        bill.description = "Outro nome";
        bill.save();
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
        assertThat(statusOf(bill, first)).isEqualTo("SCHEDULED");
    }

    /** Each due day is saved twice; the released date is the only one of its month. */
    @ParameterizedTest
    @ValueSource(strings = {"1", "1 15", "1 15 1 15", "20", "20 1", "1 20"})
    void theMonthIsOwedOnceThroughEveryNewDueDay(String days) throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        for (String day : days.split(" ")) {
            bill.dueDay = Integer.parseInt(day);
            bill.save();
            assertOwedOnce(bill, first);
            bill.save();
            assertOwedOnce(bill, first);
        }
    }

    @Test
    void aNewStartDateWhileBackOnTheCalendarKeepsTheDateOwed() throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);
        bill.dueDay = 1;
        bill.save();

        bill.start = today.minusDays(3);
        bill.save();
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    @Test
    void aDateReleasedAfterTheDueDayWentAndCameBackSurvivesTheNextChange() throws Exception {
        Bill bill = monthly("MANUAL");
        link(bill, first, entry(today));
        bill.dueDay = 15;
        bill.save();
        bill.dueDay = 1;
        bill.save();
        act(bill, first, "unlink", null);

        bill.dueDay = 15;
        bill.save();
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    @Test
    void aDateReleasedBeforeTheNewDueDayIsOwedOnceOnTheNewDay() throws Exception {
        Bill bill = monthly("MANUAL");
        link(bill, first, entry(today));
        act(bill, first, "unlink", null);

        bill.dueDay = 15;
        bill.save();
        assertOwedOnce(bill, fifteenth);
        bill.save();
        assertOwedOnce(bill, fifteenth);
    }

    // ── a skip taken back ────────────────────────────────────────────────────

    @Test
    void aSkipTakenBackBeforeTheNewDueDayCountsOnTheNewDate() throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "skip", null);
        act(bill, first, "unskip", null);

        bill.dueDay = 15;
        bill.save();
        assertOwedOnce(bill, fifteenth);
        bill.save();
        assertOwedOnce(bill, fifteenth);
    }

    @Test
    void aSkipTakenBackAfterTheNewDueDayCountsOnTheOldDate() throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "skip", null);
        bill.dueDay = 15;
        bill.save();

        act(bill, first, "unskip", null);
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    @Test
    void aDateBroughtBackInAPaidMonthStillLeavesWithTheNextDueDay() throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "materialize", null);
        bill.dueDay = 15;
        bill.save();
        act(bill, fifteenth, "unskip", null);

        bill.dueDay = 20;
        bill.save();

        assertThat(upcoming(bill)).isEmpty();
        assertThat(rowOf(bill, fifteenth)).isNull();
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    // ── other changes of the schedule ────────────────────────────────────────

    @Test
    void aNewFrequencyAndBackNeverCountsADateTwice() throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        bill.cadence = "WEEKLY";
        bill.save();
        bill.save();
        List<String> weekly = List.of(first.toString(), today.plusWeeks(1).toString(),
                today.plusWeeks(2).toString(), today.plusWeeks(3).toString(),
                today.plusWeeks(4).toString());
        assertThat(upcoming(bill)).isEqualTo(weekly);
        assertThat(bills()).isEqualTo("BRL 499.50");

        bill.cadence = "MONTHLY";
        bill.dueDay = 10;
        bill.save();
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    @Test
    void aWeeklyDateReleasedInAMonthlyBillIsTheOnlyOneOfItsMonth() throws Exception {
        LocalDate second = first.plusWeeks(1);
        Bill bill = new Bill();
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = first;
        bill.create();
        link(bill, second, entry(today));
        bill.cadence = "MONTHLY";
        bill.dueDay = 20;
        bill.save();

        act(bill, second, "unlink", null);
        assertThat(upcoming(bill)).containsExactly(second.toString());
        bill.save();
        assertThat(upcoming(bill)).containsExactly(second.toString());
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    @Test
    void aDateBeforeTheNewStartIsNotOwedUntilTheStartComesBack() throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        bill.start = first.plusDays(4);
        bill.save();
        bill.save();
        assertNothingOwed(bill);

        bill.start = today;
        bill.save();
        bill.save();
        assertOwedOnce(bill, first);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aDateAfterTheEndIsNotOwedUntilTheEndIsRemoved(boolean endAction) throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        bill.end = first.minusDays(1);
        if (endAction) {
            send(post(bill.url("/end")), "{\"endDate\": \"%s\"}".formatted(bill.end), 200);
        } else {
            bill.save();
        }
        bill.save();
        assertNothingOwed(bill);

        bill.end = null;
        bill.save();
        bill.save();
        assertOwedOnce(bill, first);
    }

    @Test
    void anEndSetAndRemovedWhileBackOnTheCalendarDoesNotLoseTheMonth() throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);
        bill.dueDay = 1;
        bill.save();
        bill.end = first.minusDays(1);
        bill.save();
        bill.end = null;
        bill.save();

        bill.dueDay = 15;
        bill.save();
        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aPauseAndAResumeKeepTheDateOwedOnce(boolean byEdit) throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        if (byEdit) {
            bill.active = false;
            bill.save();
            bill.save();
            assertNothingOwed(bill);
            bill.active = true;
            bill.save();
        } else {
            send(post(bill.url("/pause")), null, 200);
            bill.save();
            assertNothingOwed(bill);
            send(post(bill.url("/resume")), null, 200);
        }

        assertOwedOnce(bill, first);
        bill.save();
        assertOwedOnce(bill, first);
    }

    // ── a failed date off the calendar ───────────────────────────────────────

    @ParameterizedTest
    @EnumSource(Settle.class)
    void aFailedDateOffTheCalendarIsLateUntilThePersonSettlesIt(Settle settle)
            throws Exception {
        LocalDate due = today.minusDays(2);
        Bill bill = failedOffTheCalendar(due);

        assertLate(bill, due);
        assertThat(processDue()).isZero();
        bill.save();
        assertLate(bill, due);

        switch (settle) {
            case POSTED -> act(bill, due, "materialize", null);
            case SKIPPED -> act(bill, due, "skip", null);
            case LINKED -> link(bill, due, entry(today));
        }

        assertNotLate(bill);
    }

    @Test
    void aFailedDateBeforeTheNewStartIsNotOwed() throws Exception {
        LocalDate due = today.minusDays(2);
        Bill bill = failedOffTheCalendar(due);

        bill.start = due.plusDays(1);
        bill.save();

        assertNotLate(bill);
        assertThat(processDue()).isZero();
    }

    // ── an entry converted to a card purchase ────────────────────────────────

    @Test
    void aLinkedEntryConvertedToACardPurchaseIsCountedOnce() throws Exception {
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": 10, "dueDay": 17}
                """);
        Bill bill = monthly("MANUAL");
        long source = entry(today);
        jdbc.update("update transactions set payment_method = 'CREDIT', legacy_credit = true "
                + "where id = ?", source);
        link(bill, first, source);
        assertThat(bills()).isEqualTo("BRL 99.90");
        assertThat(installments()).isEmpty();

        String request = """
                {"transactionId": %d, "cardId": %d, "effectivePurchaseDate": "%s",
                 "installmentCount": 1%s}
                """;
        String month = send(post("/api/legacy-conversions/preview"),
                request.formatted(source, card, today, ""), 200)
                .get("firstInvoiceMonth").asString();
        long conversion = create("/api/legacy-conversions", request.formatted(source, card, today,
                ", \"firstInvoiceMonth\": \"%s\"".formatted(month)));

        assertThat(bills()).isEmpty();
        assertThat(installments()).isEqualTo("BRL 99.90");

        send(post("/api/legacy-conversions/%d/reverse".formatted(conversion)), null, 200);

        assertThat(bills()).isEqualTo("BRL 99.90");
        assertThat(installments()).isEmpty();
    }

    // ── fixtures, through the public API ─────────────────────────────────────

    /** A monthly bill of day 1 on the account, starting today. */
    private final class Bill {
        private long id;
        private String description = "Internet";
        private String cadence = "MONTHLY";
        private Integer dueDay = 1;
        private LocalDate start = today;
        private LocalDate end;
        private String mode = "MANUAL";
        private Boolean active;

        private Bill create() throws Exception {
            id = OccurrenceOwedDatesTest.this.create("/api/commitments", json());
            return this;
        }

        private void save() throws Exception {
            send(put("/api/commitments/" + id), json(), 200);
        }

        private String url(String path) {
            return "/api/commitments/" + id + path;
        }

        private String json() {
            return """
                    {"description": "%s", "amount": 99.90, "categoryId": %d, "cadence": "%s",
                     "dueDay": %s, "startDate": "%s", "endDate": %s, "active": %s,
                     "executionMode": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                    """.formatted(description, expense, cadence, dueDay, start,
                    end == null ? null : "\"" + end + "\"", active, mode, accountId);
        }
    }

    private Bill monthly(String mode) throws Exception {
        Bill bill = new Bill();
        bill.mode = mode;
        return bill.create();
    }

    /**
     * Day 1 of next month is linked, the due day becomes 15 (written skipped:
     * the month is dealt with) and then the link goes away.
     */
    private Bill releasedOffTheCalendar(Release way) throws Exception {
        Bill bill = monthly("MANUAL");
        long entry = entry(today);
        link(bill, first, entry);
        bill.dueDay = 15;
        bill.save();
        assertThat(statusOf(bill, fifteenth)).isEqualTo("SKIPPED");
        if (way == Release.ENTRY_DELETED) {
            send(delete("/api/transactions/" + entry), null, 204);
        } else {
            act(bill, first, "unlink", null);
        }
        return bill;
    }

    /** An automatic bill whose past date failed and then left the calendar. */
    private Bill failedOffTheCalendar(LocalDate due) throws Exception {
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.dueDay = due.getDayOfMonth();
        bill.start = due;
        bill.create();
        long entry = entry(today);
        link(bill, due, entry);
        bill.dueDay = 2;
        bill.save();
        send(delete("/api/transactions/" + entry), null, 204);
        assertThat(statusOf(bill, due)).isEqualTo("FAILED");
        return bill;
    }

    private long entry(LocalDate date) throws Exception {
        return create("/api/transactions", """
                {"type": "EXPENSE", "amount": 99.90, "description": "Paga", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(date, expense, accountId));
    }

    private void link(Bill bill, LocalDate date, long entry) throws Exception {
        act(bill, date, "link", "{\"transactionId\": %d}".formatted(entry));
    }

    private void act(Bill bill, LocalDate date, String action, String json) throws Exception {
        send(post(bill.url("/occurrences/%s/%s".formatted(date, action))), json, 200);
    }

    // ── what each reader says ────────────────────────────────────────────────

    /** The date is the bill's only one of next month, in every reader. */
    private void assertOwedOnce(Bill bill, LocalDate date) throws Exception {
        List<String> expected = List.of(date.toString());
        assertThat(upcoming(bill)).as("next bills").isEqualTo(expected);
        assertThat(forecast(bill)).as("forecast").isEqualTo(expected);
        // A notice is only given within seven days.
        assertThat(notices(bill)).as("notices")
                .isEqualTo(date.isAfter(today.plusDays(7)) ? List.of() : expected);
        assertThat(bills()).as("next month's sum").isEqualTo("BRL 99.90");
        assertThat(read("/api/commitments/" + bill.id).get("nextDueDate").asString())
                .as("next due date").isEqualTo(date.toString());
    }

    private void assertNothingOwed(Bill bill) throws Exception {
        assertThat(upcoming(bill)).as("next bills").isEmpty();
        assertThat(forecast(bill)).as("forecast").isEmpty();
        assertThat(notices(bill)).as("notices").isEmpty();
        assertThat(bills()).as("next month's sum").isEmpty();
    }

    private void assertLate(Bill bill, LocalDate due) throws Exception {
        JsonNode forecast = read("/api/forecast?days=30");
        assertThat(lateDates(forecast, bill)).as("late in the forecast")
                .containsExactly(due.toString());
        JsonNode summary = forecast.get("byCurrency").get(0);
        assertThat(summary.get("lateCount").asInt()).isEqualTo(1);
        assertThat(summary.get("lateTotal").decimalValue())
                .isEqualByComparingTo(new BigDecimal("-99.90"));
        assertThat(notices(bill)).as("notices").contains(due.toString());
    }

    private void assertNotLate(Bill bill) throws Exception {
        JsonNode forecast = read("/api/forecast?days=30");
        assertThat(lateDates(forecast, bill)).as("late in the forecast").isEmpty();
        assertThat(notices(bill)).as("notices")
                .doesNotContain(today.minusDays(2).toString());
    }

    private List<String> lateDates(JsonNode forecast, Bill bill) {
        List<String> dates = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (of(event, bill) && event.get("dueStatus").asString().equals("LATE")) {
                dates.add(event.get("scheduledDate").asString());
            }
        }
        return dates;
    }

    /** Due dates of the bill in next month's upcoming list. */
    private List<String> upcoming(Bill bill) throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode item : read("/api/commitments/upcoming?months=2").get("items")) {
            if (of(item, bill) && inNextMonth(item.get("dueDate").asString())) {
                dates.add(item.get("dueDate").asString());
            }
        }
        return dates;
    }

    private List<String> forecast(Bill bill) throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode event : read("/api/forecast?days=30").get("events")) {
            if (of(event, bill) && inNextMonth(event.get("dueDate").asString())) {
                dates.add(event.get("dueDate").asString());
            }
        }
        return dates;
    }

    /** Scheduled dates the due events speak of. */
    private List<String> notices(Bill bill) throws Exception {
        List<String> dates = new ArrayList<>();
        String prefix = "COMMITMENT:%d:".formatted(bill.id);
        String url = "/api/events/due?from=%s&to=%s"
                .formatted(today.minusDays(30), today.plusDays(30));
        for (JsonNode event : read(url).get("events")) {
            if (event.get("sourceKey").asString().startsWith(prefix)) {
                dates.add(event.get("sourceKey").asString().substring(prefix.length()));
            }
        }
        return dates;
    }

    private static boolean of(JsonNode node, Bill bill) {
        JsonNode id = node.get("commitmentId");
        return id != null && !id.isNull() && id.asLong() == bill.id;
    }

    private boolean inNextMonth(String date) {
        return LocalDate.parse(date).getMonth() == first.getMonth();
    }

    /** Next month's bills. */
    private String bills() {
        return figure(context.build(user.id(), today).monthlyCommitments());
    }

    private String installments() {
        return figure(context.build(user.id(), today).nextMonthCardInstallments());
    }

    private static String figure(CurrencyTotals totals) {
        return totals.byCurrency().stream()
                .map(amount -> amount.currency() + " " + amount.amount().toPlainString())
                .collect(Collectors.joining(", "));
    }

    private JsonNode rowOf(Bill bill, LocalDate scheduled) throws Exception {
        for (JsonNode row : read(bill.url("/occurrences/history?size=100")).get("content")) {
            if (row.get("scheduledDate").asString().equals(scheduled.toString())) {
                return row;
            }
        }
        return null;
    }

    private String statusOf(Bill bill, LocalDate scheduled) throws Exception {
        JsonNode row = rowOf(bill, scheduled);
        return row == null ? null : row.get("status").asString();
    }

    private int processDue() throws Exception {
        return send(post("/api/commitments/process-due"), null, 200).get("materialized").asInt();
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
