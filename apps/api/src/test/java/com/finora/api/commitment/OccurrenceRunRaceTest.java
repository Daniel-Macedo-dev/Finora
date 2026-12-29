package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.occurrence.OccurrenceDtos.ProcessDueResponse;
import com.finora.api.commitment.occurrence.OccurrenceMaterializer;
import com.finora.api.commitment.occurrence.OccurrenceService;
import com.finora.api.common.error.NotFoundException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * What "process due" answers when a bill changes or disappears while it runs:
 * only a failure it recorded counts as one.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceRunRaceTest extends AbstractIntegrationTest {

    private static final int TIMEOUT_SECONDS = 15;

    @Autowired
    private CommitmentService commitmentService;

    @Autowired
    private CommitmentRepository commitments;

    @Autowired
    private OccurrenceService occurrenceService;

    @MockitoSpyBean
    private OccurrenceMaterializer materializer;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
    }

    @AfterEach
    void stopThreads() throws InterruptedException {
        executor.shutdownNow();
        assertThat(executor.awaitTermination(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
    }

    // ── a bill that disappears ───────────────────────────────────────────────

    @Test
    void aBillDeletedBeforeItsTurnIsLeftOutAndTheNextOnesArePosted() throws Exception {
        long doomed = bill(today);
        long next = bill(today);
        long last = bill(today);

        String response = during(() -> commitmentService.delete(doomed), () -> {
            MvcResult result = mockMvc.perform(post("/api/commitments/process-due")
                    .cookie(user.session()).with(csrf())).andReturn();
            assertThat(result.getResponse().getStatus()).isEqualTo(200);
            return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        });

        assertThat(objectMapper.readTree(response).get("materialized").asInt()).isEqualTo(2);
        assertThat(objectMapper.readTree(response).get("failed").asInt()).isZero();
        assertThat(entries()).isEqualTo(2);
        assertThat(statuses(next)).containsExactly("MATERIALIZED");
        assertThat(statuses(last)).containsExactly("MATERIALIZED");
    }

    @Test
    void aBillDeletedWithAPulledForwardOccurrenceIsLeftOutToo() throws Exception {
        long doomed = pulledForward(bill(today.plusDays(10)), today.plusDays(10));
        bill(today);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.delete(doomed));

        assertThat(response).isEqualTo(new ProcessDueResponse(1, 0, 0));
        assertThat(entries()).isEqualTo(1);
    }

    @Test
    void anythingElseNotFoundStillStopsTheRun() throws Exception {
        bill(today);
        doThrow(new NotFoundException("Categoria", expense))
                .when(materializer).attempt(any(), any(), any(), anyBoolean());

        assertThatThrownBy(() -> occurrenceService.processDueForUser(user.id()))
                .isInstanceOf(NotFoundException.class);
    }

    // ── refusals are not failures ────────────────────────────────────────────

    @Test
    void aPauseDuringTheRunIsNotCountedAsAFailure() throws Exception {
        long bill = bill(today);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.pause(bill));

        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(entries()).isZero();
        assertThat(statuses(bill)).isEmpty();
    }

    @Test
    void aSwitchToManualDuringTheRunIsNotCountedAsAFailure() throws Exception {
        long bill = bill(today);

        ProcessDueResponse response = processDueDuring(() -> commitmentService.update(bill,
                request(CommitmentCadence.MONTHLY, today.minusDays(6), ExecutionMode.MANUAL)));

        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(entries()).isZero();
    }

    @Test
    void aRescheduleDuringTheRunIsNotCountedAsAFailure() throws Exception {
        long scheduled = 10;
        long bill = pulledForward(bill(today.plusDays(scheduled)), today.plusDays(scheduled));

        ProcessDueResponse response = processDueDuring(() -> occurrenceService.reschedule(
                bill, today.plusDays(scheduled), today.plusMonths(1)));

        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertThat(entries()).isZero();
        assertThat(statuses(bill)).containsExactly("SCHEDULED");
    }

    @Test
    void aCardWithoutLimitStillCountsAndLeavesTheFailure() throws Exception {
        long bill = cardBill();

        assertThat(occurrenceService.processDueForUser(user.id()))
                .isEqualTo(new ProcessDueResponse(0, 1, 0));
        assertThat(statuses(bill)).containsExactly("FAILED");
    }

    // ── a change between the failed attempt and its record ───────────────────

    @Test
    void aPauseAfterAFailedAttemptLeavesTheSavedOccurrencePending() throws Exception {
        long bill = cardBill();
        as(() -> occurrenceService.skip(bill, today));
        as(() -> occurrenceService.unskip(bill, today));
        afterTheAttempt(() -> commitmentService.pause(bill));

        ProcessDueResponse response = occurrenceService.processDueForUser(user.id());

        assertThat(statuses(bill)).containsExactly("SCHEDULED");
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    @Test
    void aRescheduleAfterAFailedAttemptLeavesTheOccurrencePending() throws Exception {
        long bill = cardBill();
        afterTheAttempt(() -> occurrenceService.reschedule(bill, today, today.plusMonths(1)));

        ProcessDueResponse response = occurrenceService.processDueForUser(user.id());

        assertThat(statuses(bill)).containsExactly("SCHEDULED");
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    @Test
    void aPauseAfterAFailedAttemptWithNothingSavedIsNotCounted() throws Exception {
        long bill = cardBill();
        afterTheAttempt(() -> commitmentService.pause(bill));

        ProcessDueResponse response = occurrenceService.processDueForUser(user.id());

        assertThat(statuses(bill)).isEmpty();
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    @Test
    void aDeleteAfterAFailedAttemptIsNotCounted() throws Exception {
        long bill = cardBill();
        afterTheAttempt(() -> {
            commitmentService.delete(bill);
            return null;
        });

        ProcessDueResponse response = occurrenceService.processDueForUser(user.id());

        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    @Test
    void aSkipAfterAFailedAttemptIsNotCounted() throws Exception {
        long bill = cardBill();
        afterTheAttempt(() -> occurrenceService.skip(bill, today));

        ProcessDueResponse response = occurrenceService.processDueForUser(user.id());

        assertThat(statuses(bill)).containsExactly("SKIPPED");
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    // ── the recheck answers as the scan does ─────────────────────────────────

    /** The scan stops at 1,000 dates, so from this start it never reaches today. */
    @Test
    void aStartMovedFarBackDuringTheRunPostsNothing() throws Exception {
        long bill = create("/api/commitments", """
                {"description": "Semanal", "amount": 10.00, "categoryId": %d,
                 "cadence": "WEEKLY", "startDate": "%s", "executionMode": "AUTOMATIC",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, today, accountId));

        // Moved in the row itself: an edit would also move the automation horizon
        // to today, and this is about the scan's limit alone.
        ProcessDueResponse response = processDueDuring(() -> commitments.findById(bill)
                .orElseThrow().setStartDate(today.minusWeeks(1100)));

        assertThat(entries()).isZero();
        assertThat(statuses(bill)).isEmpty();
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private long bill(LocalDate scheduled) throws Exception {
        return create("/api/commitments", body(scheduled,
                "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId));
    }

    /** Due today, on a card that cannot take it. */
    private long cardBill() throws Exception {
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5.00,
                 "closingDay": 10, "dueDay": 17}
                """);
        return create("/api/commitments", body(today,
                "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + card));
    }

    private String body(LocalDate scheduled, String target) {
        return """
                {"description": "Conta mensal", "amount": 10.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "executionMode": "AUTOMATIC", %s}
                """.formatted(expense, scheduled.getDayOfMonth(), scheduled.minusDays(6), target);
    }

    private CommitmentDtos.CommitmentRequest request(CommitmentCadence cadence, LocalDate start,
            ExecutionMode mode) {
        return new CommitmentDtos.CommitmentRequest("Editada", new BigDecimal("10.00"), expense,
                cadence, cadence == CommitmentCadence.MONTHLY ? today.getDayOfMonth() : null,
                start, null, null, null, mode, RecurrenceTarget.ACCOUNT_TRANSACTION,
                accountId, null, null, null);
    }

    private long pulledForward(long bill, LocalDate scheduled) throws Exception {
        as(() -> occurrenceService.reschedule(bill, scheduled, today));
        return bill;
    }

    /**
     * Commits the change once the attempt rolled back, before its failure is
     * recorded: on another thread, while the record has locked nothing yet.
     */
    private void afterTheAttempt(Callable<Object> change) {
        doAnswer(invocation -> {
            executor.submit(() -> as(change)).get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            return invocation.callRealMethod();
        }).when(materializer).recordFailure(any(), any(), any(), any(), any(), anyBoolean());
    }

    private <T> T as(Callable<T> work) throws Exception {
        actAs(user);
        try {
            return work.call();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private ProcessDueResponse processDueDuring(Runnable change) throws Exception {
        return during(change, () -> occurrenceService.processDueForUser(user.id()));
    }

    /** Runs the request while the change is still uncommitted, then commits it. */
    private <T> T during(Runnable change, Callable<T> request) throws Exception {
        CountDownLatch held = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Future<?> edit = executor.submit(() -> as(() -> new TransactionTemplate(transactionManager)
                .execute(status -> {
                    change.run();
                    commitments.flush();
                    held.countDown();
                    try {
                        return release.await(TIMEOUT_SECONDS, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        throw new IllegalStateException(e);
                    }
                })));
        assertThat(held.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
        Future<T> running = executor.submit(request);
        awaitLockWaiter(running);
        assertThat(running.isDone()).isFalse();
        release.countDown();
        edit.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        return running.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
    }

    private void awaitLockWaiter(Future<?> request) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject("""
                    select count(*) from pg_stat_activity
                    where datname = current_database() and wait_event_type = 'Lock'
                    """, Integer.class);
            if (waiting != null && waiting >= 1) {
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

    private List<String> statuses(long bill) {
        return jdbc.queryForList(
                "select status from commitment_occurrences where commitment_id = ?",
                String.class, bill);
    }

    private int entries() {
        return jdbc.queryForObject("select count(*) from transactions where user_id = ?",
                Integer.class, user.id());
    }

    private long create(String url, String json) throws Exception {
        MvcResult result = mockMvc.perform(post(url).cookie(user.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content(json)).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(201);
        return objectMapper.readTree(text).get("id").asLong();
    }
}
