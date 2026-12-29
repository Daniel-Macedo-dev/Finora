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
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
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
            return new MutableClock(START);
        }
    }

    private enum Release { ENTRY_DELETED, UNLINKED }

    private enum Settle { POSTED, SKIPPED, LINKED }

    private static final Instant START = Instant.parse("2027-03-28T12:00:00Z");

    @Autowired
    private MutableClock clock;

    /** The clock is shared by the class; a test that moves it gives it back. */
    @AfterEach
    void returnToStart() {
        clock.advance(Duration.between(clock.instant(), START));
    }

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

    /**
     * Each due day is saved twice; the month is owed once, on the released date
     * until it is back on the calendar and then moves to another day.
     */
    @ParameterizedTest
    @ValueSource(strings = {"1", "1 15", "1 15 1 15", "20", "20 1", "1 20"})
    void theMonthIsOwedOnceThroughEveryNewDueDay(String days) throws Exception {
        Bill bill = releasedOffTheCalendar(Release.UNLINKED);

        for (String day : days.split(" ")) {
            bill.dueDay = Integer.parseInt(day);
            LocalDate owed = days.equals("1 20") && day.equals("20")
                    ? first.withDayOfMonth(20) : first;
            bill.save();
            assertOwedOnce(bill, owed);
            bill.save();
            assertOwedOnce(bill, owed);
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

    // ── an end that is removed or followed by another change ─────────────────

    /** The two ways a person leaves a pending date with nothing done to it. */
    private enum Untouched { SKIP_TAKEN_BACK, RELEASED }

    private enum EndSet { IN_THE_SAME_SAVE, IN_AN_EARLIER_SAVE, BY_THE_END_ACTION }

    static Stream<Arguments> untouchedAndEnd() {
        return Arrays.stream(Untouched.values()).flatMap(how ->
                Arrays.stream(EndSet.values()).map(end -> Arguments.of(how, end)));
    }

    @ParameterizedTest
    @MethodSource("untouchedAndEnd")
    void aRemovedEndDoesNotLeaveTheMonthOwedTwice(Untouched how, EndSet endSet)
            throws Exception {
        Bill bill = monthly("MANUAL");
        leaveUntouched(bill, first, how);

        endAndChangeDueDay(bill, endSet, 15);
        bill.end = null;
        bill.save();

        assertOwedOnce(bill, fifteenth);
        bill.save();
        assertOwedOnce(bill, fifteenth);
    }

    @ParameterizedTest
    @EnumSource(EndSet.class)
    void anAutomaticBillPostsTheMonthOnceAfterTheEndIsRemoved(EndSet endSet) throws Exception {
        Bill bill = monthly("AUTOMATIC");
        leaveUntouched(bill, first, Untouched.SKIP_TAKEN_BACK);
        endAndChangeDueDay(bill, endSet, 15);
        bill.end = null;
        bill.save();

        goTo(first.plusDays(29));

        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill)).containsExactly(fifteenth.toString());
    }

    @ParameterizedTest
    @MethodSource("untouchedAndEnd")
    void anEndDoesNotHideTheMonthFromTheNextDueDay(Untouched how, EndSet endSet)
            throws Exception {
        Bill bill = new Bill();
        bill.dueDay = 15;
        bill.create();
        leaveUntouched(bill, fifteenth, how);
        LocalDate fifth = first.withDayOfMonth(5);

        endAndChangeDueDay(bill, endSet, 5);

        assertOwedOnce(bill, fifth);
        bill.save();
        assertOwedOnce(bill, fifth);
        bill.end = null;
        bill.save();
        assertOwedOnce(bill, fifth);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aNewFrequencyOnAnEndedBillWithoutHistorySkipsNothing(boolean oneSave)
            throws Exception {
        Bill bill = new Bill();
        bill.dueDay = 5;
        bill.start = LocalDate.of(2026, 1, 5); // a Monday, like the 5th of next month
        bill.create();
        leaveUntouched(bill, first.withDayOfMonth(5), Untouched.SKIP_TAKEN_BACK);

        bill.end = first;
        if (!oneSave) {
            bill.save();
        }
        bill.cadence = "WEEKLY";
        bill.save();

        for (JsonNode row : read(bill.url("/occurrences/history?size=100")).get("content")) {
            assertThat(row.get("status").asString()).isNotEqualTo("SKIPPED");
        }
    }

    // ── a new start after a date that was moved or failed ────────────────────

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aMovedDateBeforeTheNewStartDoesNotSettleTheMonth(boolean oneSave) throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(first.plusDays(1)));

        bill.start = first.plusDays(4);
        if (!oneSave) {
            bill.save();
        }
        bill.dueDay = 15;
        bill.save();

        assertOwedOnce(bill, fifteenth);
        bill.save();
        assertOwedOnce(bill, fifteenth);

        bill.start = today;
        bill.save();
        assertThat(upcoming(bill)).containsExactly(first.plusDays(1).toString());
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aFailedDateBeforeTheNewStartDoesNotSettleTheMonth(boolean oneSave) throws Exception {
        LocalDate thirtieth = today.withDayOfMonth(30);
        Bill bill = failedOnTheTwentieth();

        bill.start = today.withDayOfMonth(25);
        if (!oneSave) {
            bill.save();
        }
        bill.dueDay = 30;
        bill.save();
        bill.save();

        assertThat(forecast(bill, YearMonth.from(today)))
                .containsExactly(thirtieth.toString());
        assertThat(notices(bill)).containsExactly(thirtieth.toString());
        assertThat(read("/api/commitments/" + bill.id).get("nextDueDate").asString())
                .isEqualTo(thirtieth.toString());

        goTo(today.withDayOfMonth(31));
        assertThat(processDue()).isEqualTo(1);
        assertThat(postedDates(bill)).containsExactly(thirtieth.toString());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void aFailedDateBeforeTheStartIsNoOpenFailureUntilTheStartComesBack(boolean moved)
            throws Exception {
        LocalDate due = today.withDayOfMonth(20);
        LocalDate thirtieth = today.withDayOfMonth(30);
        Bill bill = failedOnTheTwentieth();
        if (moved) {
            act(bill, due, "reschedule",
                    "{\"newDate\": \"%s\"}".formatted(today.withDayOfMonth(29)));
        }
        assertOpenFailures(bill, 1);

        bill.start = today.withDayOfMonth(25);
        bill.dueDay = 30;
        bill.save();

        assertOpenFailures(bill, 0);
        assertThat(forecast(bill, YearMonth.from(today)))
                .containsExactly(thirtieth.toString());

        bill.start = due;
        bill.save();

        assertOpenFailures(bill, 1);
    }

    @Test
    void aPaidDateBeforeTheNewStartStillSettlesTheMonth() throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "materialize", null);

        bill.start = first.plusDays(4);
        bill.dueDay = 15;
        bill.save();

        assertThat(upcoming(bill)).isEmpty();
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    // ── a start that goes forward and is then undone ─────────────────────────

    @ParameterizedTest
    @ValueSource(strings = {"MANUAL", "AUTOMATIC"})
    void aStartGoingBackDoesNotOweAPaidMonthOnAMovedDate(String mode) throws Exception {
        Bill bill = monthly(mode);
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(first.plusDays(1)));
        bill.start = first.plusDays(4);
        bill.dueDay = 15;
        bill.save();
        act(bill, fifteenth, "materialize", null);

        bill.start = today;
        bill.save();

        assertPaidOnlyOnce(bill, fifteenth);
    }

    @ParameterizedTest
    @ValueSource(strings = {"MANUAL", "AUTOMATIC"})
    void aStartGoingBackDoesNotOweAPaidMonthOnASkipTakenBack(String mode) throws Exception {
        Bill bill = monthly(mode);
        leaveUntouched(bill, first, Untouched.SKIP_TAKEN_BACK);
        bill.start = first.plusDays(4);
        bill.save();
        bill.dueDay = 15;
        bill.save();
        act(bill, fifteenth, "materialize", null);

        bill.start = today;
        bill.save();

        assertPaidOnlyOnce(bill, fifteenth);
    }

    @Test
    void aStartGoingBackDoesNotOweAPaidMonthOnAFailedDate() throws Exception {
        LocalDate due = today.withDayOfMonth(20);
        LocalDate thirtieth = today.withDayOfMonth(30);
        Bill bill = failedOnTheTwentieth();
        bill.start = today.withDayOfMonth(25);
        bill.dueDay = 30;
        bill.save();
        act(bill, thirtieth, "materialize", null);

        bill.start = due;
        bill.save();

        assertOpenFailures(bill, 0);
        assertThat(statusOf(bill, due)).isEqualTo("SKIPPED");
        assertNotLate(bill);
        assertThat(notices(bill)).as("notices").doesNotContain(due.toString());
        goTo(today.withDayOfMonth(31));
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill)).containsExactly(thirtieth.toString());
    }

    @ParameterizedTest
    @ValueSource(strings = {"MANUAL", "AUTOMATIC"})
    void aStartGoingBackOwesTheMonthOnceBesideADateMovedSinceTheOldStart(String mode)
            throws Exception {
        LocalDate sixteenth = fifteenth.plusDays(1);
        Bill bill = movedBeforeANewStart(mode);
        act(bill, fifteenth, "reschedule", "{\"newDate\": \"%s\"}".formatted(sixteenth));

        bill.start = today;
        bill.save();

        assertThat(upcoming(bill)).containsExactly(sixteenth.toString());
        assertThat(bills()).isEqualTo("BRL 99.90");
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(mode.equals("AUTOMATIC") ? 1 : 0);
        assertThat(postedDates(bill)).isEqualTo(
                mode.equals("AUTOMATIC") ? List.of(sixteenth.toString()) : List.of());
    }

    /** The automatic run leaves the late date failed; by hand it is a skip taken back. */
    @ParameterizedTest
    @ValueSource(strings = {"AUTOMATIC", "MANUAL"})
    void aStartGoingBackOwesTheMonthOnceBesideALateDateSinceTheOldStart(String mode)
            throws Exception {
        Bill bill = movedBeforeANewStart(mode);
        if (mode.equals("MANUAL")) {
            leaveUntouched(bill, fifteenth, Untouched.SKIP_TAKEN_BACK);
        }
        goTo(fifteenth.plusDays(1));

        bill.start = today;
        bill.save();

        assertLate(bill, fifteenth);
        assertThat(processDue()).isZero();
    }

    @Test
    void aBillTurningYearlyDoesNotSettleTheYearByOnePaidMonth() throws Exception {
        LocalDate newYear = today.withDayOfYear(1);
        Bill bill = new Bill();
        bill.start = newYear;
        bill.create();
        act(bill, newYear, "materialize", null);
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(first.plusDays(1)));
        bill.start = first.plusDays(4);
        bill.save();

        bill.cadence = "YEARLY";
        bill.start = first;
        bill.save();

        assertThat(upcoming(bill)).containsExactly(first.plusDays(1).toString());
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    @Test
    void aBillTurningYearlyStillSettlesThePaidMonth() throws Exception {
        Bill bill = movedBeforeANewStart("MANUAL");
        act(bill, fifteenth, "materialize", null);

        bill.cadence = "YEARLY";
        bill.start = first;
        bill.save();

        assertThat(upcoming(bill)).isEmpty();
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    @Test
    void aDateRemovedByTheSameChangeDoesNotSettleAMovedOne() throws Exception {
        Bill bill = movedBeforeANewStart("MANUAL");
        leaveUntouched(bill, fifteenth, Untouched.SKIP_TAKEN_BACK);

        bill.start = today;
        bill.cadence = "WEEKLY";
        bill.save();

        // The moved date, then the weekly calendar of the new start.
        assertThat(upcoming(bill)).containsExactly(first.plusDays(1).toString(),
                today.plusWeeks(1).toString(), today.plusWeeks(2).toString(),
                today.plusWeeks(3).toString(), today.plusWeeks(4).toString());
        assertThat(bills()).isEqualTo("BRL 499.50");
    }

    @Test
    void aDateTakenOffTheCalendarDoesNotSettleAMovedOne() throws Exception {
        Bill bill = movedBeforeANewStart("MANUAL");
        leaveUntouched(bill, fifteenth, Untouched.SKIP_TAKEN_BACK);

        bill.start = today;
        bill.dueDay = 1;
        bill.save();

        assertThat(upcoming(bill)).containsExactly(first.plusDays(1).toString());
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    @ParameterizedTest
    @ValueSource(strings = {"MANUAL", "AUTOMATIC"})
    void aDateLeftBehindByANewStartIsNotOwedBesideTheNewOne(String mode) throws Exception {
        LocalDate second = first.plusDays(1);
        LocalDate fifth = first.withDayOfMonth(5); // a Monday
        Bill bill = new Bill();
        bill.mode = mode;
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = fifth;
        bill.create();
        leaveUntouched(bill, fifth, Untouched.SKIP_TAKEN_BACK);
        bill.start = first.withDayOfMonth(12);
        bill.save();
        bill.cadence = "MONTHLY";
        bill.start = first;
        bill.dueDay = 2;
        bill.end = first.withDayOfMonth(3);
        bill.save();

        bill.end = null;
        bill.save();

        assertOwedOnce(bill, second);
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(mode.equals("AUTOMATIC") ? 1 : 0);
        assertThat(postedDates(bill)).isEqualTo(
                mode.equals("AUTOMATIC") ? List.of(second.toString()) : List.of());
    }

    @Test
    void aDateLeftBehindByANewStartDoesNotSettleTheMonth() throws Exception {
        LocalDate fifth = first.withDayOfMonth(5);
        Bill bill = new Bill();
        bill.dueDay = 15;
        bill.create();
        leaveUntouched(bill, fifteenth, Untouched.SKIP_TAKEN_BACK);
        bill.start = first.withDayOfMonth(20);
        bill.save();

        bill.start = today;
        bill.dueDay = 5;
        bill.end = first.withDayOfMonth(10);
        bill.save();

        assertOwedOnce(bill, fifth);
        bill.end = null;
        bill.save();
        assertOwedOnce(bill, fifth);
    }

    @Test
    void aSkipTakenBackAndLeftAfterTheEndDoesNotSettleTheMonth() throws Exception {
        LocalDate second = first.plusDays(1);
        LocalDate fifth = first.withDayOfMonth(5); // a Monday
        Bill bill = monthly("AUTOMATIC");
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = fifth;
        bill.save();
        act(bill, fifth, "skip", null);
        bill.start = first.withDayOfMonth(12);
        bill.save();
        act(bill, fifth, "unskip", null);

        bill.cadence = "MONTHLY";
        bill.start = first;
        bill.dueDay = 2;
        bill.end = first.withDayOfMonth(3);
        bill.save();
        bill.end = null;
        bill.save();

        assertOwedOnce(bill, second);
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(1);
        assertThat(postedDates(bill)).containsExactly(second.toString());
    }

    @Test
    void aBillTurningWeeklyDoesNotSettleTheNextMonthByAPaidOne() throws Exception {
        LocalDate endOfMonth = today.withDayOfMonth(31);
        Bill bill = new Bill();
        bill.dueDay = 31;
        bill.start = today.withDayOfMonth(1);
        bill.create();
        act(bill, endOfMonth, "materialize", null);
        bill.dueDay = 1;
        bill.save();
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(first.plusDays(1)));
        bill.start = first.plusDays(4);
        bill.save();

        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = first;
        bill.save();

        // The moved date, then the weekly calendar of the new start.
        assertThat(upcoming(bill)).containsExactly(first.plusDays(1).toString(),
                first.plusWeeks(1).toString(), first.plusWeeks(2).toString(),
                first.plusWeeks(3).toString(), first.plusWeeks(4).toString());
        assertThat(statusOf(bill, first)).isEqualTo("SCHEDULED");
    }

    // ── a new frequency that is then undone ──────────────────────────────────

    @Test
    void aMonthlyFrequencyUndoneKeepsAMovedWeekOwed() throws Exception {
        LocalDate eighth = first.plusWeeks(1);
        LocalDate ninth = eighth.plusDays(1);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = first;
        bill.create();
        act(bill, first, "materialize", null);
        act(bill, eighth, "reschedule", "{\"newDate\": \"%s\"}".formatted(ninth));
        bill.cadence = "MONTHLY";
        bill.start = first.withDayOfMonth(12);
        bill.dueDay = 16;
        bill.save();

        bill.cadence = "WEEKLY";
        bill.start = first;
        bill.dueDay = null;
        bill.save();

        List<String> owed = List.of(ninth.toString(), first.plusWeeks(2).toString(),
                first.plusWeeks(3).toString(), first.plusWeeks(4).toString());
        assertThat(upcoming(bill)).as("next bills").isEqualTo(owed);
        bill.save();
        assertThat(upcoming(bill)).as("next bills after a second save").isEqualTo(owed);
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(4);
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill)).containsExactly(first.toString(), ninth.toString(),
                first.plusWeeks(2).toString(), first.plusWeeks(3).toString(),
                first.plusWeeks(4).toString());
    }

    @Test
    void aYearlyFrequencyUndoneKeepsAMovedWeekOwed() throws Exception {
        LocalDate paid = today.minusDays(3);
        LocalDate moved = first.plusDays(1);
        Bill bill = new Bill();
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = paid;
        bill.create();
        act(bill, paid, "materialize", null);
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(moved));
        bill.cadence = "YEARLY";
        bill.start = first.withDayOfMonth(5);
        bill.save();

        bill.cadence = "WEEKLY";
        bill.start = paid;
        bill.save();

        assertThat(upcoming(bill)).containsExactly(moved.toString(),
                first.plusWeeks(1).toString(), first.plusWeeks(2).toString(),
                first.plusWeeks(3).toString(), first.plusWeeks(4).toString());
    }

    // ── a bill that becomes monthly owes a month once ────────────────────────

    /** {@code between} is the frequency of one more save, with a later start. */
    @ParameterizedTest
    @ValueSource(strings = {"NONE", "WEEKLY", "MONTHLY"})
    void aReleasedDateIsNotOwedBesideAMovedOneOfItsMonth(String between) throws Exception {
        LocalDate paid = today.minusDays(3);
        LocalDate moved = first.plusDays(1);
        LocalDate fifth = first.withDayOfMonth(5);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = paid;
        bill.create();
        act(bill, paid, "materialize", null);
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(moved));
        bill.cadence = "YEARLY";
        bill.start = fifth;
        bill.save();
        link(bill, fifth, entry(today));
        bill.cadence = "WEEKLY";
        bill.start = paid;
        bill.save();
        act(bill, fifth, "unlink", null);
        assertThat(statusOf(bill, fifth)).isEqualTo("FAILED");
        bill.dueDay = 1;
        if (!between.equals("NONE")) {
            bill.cadence = between;
            bill.start = first.withDayOfMonth(12);
            bill.save();
        }

        bill.cadence = "MONTHLY";
        bill.start = first;
        bill.save();

        assertOwedAndPostedOnce(bill, moved);
        assertThat(postedDates(bill)).containsExactly(paid.toString(), moved.toString());
    }

    @Test
    void twoMovedWeeksOfAMonthAreOwedOnceByAMonthlyBill() throws Exception {
        LocalDate moved = first.plusDays(1);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = first;
        bill.create();
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(moved));
        act(bill, first.plusWeeks(1), "reschedule",
                "{\"newDate\": \"%s\"}".formatted(moved.plusWeeks(1)));

        bill.cadence = "MONTHLY";
        bill.dueDay = 1;
        bill.save();

        assertOwedAndPostedOnce(bill, moved);
        assertThat(postedDates(bill)).containsExactly(moved.toString());
    }

    @Test
    void twoLateWeeksOfAMonthBothStayWhenTheBillBecomesMonthly() throws Exception {
        LocalDate eighteenth = today.minusDays(10);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = eighteenth;
        bill.create();

        bill.cadence = "MONTHLY";
        bill.dueDay = 1;
        bill.save();
        bill.save();

        assertThat(lateDates(read("/api/forecast?days=30"), bill)).containsExactly(
                eighteenth.toString(), eighteenth.plusWeeks(1).toString());
    }

    // ── a month nothing was paid in ──────────────────────────────────────────

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void aSkippedWeekOfAFormerCalendarDoesNotSettleTheMonth(boolean oneSave) throws Exception {
        Bill bill = weeklyWithAWeekOfNextMonthSkipped();

        bill.cadence = "MONTHLY";
        bill.dueDay = 10;
        if (!oneSave) {
            bill.save();
        }
        bill.dueDay = 15;
        bill.save();

        assertOwedOnce(bill, fifteenth);
        bill.save();
        assertOwedOnce(bill, fifteenth);
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill).stream().filter(this::inNextMonth))
                .containsExactly(fifteenth.toString());
    }

    @Test
    void theWeeksAnUndoneFrequencyLeftSkippedDoNotSettleTheMonth() throws Exception {
        LocalDate thirtieth = today.withDayOfMonth(30);
        Bill bill = monthlyPostedUpToLastMonthOnTheTwentyFirst();

        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.save();
        bill.cadence = "MONTHLY";
        bill.dueDay = 28;
        bill.save();
        bill.dueDay = 30;
        bill.save();

        assertThat(forecast(bill, YearMonth.from(today)))
                .containsExactly(thirtieth.toString());
        assertThat(read("/api/commitments/" + bill.id).get("nextDueDate").asString())
                .isEqualTo(thirtieth.toString());
        goTo(thirtieth);
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill).stream()
                .filter(date -> YearMonth.from(LocalDate.parse(date)).equals(YearMonth.from(today))))
                .containsExactly(thirtieth.toString());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void aMovedDateAfterTheNewEndDoesNotSettleTheMonth(boolean endFirst) throws Exception {
        LocalDate fifth = first.withDayOfMonth(5);
        Bill bill = paidUpToThisMonthWithTheNextMovedTwoDays();

        bill.end = first.withDayOfMonth(6);
        if (endFirst) {
            bill.save();
        }
        bill.dueDay = 5;
        bill.save();

        assertOwedOnce(bill, fifth);
        bill.save();
        assertOwedOnce(bill, fifth);
        bill.end = null;
        bill.save();
        assertOwedOnce(bill, fifth);
        goTo(fifth);
        assertThat(processDue()).isEqualTo(1);
        goTo(first.plusDays(29));
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill).stream().filter(this::inNextMonth))
                .containsExactly(fifth.toString());
    }

    @Test
    void aNewDueDayAfterTheEndDoesNotOweAMovedMonthTwice() throws Exception {
        LocalDate tenth = first.withDayOfMonth(10);
        LocalDate moved = tenth.plusDays(2);
        Bill bill = new Bill();
        bill.dueDay = 10;
        bill.create();
        act(bill, tenth, "reschedule", "{\"newDate\": \"%s\"}".formatted(moved));

        bill.end = first.withDayOfMonth(6);
        bill.dueDay = 20;
        bill.save();
        assertNothingOwed(bill);

        bill.end = null;
        bill.save();
        assertOwedOnce(bill, moved);
    }

    /** The app skips the new date after the end for the moved one; the person did not. */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aDateTheAppSkippedPastTheEndDoesNotSettleTheMonth(boolean endedAtOnce) throws Exception {
        LocalDate fifth = first.withDayOfMonth(5);
        Bill bill = paidUpToThisMonthWithTheNextMovedTwoDays();

        if (endedAtOnce) {
            bill.end = first.withDayOfMonth(6);
            bill.dueDay = 20;
        } else {
            bill.dueDay = 15;
        }
        bill.save();
        bill.end = first.withDayOfMonth(6);
        bill.dueDay = 5;
        bill.save();

        assertOwedOnce(bill, fifth);
        goTo(fifth);
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        bill.end = null;
        bill.save();
        assertThat(upcoming(bill)).as("next bills").isEmpty();
        assertThat(bills()).as("next month's sum").isEqualTo("BRL 99.90");
        goTo(first.plusDays(29));
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill).stream().filter(this::inNextMonth))
                .containsExactly(fifth.toString());
    }

    /** A new date born skipped is no date to pay: the moved one is not skipped beside it. */
    @Test
    void aSkippedNewDateDoesNotSkipTheMovedOneAfterTheEnd() throws Exception {
        Bill bill = paidUpToThisMonthWithTheNextMovedTwoDays();
        bill.dueDay = 8;
        bill.save();
        bill.end = first.withDayOfMonth(9);
        bill.dueDay = 5;
        bill.save();

        bill.end = null;
        bill.save();

        assertOwedOnce(bill, first.withDayOfMonth(12));
    }

    @Test
    void aMonthThePersonSkippedStaysSkippedThroughTwoNewDueDays() throws Exception {
        Bill bill = monthly("MANUAL");
        act(bill, first, "skip", null);

        bill.dueDay = 15;
        bill.save();
        bill.dueDay = 20;
        bill.save();

        assertNothingOwed(bill);
    }

    /** Automatic, paid up to this month; the first week of the next one is skipped. */
    private Bill weeklyWithAWeekOfNextMonthSkipped() throws Exception {
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = today.withDayOfMonth(3);
        bill.create();
        assertThat(processDue()).isEqualTo(4);
        act(bill, bill.start.plusWeeks(5), "skip", null);
        return bill;
    }

    /** Automatic, of day 28; today becomes the 21st. */
    private Bill monthlyPostedUpToLastMonthOnTheTwentyFirst() throws Exception {
        goTo(today.withDayOfMonth(21));
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.dueDay = 28;
        bill.start = today.minusMonths(6);
        bill.create();
        assertThat(processDue()).isEqualTo(6);
        return bill;
    }

    /** Automatic, of day 10, paid up to this month; next month's date is on the 12th. */
    private Bill paidUpToThisMonthWithTheNextMovedTwoDays() throws Exception {
        LocalDate tenth = first.withDayOfMonth(10);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.dueDay = 10;
        bill.start = tenth.minusMonths(7);
        bill.create();
        assertThat(processDue()).isEqualTo(7);
        act(bill, tenth, "reschedule", "{\"newDate\": \"%s\"}".formatted(tenth.plusDays(2)));
        return bill;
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

    /** Day 1 of next month is moved a day; then the start passes it, with due day 15. */
    private Bill movedBeforeANewStart(String mode) throws Exception {
        Bill bill = monthly(mode);
        act(bill, first, "reschedule", "{\"newDate\": \"%s\"}".formatted(first.plusDays(1)));
        bill.start = first.plusDays(4);
        bill.dueDay = 15;
        bill.save();
        return bill;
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

    /** An automatic bill of day 20 whose date of this month failed. */
    private Bill failedOnTheTwentieth() throws Exception {
        LocalDate due = today.withDayOfMonth(20);
        Bill bill = new Bill();
        bill.mode = "AUTOMATIC";
        bill.dueDay = 20;
        bill.start = due;
        bill.create();
        long entry = entry(today);
        link(bill, due, entry);
        send(delete("/api/transactions/" + entry), null, 204);
        assertThat(statusOf(bill, due)).isEqualTo("FAILED");
        return bill;
    }

    /** The count on the bill, on the list and in the warning of the dashboard. */
    private void assertOpenFailures(Bill bill, int expected) throws Exception {
        assertThat(read("/api/commitments/" + bill.id).get("failedOccurrences").asInt())
                .as("on the bill").isEqualTo(expected);
        assertThat(read("/api/commitments").get(0).get("failedOccurrences").asInt())
                .as("on the list").isEqualTo(expected);
        assertThat(read("/api/dashboard").get("futureCash").get("failedOccurrences").asInt())
                .as("on the dashboard").isEqualTo(expected);
    }

    private void leaveUntouched(Bill bill, LocalDate date, Untouched how) throws Exception {
        if (how == Untouched.SKIP_TAKEN_BACK) {
            act(bill, date, "skip", null);
            act(bill, date, "unskip", null);
        } else {
            link(bill, date, entry(today));
            act(bill, date, "unlink", null);
        }
        assertThat(statusOf(bill, date)).isEqualTo("SCHEDULED");
    }

    /** Ends the bill on day 10 of next month and gives it a new due day. */
    private void endAndChangeDueDay(Bill bill, EndSet endSet, int dueDay) throws Exception {
        bill.end = first.withDayOfMonth(10);
        if (endSet == EndSet.IN_AN_EARLIER_SAVE) {
            bill.save();
        } else if (endSet == EndSet.BY_THE_END_ACTION) {
            send(post(bill.url("/end")), "{\"endDate\": \"%s\"}".formatted(bill.end), 200);
        }
        bill.dueDay = dueDay;
        bill.save();
    }

    private void goTo(LocalDate date) {
        clock.advance(Duration.ofDays(ChronoUnit.DAYS.between(LocalDate.now(clock), date)));
    }

    /** Dates of the entries the bill's automatic run posted. */
    private List<String> postedDates(Bill bill) {
        return jdbc.queryForList(
                "select occurred_on::text from transactions where commitment_id = ? order by 1",
                String.class, bill.id);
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

    /** Next month owes only {@code date}, also after one more save, and the run posts it. */
    private void assertOwedAndPostedOnce(Bill bill, LocalDate date) throws Exception {
        assertThat(upcoming(bill)).as("next bills").containsExactly(date.toString());
        assertThat(bills()).as("next month's sum").isEqualTo("BRL 99.90");
        bill.save();
        assertThat(upcoming(bill)).as("after a second save").containsExactly(date.toString());
        goTo(first.plusDays(29));
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
    }

    /** Next month is paid on {@code paid}: nothing else is owed or posted in it. */
    private void assertPaidOnlyOnce(Bill bill, LocalDate paid) throws Exception {
        assertThat(upcoming(bill)).as("next bills").isEmpty();
        assertThat(bills()).as("next month's sum").isEqualTo("BRL 99.90");
        goTo(first.plusDays(29));
        assertThat(processDue()).isZero();
        assertThat(postedDates(bill)).containsExactly(paid.toString());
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
        return forecast(bill, YearMonth.from(first));
    }

    private List<String> forecast(Bill bill, YearMonth month) throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode event : read("/api/forecast?days=30").get("events")) {
            if (of(event, bill) && YearMonth.from(
                    LocalDate.parse(event.get("dueDate").asString())).equals(month)) {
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
