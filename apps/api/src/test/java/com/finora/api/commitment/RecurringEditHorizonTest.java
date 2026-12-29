package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.reset;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.MutableClock;
import java.math.BigDecimal;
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
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Changing a recurring bill never makes the app post the past on its own, never
 * loses what was still to be posted and never posts a paid period again. Each
 * test sets the day it happens on.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class RecurringEditHorizonTest extends AbstractIntegrationTest {

    private static final String OWED_MESSAGE = "Venceu antes da alteração e ainda não tinha sido "
            + "lançada. Lance ou pule esta ocorrência.";

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock editHorizonTestClock() {
            return new MutableClock(Instant.parse("2027-01-29T12:00:00Z"));
        }
    }

    private enum OtherEdit { AMOUNT, ACCOUNT, EARLIER_END }

    @MockitoSpyBean
    private MutableClock clock;

    @Autowired
    private CommitmentService service;

    @Autowired
    private CommitmentRepository commitments;

    private TestUser user;
    private Long expense;
    private long accountId;
    private long cardId;

    @BeforeEach
    void setUp() throws Exception {
        setToday("2027-01-29");
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = account("Conta");
        cardId = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": 10, "dueDay": 17}
                """);
    }

    // ── the four changes that move the horizon ───────────────────────────────

    @ParameterizedTest
    @ValueSource(strings = {"2027-01-01", "2027-01-29", "2027-01-31", "2027-02-28"})
    void aNewDueDayPostsNoPastMonthAgain(String day) throws Exception {
        setToday(day);
        Bill bill = postedForAYear(new Bill());

        bill.dueDay = 10;
        assertNothingNewIsPosted(bill::save);
    }

    @Test
    void aNewDueDayBuysNothingAgainOnTheCard() throws Exception {
        Bill bill = new Bill();
        bill.card = true;
        postedForAYear(bill);
        int bought = purchases().size();
        assertThat(bought).isGreaterThanOrEqualTo(12);

        bill.dueDay = 10;
        bill.save();

        assertThat(processDue()).isZero();
        assertThat(processDue()).isZero();
        assertThat(purchases()).hasSize(bought);
    }

    @Test
    void aManualBillMadeAutomaticPostsNothingOfItsPast() throws Exception {
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.create();

        bill.mode = "AUTOMATIC";
        assertNothingNewIsPosted(bill::save);
    }

    @Test
    void whatIsDueTheDayABillTurnsAutomaticStaysWithThePerson() throws Exception {
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.dueDay = 29;
        bill.create();

        bill.mode = "AUTOMATIC";
        bill.save();

        assertThat(processDue()).isZero();
        setToday("2027-02-28");
        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).containsExactly("2027-02-28");
    }

    @Test
    void aResumedBillPostsNoPausedMonth() throws Exception {
        Bill bill = pausedForAYear();

        assertNothingNewIsPosted(() -> send(post(bill.url("/resume")), null, 200));
    }

    @Test
    void aBillResumedByAnEditPostsNoPausedMonth() throws Exception {
        Bill bill = pausedForAYear();

        bill.active = true;
        assertNothingNewIsPosted(bill::save);
    }

    @Test
    void removingTheEndOfAnEndedBillPostsNoMonthAfterTheOldEnd() throws Exception {
        Bill bill = endedAYearAgo();

        bill.end = null;
        assertNothingNewIsPosted(bill::save);
    }

    @Test
    void movingTheEndOfAnEndedBillLaterPostsNoMonthInBetween() throws Exception {
        Bill bill = endedAYearAgo();

        assertNothingNewIsPosted(() -> bill.end("2026-12-31"));
    }

    // ── the future still runs ────────────────────────────────────────────────

    @Test
    void theNextDateOfTheNewDayIsPostedOnceWhenItComes() throws Exception {
        setToday("2027-01-07");
        Bill bill = postedForAYear(new Bill());
        List<String> before = entryDates();
        bill.dueDay = 10;
        bill.save();

        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();

        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-10");
    }

    // ── a month already paid ─────────────────────────────────────────────────

    @ParameterizedTest
    @CsvSource({
        "2027-01-29, 10, 2027-01-10, 2027-02-10",
        "2027-01-29, 30, 2027-01-30, 2027-02-28",
        "2027-02-10, 31, 2027-02-28, 2027-03-31",
    })
    void aMonthAlreadyPaidIsNeitherLateNorPostedAgain(String day, int newDay, String skipped,
                                                      String next) throws Exception {
        setToday(day);
        Bill bill = postedForAYear(new Bill());
        List<String> before = entryDates();

        bill.dueDay = newDay;
        bill.save();

        assertThat(statusOf(bill, skipped)).isEqualTo("SKIPPED");
        assertThat(overdue(bill)).isEmpty();
        assertThat(forecastDates(bill)).noneMatch(date -> date.startsWith(skipped.substring(0, 7)));
        setToday(skipped);
        assertThat(processDue()).isZero();
        setToday(next);
        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).hasSize(before.size() + 1).contains(next);
    }

    @Test
    void aDayNotYetPaidStaysWithThePersonWhenItIsMovedIntoThePast() throws Exception {
        Bill bill = new Bill();
        bill.dueDay = 30;
        postedForAYear(bill);
        List<String> before = entryDates();

        bill.dueDay = 5;
        assertNothingNewIsPosted(bill::save);

        assertThat(overdue(bill)).containsExactly("2027-01-05");
        setToday("2027-01-30");
        assertThat(processDue()).isZero();
        setToday("2027-02-05");
        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-05");
    }

    @Test
    void aWeekAlreadyPaidIsNotPostedAgainOnItsNewWeekday() throws Exception {
        setToday("2027-01-28");
        Bill bill = new Bill();
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = date("2026-11-02"); // a Monday
        bill.create();
        processDue();
        List<String> before = entryDates();
        assertThat(before).contains("2027-01-25");

        bill.start = date("2026-11-06"); // the Friday of that week
        assertNothingNewIsPosted(bill::save);

        assertThat(statusOf(bill, "2027-01-29")).isEqualTo("SKIPPED");
        assertThat(overdue(bill)).isEmpty();
        setToday("2027-01-29");
        assertThat(processDue()).isZero();
        setToday("2027-02-05");
        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-05");
    }

    @Test
    void aYearAlreadyPaidIsNotLateOnItsNewDate() throws Exception {
        Bill bill = new Bill();
        bill.cadence = "YEARLY";
        bill.dueDay = null;
        bill.start = date("2026-01-10");
        bill.create();
        processDue();

        bill.start = date("2026-01-20");
        assertNothingNewIsPosted(bill::save);

        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("SKIPPED");
        assertThat(overdue(bill)).isEmpty();
        setToday("2028-01-20");
        assertThat(processDue()).isEqualTo(1);
    }

    @Test
    void aNewCadenceLeavesNoPastDateToPay() throws Exception {
        Bill bill = postedForAYear(new Bill());
        List<String> before = entryDates();

        bill.cadence = "WEEKLY"; // anchored on 2026-01-05, a Monday
        assertNothingNewIsPosted(bill::save);

        for (String monday : List.of("2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25")) {
            assertThat(statusOf(bill, monday)).as(monday).isEqualTo("SKIPPED");
        }
        assertThat(overdue(bill)).isEmpty();
        setToday("2027-02-01");
        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-01");
    }

    // ── what was still to be posted ──────────────────────────────────────────

    @Test
    void anOccurrenceStillToBePostedWaitsForThePersonAfterTheDayChanges() throws Exception {
        Bill bill = appClosedSinceDecember();
        List<String> before = entryDates();

        bill.dueDay = 25;
        JsonNode saved = bill.save();

        assertThat(saved.get("failedOccurrences").asInt()).isEqualTo(1);
        JsonNode owed = rowOf(bill, "2027-01-20");
        assertThat(owed.get("status").asString()).isEqualTo("FAILED");
        assertThat(owed.get("failureMessage").asString()).isEqualTo(OWED_MESSAGE);
        assertThat(statusOf(bill, "2027-01-25")).isEqualTo("SKIPPED");
        assertThat(processDue()).isZero();
        assertThat(entryDates()).isEqualTo(before);

        send(post(bill.url("/occurrences/2027-01-20/retry")), null, 200);
        send(post(bill.url("/occurrences/2027-01-20/retry")), null, 422);

        assertThat(processDue()).isZero();
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-01-20");
    }

    @Test
    void changingTheDayAndBackKeepsTheOwedOccurrenceOnce() throws Exception {
        Bill bill = appClosedSinceDecember();

        for (int day : new int[] {25, 25, 20, 25, 20}) {
            bill.dueDay = day;
            assertNothingNewIsPosted(bill::save);
        }

        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("FAILED");
        assertThat(read("/api/commitments/" + bill.id).get("failedOccurrences").asInt())
                .isEqualTo(1);
    }

    @Test
    void anOwedOccurrenceIsKeptWhenTheSameSavePausesTheBill() throws Exception {
        Bill bill = appClosedSinceDecember();

        bill.dueDay = 25;
        bill.active = false;
        bill.save();

        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("FAILED");
    }

    @Test
    void anOwedOccurrenceIsKeptWhenAnEndedBillIsExtended() throws Exception {
        Bill bill = new Bill();
        bill.dueDay = 20;
        bill.start = date("2026-09-20");
        bill.end = date("2026-12-31");
        setToday("2026-11-21");
        bill.create();
        processDue();
        setToday("2027-01-29");

        bill.end = null;
        assertNothingNewIsPosted(bill::save);

        assertThat(statusOf(bill, "2026-12-20")).isEqualTo("FAILED");
        assertThat(rowOf(bill, "2027-01-20")).isNull();
    }

    @Test
    void anOwedOccurrenceTheUserHadMovedKeepsWaitingOnItsNewDay() throws Exception {
        Bill past = appClosedSinceDecember();
        send(post(past.url("/occurrences/2027-01-20/reschedule")),
                "{\"newDate\": \"2027-01-28\"}", 200);
        Bill ahead = appClosedSinceDecember();
        send(post(ahead.url("/occurrences/2027-01-20/reschedule")),
                "{\"newDate\": \"2027-02-02\"}", 200);
        setToday("2027-01-29");

        past.dueDay = 25;
        past.save();
        ahead.dueDay = 25;
        ahead.save();

        assertThat(statusOf(past, "2027-01-20")).isEqualTo("FAILED");
        assertThat(statusOf(ahead, "2027-01-20")).isEqualTo("SCHEDULED");
        assertThat(statusOf(ahead, "2027-01-25")).isEqualTo("SKIPPED");
        setToday("2027-02-02");
        assertThat(processDue()).isZero();
    }

    // ── edits that leave the horizon where it was ────────────────────────────

    @ParameterizedTest
    @EnumSource(OtherEdit.class)
    void anyOtherEditStillLetsTheRunPostWhatIsOwed(OtherEdit edit) throws Exception {
        Bill bill = appClosedSinceDecember();
        List<String> before = entryDates();

        switch (edit) {
            case AMOUNT -> bill.amount = "12.00";
            case ACCOUNT -> bill.account = account("Outra");
            case EARLIER_END -> bill.end = date("2027-01-28");
        }
        bill.save();

        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-01-20");
    }

    // ── two changes in one save ──────────────────────────────────────────────

    @Test
    void aNewDayAndTurningAutomaticPostNothingUntilTomorrow() throws Exception {
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.create();

        bill.mode = "AUTOMATIC";
        bill.dueDay = 29;
        assertNothingNewIsPosted(bill::save);

        setToday("2027-02-28");
        assertThat(processDue()).isEqualTo(1);
    }

    @Test
    void aPaidMonthStaysPaidWhenTheDayChangesAndTheBillEndsInTheSameSave() throws Exception {
        setToday("2027-01-08");
        Bill bill = postedForAYear(new Bill());

        bill.dueDay = 10;
        bill.end = date("2027-01-07");
        assertNothingNewIsPosted(bill::save);
        bill.end = null;
        assertNothingNewIsPosted(bill::save);

        setToday("2027-01-10");
        assertThat(processDue()).isZero();
        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
    }

    @Test
    void aPaidMonthStaysPaidWhenTheDayChangesAndTheBillPausesInTheSameSave() throws Exception {
        setToday("2027-01-07");
        Bill bill = postedForAYear(new Bill());

        bill.dueDay = 10;
        bill.active = false;
        bill.save();
        setToday("2027-01-08");
        send(post(bill.url("/resume")), null, 200);

        setToday("2027-01-10");
        assertThat(processDue()).isZero();
        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
    }

    // ── a period already dealt with ahead of time ────────────────────────────

    private enum Ahead { POSTED, MOVED, SKIPPED }

    @ParameterizedTest
    @EnumSource(Ahead.class)
    void aMonthDealtWithAheadIsNotPostedAgainOnItsNewDay(Ahead ahead) throws Exception {
        setToday("2026-12-29");
        Bill bill = postedForAYear(new Bill());
        dealWith(bill, "2027-01-05", ahead, "2027-01-20");

        bill.dueDay = 10;
        bill.save();

        assertThat(statusOf(bill, "2027-01-10")).isEqualTo("SKIPPED");
        setToday("2027-01-10");
        assertThat(processDue()).isZero();
        setToday("2027-01-20");
        assertThat(processDue()).isEqualTo(ahead == Ahead.MOVED ? 1 : 0);
        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
    }

    @ParameterizedTest
    @EnumSource(Ahead.class)
    void aWeekDealtWithAheadIsNotPostedAgainOnItsNewWeekday(Ahead ahead) throws Exception {
        setToday("2026-12-29");
        Bill bill = weekly("2026-11-02"); // a Monday
        processDue();
        dealWith(bill, "2027-01-04", ahead, "2027-01-12");

        bill.start = date("2026-11-06"); // the Friday of that week
        bill.save();

        assertThat(statusOf(bill, "2027-01-08")).isEqualTo("SKIPPED");
        setToday("2027-01-08");
        assertThat(processDue()).isZero();
        setToday("2027-01-12");
        assertThat(processDue()).isEqualTo(ahead == Ahead.MOVED ? 1 : 0);
        setToday("2027-01-15");
        assertThat(processDue()).isEqualTo(1);
    }

    // ── nothing is owed outside the period the bill still has ────────────────

    @ParameterizedTest
    @CsvSource({
        "MONTHLY, 2026-01-20, 2026-12-01, ''",
        "MONTHLY, 2026-01-20, 2026-11-01, 2026-11-20",
        "WEEKLY, 2026-09-07, 2026-12-14, ''",
        "WEEKLY, 2026-09-07, 2026-11-30, 2026-11-30 2026-12-07",
    })
    void aCorrectedStartOwesNothingBeforeIt(String cadence, String start, String corrected,
                                            String owed) throws Exception {
        setToday("2026-12-10");
        Bill bill = new Bill();
        bill.cadence = cadence;
        bill.dueDay = cadence.equals("MONTHLY") ? 20 : null;
        bill.start = date(start);
        bill.create();

        bill.start = date(corrected);
        JsonNode saved = bill.save();

        List<String> expected = owed.isEmpty() ? List.of() : List.of(owed.split(" "));
        assertThat(failedDates(bill)).isEqualTo(expected);
        assertThat(saved.get("failedOccurrences").asInt()).isEqualTo(expected.size());
        assertThat(processDue()).isZero();
    }

    @ParameterizedTest
    @CsvSource({
        "false, 2026-12-31, 2026-12-20",
        "true, 2026-12-31, 2026-12-20",
        "false, 2026-11-30, ''",
    })
    void aNewEarlierEndOwesNothingAfterIt(boolean pause, String end, String owed)
            throws Exception {
        Bill bill = appClosedSinceNovember();

        if (pause) {
            bill.active = false;
        } else {
            bill.dueDay = 25;
        }
        bill.end = date(end);
        bill.save();

        assertThat(failedDates(bill))
                .isEqualTo(owed.isEmpty() ? List.of() : List.of(owed));
        assertThat(rowOf(bill, "2027-01-20")).isNull();
    }

    // ── a new cadence on a bill with no history ──────────────────────────────

    @ParameterizedTest
    @CsvSource({
        "MANUAL, MONTHLY, 2026-01-05, 5, false",
        "MANUAL, WEEKLY, 2026-01-05, 5, false",
        "AUTOMATIC, MONTHLY, 2027-01-20, 30, false",
        "MANUAL, MONTHLY, 2026-01-05, 5, true",
    })
    void aNewCadenceOnABillWithoutHistoryLeavesNoRow(String mode, String cadence, String start,
                                                     int day, boolean unskipped)
            throws Exception {
        Bill bill = new Bill();
        bill.mode = mode;
        bill.cadence = cadence;
        bill.dueDay = day;
        bill.start = date(start);
        bill.create();
        if (unskipped) {
            // An untouched row, which the new schedule does not produce.
            send(post(bill.url("/occurrences/2027-01-05/skip")), null, 200);
            send(post(bill.url("/occurrences/2027-01-05/unskip")), null, 200);
        }

        bill.cadence = cadence.equals("MONTHLY") ? "WEEKLY" : "MONTHLY";
        bill.save();

        assertThat(read(bill.url("/occurrences/history")).get("content")).isEmpty();
        assertThat(processDue()).isZero();
        send(delete("/api/commitments/" + bill.id), null, 204);
    }

    // ── a month already paid, when the bill becomes monthly ──────────────────

    private enum ThisMonth { POSTED, REVERSED, MOVED, OWED }

    @ParameterizedTest
    @EnumSource(ThisMonth.class)
    void aMonthlyBillBackFromWeeklyDoesNotPostThisMonthAgain(ThisMonth january)
            throws Exception {
        Bill bill = postedUpToDecember();
        setToday("2027-01-08");
        switch (january) {
            case POSTED -> processDue();
            case REVERSED -> {
                processDue();
                send(post(bill.url("/occurrences/2027-01-05/reverse")), null, 200);
            }
            case MOVED -> dealWith(bill, "2027-01-05", Ahead.MOVED, "2027-01-20");
            case OWED -> { /* January came due with the app closed */ }
        }

        weeklyAndBackToDayTen(bill);

        assertThat(statusOf(bill, "2027-01-10")).isEqualTo("SKIPPED");
        setToday("2027-01-10");
        assertThat(processDue()).isZero();
        // A moved one, now behind the horizon, is the person's to post.
        setToday("2027-01-20");
        assertThat(processDue()).isZero();
        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
    }

    @ParameterizedTest
    @EnumSource(value = Ahead.class, names = {"POSTED", "MOVED"})
    void aMonthlyBillBackFromWeeklyDoesNotPostALaterMonthAgain(Ahead february) throws Exception {
        Bill bill = postedUpToDecember();
        setToday("2027-01-08");
        processDue();
        dealWith(bill, "2027-02-05", february, "2027-02-20");

        weeklyAndBackToDayTen(bill);

        assertThat(statusOf(bill, "2027-02-10")).isEqualTo("SKIPPED");
        setToday("2027-02-10");
        assertThat(processDue()).isZero();
        setToday("2027-02-20");
        assertThat(processDue()).isEqualTo(february == Ahead.MOVED ? 1 : 0);
        setToday("2027-03-10");
        assertThat(processDue()).isEqualTo(1);
    }

    @Test
    void aWeeklyBillMadeMonthlyDoesNotPostAMonthWithAPaidWeek() throws Exception {
        setToday("2027-01-08");
        Bill bill = weekly("2026-11-02");
        processDue();

        bill.cadence = "MONTHLY";
        bill.dueDay = 10;
        bill.save();

        setToday("2027-01-10");
        assertThat(processDue()).isZero();
        setToday("2027-02-10");
        assertThat(processDue()).isEqualTo(1);
    }

    @Test
    void aSkippedOccurrenceDoesNotMakeTheNewMonthlyDatePaid() throws Exception {
        Bill bill = postedUpToDecember();
        setToday("2027-01-02");
        send(post(bill.url("/occurrences/2027-01-05/skip")), null, 200);

        weeklyAndBackToDayTen(bill);

        setToday("2027-01-10");
        assertThat(processDue()).isEqualTo(1);
    }

    // ── a skip taken back before the change ──────────────────────────────────

    @Test
    void aWeekSkippedAndBroughtBackIsNotPostedInAMonthAlreadyPaid() throws Exception {
        Bill bill = weeklyMadeMonthlyAfterBringingBackTheEleventh();
        List<String> before = entryDates();

        setToday("2027-01-11");
        assertThat(processDue()).isZero();
        assertThat(statusOf(bill, "2027-01-11")).isEqualTo("SKIPPED");
        setToday("2027-02-11");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-11");
    }

    @Test
    void aDateBroughtBackIsSkippedAgainByANewStartInTheSameCadence() throws Exception {
        Bill bill = postedUpToDecember();
        setToday("2027-01-08");
        assertThat(processDue()).isEqualTo(1);
        bill.dueDay = 20;
        bill.save();
        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("SKIPPED");
        send(post(bill.url("/occurrences/2027-01-20/unskip")), null, 200);
        List<String> before = entryDates();

        bill.start = date("2026-01-06");
        bill.save();

        setToday("2027-01-20");
        assertThat(processDue()).isZero();
        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("SKIPPED");
        setToday("2027-02-20");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-02-20");
    }

    @Test
    void aDateBroughtBackAfterTheChangeIsPostedOnceOnItsDay() throws Exception {
        Bill bill = weeklyMadeMonthlyAfterBringingBackTheEleventh();
        List<String> before = entryDates();

        send(post(bill.url("/occurrences/2027-01-11/unskip")), null, 200);

        setToday("2027-01-11");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-01-11");
    }

    @Test
    void aLateDateBroughtBackStaysLateAfterTheChange() throws Exception {
        setToday("2027-01-08");
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = date("2026-11-02");
        bill.create();
        skipAndBringBack(bill, "2027-01-11");
        setToday("2027-01-15");

        bill.cadence = "MONTHLY";
        bill.dueDay = 11;
        bill.save();

        assertThat(statusOf(bill, "2027-01-11")).isEqualTo("SCHEDULED");
        assertThat(overdue(bill)).contains("2027-01-11");
    }

    @Test
    void aYearAlreadyPaidIsPostedAgainOnANewDateStillAhead() throws Exception {
        Bill bill = new Bill();
        bill.cadence = "YEARLY";
        bill.dueDay = null;
        bill.start = date("2026-01-10");
        bill.create();
        assertThat(processDue()).isEqualTo(2);
        List<String> before = entryDates();
        assertThat(before).contains("2027-01-10");

        bill.start = date("2026-03-10");
        bill.save();

        setToday("2027-03-10");
        assertThat(processDue()).isEqualTo(1);
        assertThat(processDue()).isZero();
        assertThat(entryDates()).hasSize(before.size() + 1).contains("2027-03-10");
    }

    // ── a bill that stops running by itself ──────────────────────────────────

    private enum Stop { PAUSE_ACTION, PAUSE_EDIT, MANUAL }

    @ParameterizedTest
    @CsvSource({
        "PAUSE_ACTION, MONTHLY",
        "PAUSE_EDIT, MONTHLY",
        "MANUAL, MONTHLY",
        "PAUSE_ACTION, WEEKLY",
        "MANUAL, WEEKLY",
    })
    void whatWasOwedWhenABillStopsRunningWaitsForThePerson(Stop stop, String cadence)
            throws Exception {
        Bill bill;
        List<String> owed;
        if (cadence.equals("WEEKLY")) {
            setToday("2027-01-12");
            bill = weekly("2026-11-02");
            processDue();
            setToday("2027-01-29");
            owed = List.of("2027-01-18", "2027-01-25");
        } else {
            bill = appClosedSinceNovember();
            owed = List.of("2026-12-20", "2027-01-20");
        }
        List<String> before = entryDates();

        switch (stop) {
            case PAUSE_ACTION -> send(post(bill.url("/pause")), null, 200);
            case PAUSE_EDIT -> {
                bill.active = false;
                bill.save();
            }
            case MANUAL -> {
                bill.mode = "MANUAL";
                bill.save();
            }
        }

        assertThat(failedDates(bill)).isEqualTo(owed);
        assertThat(rowOf(bill, owed.get(0)).get("failureMessage").asString())
                .isEqualTo(OWED_MESSAGE);
        assertThat(commitments.findById(bill.id).orElseThrow().getAutomationFrom()).isNull();
        assertThat(read(bill.url("/occurrences/history?size=100")).get("content"))
                .noneMatch(row -> row.get("status").asString().equals("SKIPPED"));

        switch (stop) {
            case PAUSE_ACTION -> send(post(bill.url("/resume")), null, 200);
            case PAUSE_EDIT -> {
                bill.active = true;
                bill.save();
            }
            case MANUAL -> {
                bill.mode = "AUTOMATIC";
                bill.save();
            }
        }
        assertThat(processDue()).isZero();
        assertThat(entryDates()).isEqualTo(before);
    }

    // ── the limits of what a change records ──────────────────────────────────

    @Test
    void theHorizonNeverGoesBackOnTheSameDay() throws Exception {
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.dueDay = 29;
        bill.create();
        bill.mode = "AUTOMATIC";
        bill.save();

        bill.dueDay = 28;
        bill.save();
        bill.dueDay = 29;
        bill.save();

        assertThat(processDue()).isZero();
    }

    @Test
    void aPastOccurrenceBehindTheHorizonIsNotCalledOwed() throws Exception {
        Bill bill = new Bill();
        bill.mode = "MANUAL";
        bill.dueDay = 10;
        bill.create();
        bill.mode = "AUTOMATIC";
        bill.save();
        send(post(bill.url("/occurrences/2027-01-10/skip")), null, 200);
        send(post(bill.url("/occurrences/2027-01-10/unskip")), null, 200);

        bill.dueDay = 15;
        bill.save();

        assertThat(failedDates(bill)).isEmpty();
    }

    @Test
    void anOccurrencePastTheOldEndIsNotCalledOwed() throws Exception {
        setToday("2027-01-15");
        Bill bill = new Bill();
        bill.dueDay = 20;
        bill.start = date("2026-09-20");
        bill.create();
        processDue();
        send(post(bill.url("/occurrences/2027-01-20/reschedule")),
                "{\"newDate\": \"2027-01-22\"}", 200);
        bill.end("2027-01-10");
        setToday("2027-01-29");

        bill.end = null;
        bill.save();

        assertThat(statusOf(bill, "2027-01-20")).isEqualTo("SCHEDULED");
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void noDateOlderThanThirtyDaysIsSkipped(boolean newCadence) throws Exception {
        Bill bill = postedForAYear(new Bill());

        if (newCadence) {
            bill.cadence = "WEEKLY";
        } else {
            bill.dueDay = 10;
        }
        bill.save();

        for (JsonNode row : read(bill.url("/occurrences/history?size=100")).get("content")) {
            if (row.get("status").asString().equals("SKIPPED")) {
                assertThat(date(row.get("scheduledDate").asString()))
                        .isAfterOrEqualTo(date("2026-12-30"));
            }
        }
    }

    /** "Today" is read once: midnight during a save loses no date. */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aSaveOverMidnightKeepsTheDateOfTheDayThatEnds(boolean resume) throws Exception {
        setToday("2026-12-30");
        Bill bill = new Bill();
        bill.dueDay = 29;
        bill.start = date("2026-09-29");
        bill.create();
        processDue();
        if (resume) {
            send(post(bill.url("/pause")), null, 200);
        }
        setToday("2027-01-29");
        actAs(user);
        doReturn(Instant.parse("2027-01-29T23:59:59Z"), Instant.parse("2027-01-30T00:00:01Z"))
                .when(clock).instant();

        if (resume) {
            service.resume(bill.id);
        } else {
            service.update(bill.id, new CommitmentDtos.CommitmentRequest("Conta fixa",
                    new BigDecimal("10.00"), expense, CommitmentCadence.MONTHLY, 29,
                    date("2026-09-28"), null, null, null, ExecutionMode.AUTOMATIC,
                    RecurrenceTarget.ACCOUNT_TRANSACTION, accountId, null, null, null));
        }
        reset(clock);
        setToday("2027-01-30");

        assertThat(processDue()).isEqualTo(1);
        assertThat(entryDates()).contains("2027-01-29");
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private Bill weekly(String start) throws Exception {
        Bill bill = new Bill();
        bill.cadence = "WEEKLY";
        bill.dueDay = null;
        bill.start = date(start);
        return bill.create();
    }

    /** What the person does with an occurrence still to come. */
    private void dealWith(Bill bill, String scheduled, Ahead action, String movedTo)
            throws Exception {
        String url = bill.url("/occurrences/" + scheduled);
        switch (action) {
            case POSTED -> send(post(url + "/materialize"), null, 200);
            case SKIPPED -> send(post(url + "/skip"), null, 200);
            case MOVED -> send(post(url + "/reschedule"),
                    "{\"newDate\": \"%s\"}".formatted(movedTo), 200);
        }
    }

    private void skipAndBringBack(Bill bill, String scheduled) throws Exception {
        send(post(bill.url("/occurrences/" + scheduled + "/skip")), null, 200);
        send(post(bill.url("/occurrences/" + scheduled + "/unskip")), null, 200);
    }

    /** Mondays, paid up to 4 January; on the 8th it becomes monthly on day 11. */
    private Bill weeklyMadeMonthlyAfterBringingBackTheEleventh() throws Exception {
        setToday("2027-01-08");
        Bill bill = weekly("2026-11-02");
        processDue();
        assertThat(entryDates()).contains("2027-01-04");
        skipAndBringBack(bill, "2027-01-11");

        bill.cadence = "MONTHLY";
        bill.dueDay = 11;
        bill.save();
        return bill;
    }

    private void weeklyAndBackToDayTen(Bill bill) throws Exception {
        bill.cadence = "WEEKLY";
        bill.save();
        bill.cadence = "MONTHLY";
        bill.dueDay = 10;
        bill.save();
    }

    private Bill postedUpToDecember() throws Exception {
        setToday("2026-12-06");
        Bill bill = new Bill().create();
        processDue();
        return bill;
    }

    /** Day 20, posted up to November; December's and January's came due unposted. */
    private Bill appClosedSinceNovember() throws Exception {
        setToday("2026-11-21");
        Bill bill = new Bill();
        bill.dueDay = 20;
        bill.start = date("2026-09-20");
        bill.create();
        processDue();
        setToday("2027-01-29");
        return bill;
    }

    private List<String> failedDates(Bill bill) throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode row : read(bill.url("/occurrences/history?size=100")).get("content")) {
            if (row.get("status").asString().equals("FAILED")) {
                dates.add(row.get("scheduledDate").asString());
            }
        }
        return dates.stream().sorted().toList();
    }

    /** A monthly automatic bill of day 5 that started a year ago, on the account. */
    private final class Bill {
        private long id;
        private String cadence = "MONTHLY";
        private Integer dueDay = 5;
        private LocalDate start = date("2026-01-05");
        private LocalDate end;
        private String mode = "AUTOMATIC";
        private Boolean active;
        private String amount = "10.00";
        private long account = accountId;
        private boolean card;

        private Bill create() throws Exception {
            id = RecurringEditHorizonTest.this.create("/api/commitments", json());
            return this;
        }

        private JsonNode save() throws Exception {
            return send(put("/api/commitments/" + id), json(), 200);
        }

        private JsonNode end(String endDate) throws Exception {
            return send(post(url("/end")), "{\"endDate\": \"%s\"}".formatted(endDate), 200);
        }

        private String url(String path) {
            return "/api/commitments/" + id + path;
        }

        private String json() {
            String target = card
                    ? "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + cardId
                    : "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + account;
            return """
                    {"description": "Conta fixa", "amount": %s, "categoryId": %d,
                     "cadence": "%s", "dueDay": %s, "startDate": "%s", "endDate": %s,
                     "active": %s, "executionMode": "%s", %s}
                    """.formatted(amount, expense, cadence, dueDay, start,
                    end == null ? null : "\"" + end + "\"", active, mode, target);
        }
    }

    /** No run after the change posts anything, and the money stays where it was. */
    private void assertNothingNewIsPosted(ThrowingSupplier change) throws Exception {
        List<String> entries = entryDates();
        BigDecimal balance = balance();

        change.get();

        assertThat(processDue()).isZero();
        assertThat(processDue()).isZero();
        assertThat(entryDates()).isEqualTo(entries);
        assertThat(balance()).isEqualByComparingTo(balance);
    }

    private interface ThrowingSupplier {
        Object get() throws Exception;
    }

    private Bill postedForAYear(Bill bill) throws Exception {
        bill.create();
        assertThat(processDue()).isGreaterThanOrEqualTo(12);
        return bill;
    }

    private Bill pausedForAYear() throws Exception {
        setToday("2026-03-01");
        Bill bill = new Bill().create();
        assertThat(processDue()).isEqualTo(2);
        send(post(bill.url("/pause")), null, 200);
        setToday("2027-03-01");
        return bill;
    }

    private Bill endedAYearAgo() throws Exception {
        setToday("2025-12-31");
        Bill bill = new Bill();
        bill.start = date("2025-01-05");
        postedForAYear(bill);
        bill.end("2025-12-31");
        bill.end = date("2025-12-31");
        setToday("2027-01-29");
        return bill;
    }

    /** Day 20, posted up to December; January's came due with the app closed. */
    private Bill appClosedSinceDecember() throws Exception {
        setToday("2026-12-21");
        Bill bill = new Bill();
        bill.dueDay = 20;
        bill.start = date("2026-09-20");
        bill.create();
        processDue();
        setToday("2027-01-29");
        return bill;
    }

    private static LocalDate date(String day) {
        return LocalDate.parse(day);
    }

    private void setToday(String day) {
        clock.advance(Duration.ofDays(ChronoUnit.DAYS.between(LocalDate.now(clock), date(day))));
    }

    private long account(String name) throws Exception {
        return create("/api/accounts",
                "{\"name\": \"%s\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}"
                        .formatted(name));
    }

    private BigDecimal balance() throws Exception {
        return read("/api/accounts/" + accountId).get("currentBalance").decimalValue();
    }

    private int processDue() throws Exception {
        return send(post("/api/commitments/process-due"), null, 200).get("materialized").asInt();
    }

    private List<String> entryDates() throws Exception {
        List<String> dates = new ArrayList<>();
        read("/api/transactions?size=100").get("content")
                .forEach(entry -> dates.add(entry.get("date").asString()));
        return dates.stream().sorted().toList();
    }

    private JsonNode purchases() throws Exception {
        return read("/api/credit-cards/%d/purchases?size=100".formatted(cardId)).get("content");
    }

    private JsonNode rowOf(Bill bill, String scheduled) throws Exception {
        for (JsonNode row : read(bill.url("/occurrences/history?size=100")).get("content")) {
            if (row.get("scheduledDate").asString().equals(scheduled)) {
                return row;
            }
        }
        return null;
    }

    private String statusOf(Bill bill, String scheduled) throws Exception {
        JsonNode row = rowOf(bill, scheduled);
        return row == null ? null : row.get("status").asString();
    }

    /** Scheduled dates the due events report as not executed. */
    private List<String> overdue(Bill bill) throws Exception {
        LocalDate today = LocalDate.now(clock);
        List<String> dates = new ArrayList<>();
        String url = "/api/events/due?from=%s&to=%s"
                .formatted(today.minusDays(30), today.plusDays(30));
        String prefix = "COMMITMENT:%d:".formatted(bill.id);
        for (JsonNode event : read(url).get("events")) {
            if (event.get("type").asString().equals("RECURRING_OVERDUE")
                    && event.get("sourceKey").asString().startsWith(prefix)) {
                dates.add(event.get("sourceKey").asString().substring(prefix.length()));
            }
        }
        return dates;
    }

    private List<String> forecastDates(Bill bill) throws Exception {
        List<String> dates = new ArrayList<>();
        for (JsonNode event : read("/api/forecast?days=60").get("events")) {
            JsonNode commitment = event.get("commitmentId");
            if (commitment != null && !commitment.isNull() && commitment.asLong() == bill.id) {
                dates.add(event.get("scheduledDate").asString());
            }
        }
        return dates;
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
