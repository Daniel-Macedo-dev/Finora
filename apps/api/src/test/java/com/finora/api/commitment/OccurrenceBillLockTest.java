package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.occurrence.OccurrenceDtos.LinkRequest;
import com.finora.api.commitment.occurrence.OccurrenceDtos.ProcessDueResponse;
import com.finora.api.commitment.occurrence.OccurrenceService;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.transaction.PaymentMethod;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Executing a bill and changing it wait for each other. Both sides are real,
 * committing transactions on their own threads. An execution is held by locking
 * the destination account, which its new transaction must reference; an edit is
 * held by keeping its transaction open. That the other request is waiting is
 * read from the database, never guessed from elapsed time.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceBillLockTest extends AbstractIntegrationTest {

    private static final int TIMEOUT_SECONDS = 15;

    @Autowired
    private CommitmentService commitmentService;

    @Autowired
    private CommitmentRepository commitments;

    @Autowired
    private OccurrenceService occurrenceService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private TestUser user;
    private Long expense;
    private long accountId;
    private long cardId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        cardId = create("/api/credit-cards", card("500.00"));
    }

    @AfterEach
    void stopThreads() throws InterruptedException {
        executor.shutdownNow();
        assertThat(executor.awaitTermination(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
    }

    @Test
    void anEndChangeWaitsForAnExecutionAndKeepsItsOccurrence() throws Exception {
        long bill = savedBill();

        endWhileExecuting(bill);

        List<JsonNode> entries = entries();
        assertThat(entries).hasSize(1);
        assertThat(rows(bill, today)).singleElement().satisfies(row -> {
            assertThat(row.get("status")).isEqualTo("MATERIALIZED");
            assertThat(row.get("transaction_id")).isEqualTo(entries.get(0).get("id").asLong());
        });
    }

    @Test
    void extendingTheEndAfterTheRaceNeverPostsTheOccurrenceAgain() throws Exception {
        long bill = savedBill();
        endWhileExecuting(bill);

        as(user, () -> commitmentService.end(bill, today)).get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        assertThat(occurrenceService.processDueForUser(user.id()))
                .isEqualTo(new ProcessDueResponse(0, 0, 1));
        assertThat(entries()).hasSize(1);
    }

    @Test
    void anExecutionWaitsForAnEndChangeAndPostsNothing() throws Exception {
        long bill = bill("Conta mensal", today);
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = holdingEdit(
                () -> commitmentService.end(bill, today.minusDays(1)), release);

        Future<?> execution = execute(bill, today);
        awaitLockWaiters(1, execution);
        boolean waited = !execution.isDone();
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        Throwable refusal = failureOf(execution);

        assertThat(entries()).isEmpty();
        assertThat(rows(bill, today)).isEmpty();
        assertThat(refusal).isInstanceOfSatisfying(BusinessRuleException.class,
                e -> assertThat(e.getCode()).isEqualTo("OCCURRENCE_DATE_INVALID"));
        assertThat(waited).isTrue();
    }

    @Test
    void anOccurrenceMovedBeforeTheEndButScheduledAfterItIsNotPosted() throws Exception {
        LocalDate start = LocalDate.of(today.getYear() + 1, 1, 1);
        LocalDate scheduled = start.withDayOfMonth(15);
        long bill = create("/api/commitments", body("Janeiro", start, scheduled, accountTarget()));
        as(user, () -> occurrenceService.reschedule(bill, scheduled, start.withDayOfMonth(5)))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        as(user, () -> commitmentService.end(bill, start.withDayOfMonth(10)))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        Throwable refusal = failureOf(execute(bill, scheduled));

        assertThat(entries()).isEmpty();
        assertThat(refusal).isInstanceOfSatisfying(BusinessRuleException.class,
                e -> assertThat(e.getCode()).isEqualTo("OCCURRENCE_DATE_INVALID"));
    }

    @Test
    void retryingACardLimitFailureAfterTheBillEndedPostsNothing() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = create("/api/commitments", body("Cartão", today.minusDays(6), scheduled,
                "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + cardId));
        as(user, () -> occurrenceService.reschedule(bill, scheduled, today))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        send(put("/api/credit-cards/" + cardId), card("5.00"), 200);
        assertThat(failureOf(execute(bill, scheduled))).isInstanceOf(BusinessRuleException.class);
        assertThat(rows(bill, scheduled)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("FAILED"));
        as(user, () -> commitmentService.end(bill, today)).get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        send(put("/api/credit-cards/" + cardId), card("500.00"), 200);

        Throwable refusal = failureOf(execute(bill, scheduled));

        assertThat(read("/api/credit-cards/%d/purchases".formatted(cardId)).get("content"))
                .isEmpty();
        assertThat(rows(bill, scheduled)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("FAILED"));
        assertThat(refusal).isInstanceOfSatisfying(BusinessRuleException.class,
                e -> assertThat(e.getCode()).isEqualTo("OCCURRENCE_DATE_INVALID"));
    }

    @Test
    void processDuePostsTheOtherBillsAndWaitsForTheOneBeingEdited() throws Exception {
        long first = bill("Primeira", today);
        long edited = bill("Editada", today);
        long last = bill("Última", today);
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = holdingEdit(
                () -> commitmentService.end(edited, today.minusDays(1)), release);

        Future<ProcessDueResponse> processing =
                executor.submit(() -> occurrenceService.processDueForUser(user.id()));
        awaitLockWaiters(1, processing);
        boolean waited = !processing.isDone();
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        ProcessDueResponse response = processing.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        assertThat(response.materialized()).isEqualTo(2);
        assertThat(entries()).hasSize(2);
        assertThat(rows(first, today)).hasSize(1);
        assertThat(rows(edited, today)).isEmpty();
        assertThat(rows(last, today)).hasSize(1);
        assertThat(waited).isTrue();
    }

    @Test
    void anotherUsersRequestsAnswerNotFoundWithoutWaitingForTheBill() throws Exception {
        long bill = bill("Conta mensal", today);
        TestUser intruder = registerUser();
        List<Callable<Object>> requests = List.of(
                () -> commitmentService.end(bill, today),
                () -> commitmentService.pause(bill),
                () -> commitmentService.resume(bill),
                () -> {
                    commitmentService.delete(bill);
                    return null;
                },
                () -> occurrenceService.materializeManually(bill, today),
                () -> occurrenceService.skip(bill, today),
                () -> occurrenceService.unskip(bill, today),
                () -> occurrenceService.reschedule(bill, today, today),
                () -> occurrenceService.reverse(bill, today),
                () -> occurrenceService.link(bill, today, new LinkRequest(1L, null)),
                () -> occurrenceService.unlink(bill, today));

        try (RowLock ignored = lock("commitments", bill)) {
            for (Callable<Object> request : requests) {
                assertThat(failureOf(as(intruder, request))).isInstanceOf(NotFoundException.class);
            }
        }
    }

    @Test
    void aPauseDuringAnEndChangeKeepsTheNewEndDate() throws Exception {
        long bill = bill("Conta mensal", today);
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = holdingEdit(
                () -> commitmentService.end(bill, today.minusDays(1)), release);

        Future<?> pause = as(user, () -> commitmentService.pause(bill));
        awaitLockWaiters(1, pause);
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        pause.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        JsonNode saved = read("/api/commitments/" + bill);
        assertThat(saved.get("endDate").asString()).isEqualTo(today.minusDays(1).toString());
        assertThat(saved.get("active").asBoolean()).isFalse();
    }

    @Test
    void anEditShorteningTheEndWaitsForAnExecutionAndKeepsItsOccurrence() throws Exception {
        long bill = savedBill();

        changeWhileExecuting(bill, () -> commitmentService.update(bill, edit("10.00",
                today.minusDays(1), ExecutionMode.AUTOMATIC, accountId, null)));

        List<JsonNode> entries = entries();
        assertThat(entries).hasSize(1);
        assertThat(rows(bill, today)).singleElement().satisfies(row -> {
            assertThat(row.get("status")).isEqualTo("MATERIALIZED");
            assertThat(row.get("transaction_id")).isEqualTo(entries.get(0).get("id").asLong());
        });
    }

    @Test
    void aDayChangeWaitsForAnExecutionAndDoesNotCallItOwed() throws Exception {
        LocalDate due = today.minusDays(1);
        long bill = bill("Conta mensal", due);

        changeWhileExecuting(bill, due, () -> commitmentService.update(bill,
                edit("10.00", null, ExecutionMode.AUTOMATIC, accountId, null)));

        assertThat(entries()).hasSize(1);
        assertThat(rows(bill, due)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("MATERIALIZED"));
    }

    // ── an automatic run obeys what was committed while it waited ────────────

    /** The run chose yesterday's date before the day changed; the person settles it. */
    @Test
    void processDuePostsNothingOfThePastWhileTheDayIsBeingChanged() throws Exception {
        LocalDate due = today.minusDays(1);
        long bill = bill("Conta mensal", due);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                edit("500.00", null, ExecutionMode.AUTOMATIC, accountId, null)));

        assertThat(entries()).isEmpty();
        assertThat(rows(bill, due)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("FAILED"));
        assertThat(jdbc.queryForObject("""
                select failure_code from commitment_occurrences
                where commitment_id = ? and scheduled_date = ?
                """, String.class, bill, due)).isEqualTo("OCCURRENCE_OWED_BEFORE_CHANGE");
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    @Test
    void processDuePostsNothingForABillSwitchedToManualOnACard() throws Exception {
        long bill = bill("Conta mensal", today);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                edit("500.00", null, ExecutionMode.MANUAL, null, cardId)));

        assertThat(purchases()).isEmpty();
        assertThat(entries()).isEmpty();
        assertThat(rows(bill, today)).isEmpty();
        assertThat(response.materialized()).isZero();
    }

    @Test
    void processDuePostsNothingForABillSwitchedToManualOnTheSameAccount() throws Exception {
        long bill = bill("Conta mensal", today);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                edit("77.00", null, ExecutionMode.MANUAL, accountId, null)));

        assertThat(entries()).isEmpty();
        assertThat(rows(bill, today)).isEmpty();
        assertThat(response.materialized()).isZero();
    }

    @Test
    void processDuePostsNothingForASavedOccurrenceOfABillBeingPaused() throws Exception {
        long bill = savedBill();

        ProcessDueResponse response = processDueDuring(() -> commitmentService.pause(bill));

        assertThat(entries()).isEmpty();
        assertPending(bill, today);
        assertThat(response.materialized()).isZero();
    }

    @Test
    void aManualExecutionStillPostsABillSwitchedToManualMeanwhile() throws Exception {
        long bill = bill("Conta mensal", today);
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = holdingEdit(() -> commitmentService.update(bill,
                edit("77.00", null, ExecutionMode.MANUAL, accountId, null)), release);

        Future<?> execution = execute(bill, today);
        awaitLockWaiters(1, execution);
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        execution.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        assertThat(entries()).singleElement()
                .satisfies(entry -> assertThat(entry.get("amount").asDouble()).isEqualTo(77.0));
    }

    @Test
    void processDuePostsNothingForAnOccurrenceMovedToNextMonthMeanwhile() throws Exception {
        long bill = savedBill();

        ProcessDueResponse response = processDueDuring(
                () -> occurrenceService.reschedule(bill, today, today.plusMonths(1)));

        assertThat(entries()).isEmpty();
        assertPending(bill, today);
        assertThat(response.materialized()).isZero();
    }

    @Test
    void processDuePostsNothingForAPulledForwardOccurrenceMovedAwayMeanwhile() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = bill("Conta mensal", scheduled);
        as(user, () -> occurrenceService.reschedule(bill, scheduled, today))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        ProcessDueResponse response = processDueDuring(
                () -> occurrenceService.reschedule(bill, scheduled, today.plusMonths(1)));

        assertThat(entries()).isEmpty();
        assertPending(bill, scheduled);
        assertThat(response.materialized()).isZero();
    }

    @Test
    void processDuePostsNoPurchaseForAnOccurrenceLeftBeforeANewStartMeanwhile() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = pulledForward(scheduled);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                startingAfter(scheduled, null, cardId)));

        assertThat(purchases()).isEmpty();
        assertThat(entries()).isEmpty();
        assertPending(bill, scheduled);
        assertThat(response.materialized()).isZero();
    }

    @Test
    void processDuePostsNothingOnTheSameAccountBeforeANewStartMeanwhile() throws Exception {
        LocalDate scheduled = today.plusDays(10);
        long bill = pulledForward(scheduled);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                startingAfter(scheduled, accountId, null)));

        assertThat(entries()).isEmpty();
        assertPending(bill, scheduled);
        assertThat(response.materialized()).isZero();
    }

    /** Mapping a legacy credit bill to a card moves the automation horizon to today. */
    @Test
    void processDuePostsNoPurchaseBehindAHorizonSetMeanwhile() throws Exception {
        LocalDate scheduled = today.minusDays(1);
        long bill = bill("Conta mensal", scheduled);

        ProcessDueResponse response = processDueDuring(() -> {
            commitmentService.update(bill, new CommitmentDtos.CommitmentRequest("Legado",
                    new BigDecimal("500.00"), expense, CommitmentCadence.MONTHLY,
                    scheduled.getDayOfMonth(), scheduled.minusDays(6), null, null,
                    PaymentMethod.CREDIT, ExecutionMode.MANUAL,
                    RecurrenceTarget.PROJECTION_ONLY, null, null, null, null));
            commitmentService.mapLegacyCredit(bill, new CommitmentDtos.MapLegacyCreditRequest(
                    cardId, 1, ExecutionMode.AUTOMATIC));
        });

        assertThat(purchases()).isEmpty();
        assertThat(entries()).isEmpty();
        assertThat(rows(bill, scheduled)).isEmpty();
        assertThat(response.materialized()).isZero();
    }

    /** The run only picks pending rows; a failure is retried by hand. */
    @Test
    void processDueDoesNotRetryAnOccurrenceThatFailedMeanwhile() throws Exception {
        long bill = savedBill();

        ProcessDueResponse response = processDueDuring(() -> {
            commitments.findByIdAndUserIdForUpdate(bill, user.id()).orElseThrow();
            jdbc.update("""
                    update commitment_occurrences
                    set status = 'FAILED', failure_code = 'CARD_LIMIT', failure_message = 'x'
                    where commitment_id = ?
                    """, bill);
        });

        assertThat(entries()).isEmpty();
        assertThat(rows(bill, today)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("FAILED"));
        assertThat(jdbc.queryForObject(
                "select failure_code from commitment_occurrences where commitment_id = ?",
                String.class, bill)).isEqualTo("CARD_LIMIT");
        assertThat(response.materialized()).isZero();
    }

    // ── races ────────────────────────────────────────────────────────────────

    /**
     * The execution has claimed the occurrence and not committed when the end
     * moves before its date.
     */
    private void endWhileExecuting(long bill) throws Exception {
        changeWhileExecuting(bill, () -> commitmentService.end(bill, today.minusDays(1)));
    }

    private void changeWhileExecuting(long bill, Callable<Object> change) throws Exception {
        changeWhileExecuting(bill, today, change);
    }

    /** The execution holds the bill and its occurrence while the change arrives. */
    private void changeWhileExecuting(long bill, LocalDate scheduled, Callable<Object> change)
            throws Exception {
        Future<?> execution;
        Future<?> edit;
        try (RowLock ignored = lock("accounts", accountId)) {
            execution = execute(bill, scheduled);
            awaitLockWaiters(1, execution);
            edit = as(user, change);
            awaitLockWaiters(2, edit);
            assertThat(execution.isDone()).isFalse();
            assertThat(edit.isDone()).isFalse();
        }
        execution.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
    }

    /** "Process due" arriving while the change is still uncommitted. */
    private ProcessDueResponse processDueDuring(Runnable change) throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = holdingEdit(change, release);
        Future<ProcessDueResponse> processing =
                executor.submit(() -> occurrenceService.processDueForUser(user.id()));
        awaitLockWaiters(1, processing);
        assertThat(processing.isDone()).isFalse();
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        return processing.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
    }

    private Future<?> execute(long bill, LocalDate scheduled) {
        return executor.submit(
                () -> occurrenceService.materialize(user.id(), bill, scheduled, false));
    }

    private <T> Future<T> as(TestUser who, Callable<T> work) {
        return executor.submit(() -> {
            actAs(who);
            try {
                return work.call();
            } finally {
                SecurityContextHolder.clearContext();
            }
        });
    }

    /** Runs the edit and keeps its transaction open until released. */
    private Future<?> holdingEdit(Runnable edit, CountDownLatch release) throws Exception {
        CountDownLatch held = new CountDownLatch(1);
        Future<?> running = as(user, () -> new TransactionTemplate(transactionManager)
                .execute(status -> {
                    edit.run();
                    commitments.flush();
                    held.countDown();
                    try {
                        return release.await(TIMEOUT_SECONDS, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        throw new IllegalStateException(e);
                    }
                }));
        assertThat(held.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
        return running;
    }

    /**
     * Returns once {@code count} database sessions wait on a lock, or once the
     * request ends without having waited, which the caller then asserts on.
     */
    private void awaitLockWaiters(int count, Future<?> request) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject("""
                    select count(*) from pg_stat_activity
                    where datname = current_database() and wait_event_type = 'Lock'
                    """, Integer.class);
            if (waiting != null && waiting >= count) {
                return;
            }
            try {
                request.get(20, TimeUnit.MILLISECONDS);
                return;
            } catch (TimeoutException stillRunning) {
                // Look at the database again.
            }
        }
        fail("the request neither waited on a lock nor finished");
    }

    private static Throwable failureOf(Future<?> request) throws Exception {
        try {
            request.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            return null;
        } catch (ExecutionException e) {
            return e.getCause();
        }
    }

    /** A row lock held by a separate transaction until closed. */
    private interface RowLock extends AutoCloseable {
        @Override
        void close() throws SQLException;
    }

    private RowLock lock(String table, long id) throws SQLException {
        Connection connection = dataSource.getConnection();
        connection.setAutoCommit(false);
        try (Statement statement = connection.createStatement()) {
            statement.execute("select 1 from %s where id = %d for update".formatted(table, id));
        }
        return () -> {
            try (connection) {
                connection.rollback();
                connection.setAutoCommit(true);
            }
        };
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    /**
     * A bill whose occurrence of today is already saved, still pending and on
     * its own date: the kind of row an earlier end date removes.
     */
    private long savedBill() throws Exception {
        long bill = bill("Conta mensal", today);
        as(user, () -> occurrenceService.skip(bill, today))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        as(user, () -> occurrenceService.unskip(bill, today))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        return bill;
    }

    private long bill(String description, LocalDate scheduled) throws Exception {
        return create("/api/commitments",
                body(description, scheduled.minusDays(6), scheduled, accountTarget()));
    }

    private String accountTarget() {
        return "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId;
    }

    private String body(String description, LocalDate start, LocalDate scheduled, String target) {
        return """
                {"description": "%s", "amount": 10.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "executionMode": "AUTOMATIC", %s}
                """.formatted(description, expense, scheduled.getDayOfMonth(), start, target);
    }

    private static String card(String limit) {
        return """
                {"name": "Cartão", "brand": "VISA", "creditLimit": %s,
                 "closingDay": 10, "dueDay": 17}
                """.formatted(limit);
    }

    /** The monthly bill of {@link #bill} as an edit, with one destination. */
    private CommitmentDtos.CommitmentRequest edit(String amount, LocalDate end,
            ExecutionMode mode, Long account, Long card) {
        return new CommitmentDtos.CommitmentRequest("Editada", new BigDecimal(amount), expense,
                CommitmentCadence.MONTHLY, today.getDayOfMonth(), today.minusDays(6), end,
                null, null, mode,
                card == null ? RecurrenceTarget.ACCOUNT_TRANSACTION
                        : RecurrenceTarget.CREDIT_CARD_PURCHASE,
                account, card, null, null);
    }

    /** A bill whose occurrence of {@code scheduled}, still ahead, was moved to today. */
    private long pulledForward(LocalDate scheduled) throws Exception {
        long bill = bill("Conta mensal", scheduled);
        as(user, () -> occurrenceService.reschedule(bill, scheduled, today))
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        return bill;
    }

    /** Still automatic, at a new amount, starting the day after {@code scheduled}. */
    private CommitmentDtos.CommitmentRequest startingAfter(LocalDate scheduled,
            Long account, Long card) {
        return new CommitmentDtos.CommitmentRequest("Editada", new BigDecimal("500.00"), expense,
                CommitmentCadence.MONTHLY, scheduled.getDayOfMonth(), scheduled.plusDays(1), null,
                null, null, ExecutionMode.AUTOMATIC,
                card == null ? RecurrenceTarget.ACCOUNT_TRANSACTION
                        : RecurrenceTarget.CREDIT_CARD_PURCHASE,
                account, card, null, null);
    }

    private JsonNode purchases() throws Exception {
        return read("/api/credit-cards/%d/purchases".formatted(cardId)).get("content");
    }

    /** Still to be posted: no entry and no recorded failure. */
    private void assertPending(long bill, LocalDate scheduled) {
        assertThat(rows(bill, scheduled)).singleElement()
                .satisfies(row -> assertThat(row.get("status")).isEqualTo("SCHEDULED"));
    }

    private List<Map<String, Object>> rows(long bill, LocalDate scheduled) {
        return jdbc.queryForList("""
                select status, transaction_id from commitment_occurrences
                where commitment_id = ? and scheduled_date = ?
                """, bill, scheduled);
    }

    private List<JsonNode> entries() throws Exception {
        List<JsonNode> entries = new ArrayList<>();
        read("/api/transactions?size=100").get("content").forEach(entries::add);
        return entries;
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
