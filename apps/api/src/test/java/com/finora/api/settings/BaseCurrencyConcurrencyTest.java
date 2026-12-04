package com.finora.api.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.sql.Date;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * The base-currency switch against concurrent base-dependent writes, on a real
 * PostgreSQL.
 *
 * <p>A write that defaults to the user's base currency reads the base, then
 * commits a row denominated in it. The switch probes the ledger for rows, then
 * changes the base. Without a lock on the settings row the two can interleave
 * so that the switch probes an empty ledger, the write commits under the old
 * base, and the switch commits afterwards: base USD, row written as BRL.
 * Writers therefore hold a shared lock on the settings row until they commit,
 * and the switch holds the exclusive one.
 *
 * <p>The class runs <em>outside</em> a test transaction on purpose: the
 * property under test is what two committed transactions see of each other, and
 * a rolled-back test transaction would hide it. Every test registers its own
 * users, so the committed rows stay scoped to their owners.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class BaseCurrencyConcurrencyTest extends AbstractIntegrationTest {

    private static final int RACE_ITERATIONS = 10;
    /** Upper bound that turns a deadlock into a failure instead of a hang. */
    private static final long BOUND_SECONDS = 30;
    /** How long a request must stay blocked to count as "waiting on the lock". */
    private static final long WAITING_MILLIS = 1_500;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private Clock clock;

    private final ExecutorService executor = Executors.newCachedThreadPool();

    @AfterEach
    void stopExecutor() {
        executor.shutdownNow();
    }

    // ─── Deterministic interleavings ─────────────────────────────────────────

    /**
     * The switch is in flight (it holds the settings row and has already moved
     * the base). A writer arriving now must wait for it and read the committed
     * base, not the stale one.
     */
    @ParameterizedTest
    @EnumSource(Writer.class)
    void aWriterWaitsForAnInFlightSwitchAndThenReadsTheCommittedBase(Writer writer)
            throws Exception {
        TestUser user = registerUser();
        Fixture fixture = fixtureOf(user);
        @SuppressWarnings("unchecked")
        Future<MvcResult>[] pending = new Future[1];

        inTransaction(() -> {
            lockSettings(user, "FOR UPDATE");
            jdbc.update("UPDATE app_settings SET base_currency = ? WHERE user_id = ?",
                    writer.targetBase, user.id());
            pending[0] = executor.submit(() -> writer.create(this, user, fixture));
            assertStillWaiting(pending[0]);
        });

        MvcResult created = pending[0].get(BOUND_SECONDS, TimeUnit.SECONDS);
        assertWrittenUnder(writer, created, writer.targetBase);
    }

    /** Same property for a budget edit, which rounds against the base as well. */
    @Test
    void aBudgetEditWaitsForAnInFlightSwitchAndThenReadsTheCommittedBase() throws Exception {
        TestUser user = registerUser();
        Fixture fixture = fixtureOf(user);
        long budgetId = createdId(Writer.BUDGET.create(this, user, fixture));
        @SuppressWarnings("unchecked")
        Future<MvcResult>[] pending = new Future[1];

        inTransaction(() -> {
            lockSettings(user, "FOR UPDATE");
            jdbc.update("UPDATE app_settings SET base_currency = 'JPY' WHERE user_id = ?",
                    user.id());
            pending[0] = executor.submit(() -> send(put("/api/budgets/{id}", budgetId)
                    .cookie(user.session()).with(csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(Writer.BUDGET.body.apply(fixture))));
            assertStillWaiting(pending[0]);
        });

        MvcResult edited = pending[0].get(BOUND_SECONDS, TimeUnit.SECONDS);
        assertThat(edited.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(edited).get("code").stringValue()).isEqualTo("CURRENCY_FRACTION_INVALID");
    }

    /**
     * A writer is in flight (it holds the shared lock and its row is not
     * committed yet). The switch must wait for it, then see its row and refuse:
     * this is the exact interleaving that used to slip through.
     */
    @Test
    void aSwitchWaitsForAnInFlightWriterAndIsThenBlockedByItsRow() throws Exception {
        TestUser user = registerUser();
        Fixture fixture = fixtureOf(user);
        @SuppressWarnings("unchecked")
        Future<MvcResult>[] pending = new Future[1];

        inTransaction(() -> {
            lockSettings(user, "FOR SHARE");
            pending[0] = executor.submit(() -> putSettings(user, "USD"));
            assertStillWaiting(pending[0]);
            jdbc.update("""
                    INSERT INTO budgets (month_ref, category_id, limit_amount, user_id)
                    VALUES (?, ?, 100.50, ?)
                    """, Date.valueOf(fixture.month().atDay(1)), fixture.expenseCategory(),
                    user.id());
        });

        MvcResult attempt = pending[0].get(BOUND_SECONDS, TimeUnit.SECONDS);
        assertThat(attempt.getResponse().getStatus()).isEqualTo(422);
        assertThat(json(attempt).get("code").stringValue())
                .isEqualTo("BASE_CURRENCY_CHANGE_BLOCKED");
        assertThat(baseOf(user)).isEqualTo("BRL");
    }

    /**
     * Shared locks are compatible: base-dependent writers do not queue behind
     * one another, even while a third transaction still holds the row.
     */
    @Test
    void twoWritersWithTheSettingsRowSharedDoNotBlockEachOther() throws Exception {
        TestUser user = registerUser();
        Fixture fixture = fixtureOf(user);
        @SuppressWarnings("unchecked")
        Future<MvcResult>[] writers = new Future[2];

        inTransaction(() -> {
            lockSettings(user, "FOR SHARE");
            writers[0] = executor.submit(() -> Writer.GOAL.create(this, user, fixture));
            writers[1] = executor.submit(() -> Writer.TRANSACTION.create(this, user, fixture));
            // Both complete while the holder is still open: nothing waits.
            assertThat(await(writers[0]).getResponse().getStatus()).isEqualTo(201);
            assertThat(await(writers[1]).getResponse().getStatus()).isEqualTo(201);
        });
    }

    /** Readers take no lock at all, whatever lock another transaction holds. */
    @ParameterizedTest
    @ValueSource(strings = {"FOR SHARE", "FOR UPDATE"})
    void readingSettingsNeverWaitsForTheRowLock(String lock) throws Exception {
        TestUser user = registerUser();
        @SuppressWarnings("unchecked")
        Future<MvcResult>[] reader = new Future[1];

        inTransaction(() -> {
            lockSettings(user, lock);
            reader[0] = executor.submit(() -> send(get("/api/settings").cookie(user.session())));
            MvcResult read = await(reader[0]);
            assertThat(read.getResponse().getStatus()).isEqualTo(200);
            assertThat(json(read).get("baseCurrency").stringValue()).isEqualTo("BRL");
        });
    }

    // ─── Latch-released races ────────────────────────────────────────────────

    /**
     * Whatever the interleaving, exactly one documented outcome: the switch is
     * refused and the row exists under BRL, or the switch wins and the row was
     * written under the new base. Never "new base + row written under BRL".
     */
    @ParameterizedTest
    @EnumSource(Writer.class)
    void aSwitchRacingAWriteNeverLeavesTheNewBaseWithARowWrittenUnderTheOldOne(Writer writer)
            throws Exception {
        for (int i = 0; i < RACE_ITERATIONS; i++) {
            TestUser user = registerUser();
            Fixture fixture = fixtureOf(user);

            List<MvcResult> results = race(
                    () -> putSettings(user, writer.targetBase),
                    () -> writer.create(this, user, fixture));
            MvcResult switched = results.get(0);
            MvcResult written = results.get(1);

            if (switched.getResponse().getStatus() == 200) {
                assertThat(baseOf(user)).as("iteration %d", i).isEqualTo(writer.targetBase);
                assertWrittenUnder(writer, written, writer.targetBase);
            } else {
                assertThat(switched.getResponse().getStatus()).as("iteration %d", i).isEqualTo(422);
                assertThat(json(switched).get("code").stringValue())
                        .isEqualTo("BASE_CURRENCY_CHANGE_BLOCKED");
                assertThat(baseOf(user)).as("iteration %d", i).isEqualTo("BRL");
                assertWrittenUnder(writer, written, "BRL");
            }
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    /** A base-dependent create endpoint and the base the race switches it to. */
    enum Writer {
        // 100.50 is valid in BRL and not in JPY (no minor unit): the only way to
        // observe which base a budget, which carries no currency column, was
        // written under.
        BUDGET("JPY", "/api/budgets", f -> """
                {"month":"%s","categoryId":%d,"limitAmount":100.50}
                """.formatted(f.month(), f.expenseCategory())),
        TRANSACTION("USD", "/api/transactions", f -> """
                {"type":"EXPENSE","amount":10,"description":"Mercado","date":"%s",
                 "categoryId":%d}
                """.formatted(f.today(), f.expenseCategory())),
        GOAL("USD", "/api/goals", f -> """
                {"name":"Reserva","targetAmount":1000}
                """),
        WISHLIST_ITEM("USD", "/api/wishlist", f -> """
                {"name":"Notebook","priority":"HIGH"}
                """),
        ACCOUNT("USD", "/api/accounts", f -> """
                {"name":"Conta corrente","type":"CHECKING","openingBalance":0}
                """),
        CREDIT_CARD("USD", "/api/credit-cards", f -> """
                {"name":"Cartão","brand":"VISA","creditLimit":1000,"closingDay":5,"dueDay":12}
                """),
        COMMITMENT("USD", "/api/commitments", f -> """
                {"description":"Assinatura","amount":10,"categoryId":%d,"cadence":"MONTHLY",
                 "dueDay":10,"startDate":"%s"}
                """.formatted(f.expenseCategory(), f.today()));

        final String targetBase;
        final String path;
        final java.util.function.Function<Fixture, String> body;

        Writer(String targetBase, String path, java.util.function.Function<Fixture, String> body) {
            this.targetBase = targetBase;
            this.path = path;
            this.body = body;
        }

        MvcResult create(BaseCurrencyConcurrencyTest test, TestUser user, Fixture fixture)
                throws Exception {
            return test.send(post(path)
                    .cookie(user.session()).with(test.csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body.apply(fixture)));
        }
    }

    private record Fixture(long expenseCategory, LocalDate today, YearMonth month) {
    }

    private Fixture fixtureOf(TestUser user) {
        LocalDate today = LocalDate.now(clock);
        return new Fixture(categoryId(user, "Alimentação", CategoryType.EXPENSE), today,
                YearMonth.from(today));
    }

    /**
     * The write succeeded under {@code base}, or -- for the one writer whose row
     * has no currency column -- was refused exactly as it would be under it.
     */
    private void assertWrittenUnder(Writer writer, MvcResult written, String base)
            throws Exception {
        if (writer == Writer.BUDGET) {
            if (base.equals("JPY")) {
                assertThat(written.getResponse().getStatus()).isEqualTo(422);
                assertThat(json(written).get("code").stringValue())
                        .isEqualTo("CURRENCY_FRACTION_INVALID");
            } else {
                assertThat(written.getResponse().getStatus()).isEqualTo(201);
            }
            return;
        }
        assertThat(written.getResponse().getStatus()).isEqualTo(201);
        assertThat(json(written).get("currency").stringValue()).isEqualTo(base);
    }

    private long createdId(MvcResult created) throws Exception {
        assertThat(created.getResponse().getStatus()).isEqualTo(201);
        return json(created).get("id").asLong();
    }

    private MvcResult putSettings(TestUser user, String base) throws Exception {
        return send(put("/api/settings")
                .cookie(user.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"baseCurrency": "%s", "minimumCashBuffer": 0,
                         "maxInstallmentCommitmentRatio": 0.3, "monthlyOpportunityRate": 0,
                         "budgetWarningThreshold": 0.8}
                        """.formatted(base)));
    }

    private String baseOf(TestUser user) throws Exception {
        MvcResult settings = send(get("/api/settings").cookie(user.session()));
        return json(settings).get("baseCurrency").stringValue();
    }

    private MvcResult send(org.springframework.test.web.servlet.RequestBuilder request)
            throws Exception {
        return mockMvc.perform(request).andReturn();
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    /** Takes a row lock on the user's settings inside the current transaction. */
    private void lockSettings(TestUser user, String lockClause) {
        jdbc.queryForList("SELECT id FROM app_settings WHERE user_id = ? " + lockClause,
                user.id());
    }

    private void inTransaction(ThrowingRunnable body) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            try {
                body.run();
            } catch (RuntimeException | Error e) {
                throw e;
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private void assertStillWaiting(Future<?> pending) {
        assertThatThrownBy(() -> pending.get(WAITING_MILLIS, TimeUnit.MILLISECONDS))
                .as("the request must be waiting on the settings row lock")
                .isInstanceOf(TimeoutException.class);
    }

    private static MvcResult await(Future<MvcResult> future) throws Exception {
        return future.get(BOUND_SECONDS, TimeUnit.SECONDS);
    }

    private <T> List<T> race(Callable<T> first, Callable<T> second) throws Exception {
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        Future<T> left = executor.submit(() -> {
            ready.countDown();
            start.await();
            return first.call();
        });
        Future<T> right = executor.submit(() -> {
            ready.countDown();
            start.await();
            return second.call();
        });
        if (!ready.await(BOUND_SECONDS, TimeUnit.SECONDS)) {
            throw new IllegalStateException("race threads did not start");
        }
        start.countDown();
        return List.of(left.get(BOUND_SECONDS, TimeUnit.SECONDS),
                right.get(BOUND_SECONDS, TimeUnit.SECONDS));
    }
}
