package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.creditcard.CreditCardDtos.CreditCardRequest;
import com.finora.api.creditcard.adjustment.AdjustmentDtos.AdjustmentRequest;
import com.finora.api.creditcard.adjustment.AdjustmentKind;
import com.finora.api.creditcard.adjustment.AdjustmentStatus;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentService;
import com.finora.api.creditcard.payment.InvoicePaymentService;
import com.finora.api.creditcard.payment.PaymentDtos.PaymentRequest;
import com.finora.api.creditcard.payment.PaymentStatus;
import com.finora.api.creditcard.purchase.CardPurchaseService;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseRequest;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseResponse;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Operations that move the used limit against the ones that decide by the card:
 * two real transactions, the first held open until the second is blocked on a
 * database lock or finished.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class CardBalanceConcurrencyIntegrationTest extends AbstractIntegrationTest {

    /** The three operations that change the balance through an existing invoice. */
    enum BalanceChange { DEBIT_ADJUSTMENT, CREDIT_REVERSAL, PAYMENT_REVERSAL }

    @Autowired
    private CreditCardService cardService;

    @Autowired
    private CardPurchaseService cardPurchases;

    @Autowired
    private InvoiceAdjustmentService adjustments;

    @Autowired
    private InvoicePaymentService payments;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long categoryId;
    private long cardId;
    private long accountId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
        cardId = createdId(post("/api/credit-cards"), """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 1000.00,
                 "closingDay": 20, "dueDay": 27}
                """);
        accountId = createdId(post("/api/accounts"), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00}
                """);
        actAs(user);
    }

    @ParameterizedTest
    @EnumSource(BalanceChange.class)
    void anArchiveWaitingForABalanceIncreaseIsRefused(BalanceChange change) {
        Runnable raise = prepare(change);
        assertThat(usedLimit()).isEqualByComparingTo("0");

        assertThatThrownBy(() -> secondWaitsForFirst(raise,
                () -> cardService.archive(cardId, today())))
                .isInstanceOfSatisfying(BusinessRuleException.class, refusal ->
                        assertThat(refusal.getCode()).isEqualTo("CARD_HAS_OUTSTANDING_BALANCE"));

        assertThat(archived()).isFalse();
        assertThat(usedLimit()).isEqualByComparingTo("50");
    }

    @ParameterizedTest
    @EnumSource(BalanceChange.class)
    void anArchivedCardRefusesTheChange(BalanceChange change) {
        Runnable raise = prepare(change);
        cardService.archive(cardId, today());

        assertRefusedAsArchived(raise);

        assertThat(archived()).isTrue();
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @ParameterizedTest
    @EnumSource(BalanceChange.class)
    void aChangeWaitingForAnArchiveIsRefused(BalanceChange change) {
        Runnable raise = prepare(change);

        assertRefusedAsArchived(
                () -> secondWaitsForFirst(() -> cardService.archive(cardId, today()), raise));

        assertThat(archived()).isTrue();
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @Test
    void anUnarchiveWaitingForACardEditKeepsBoth() {
        cardService.archive(cardId, today());

        secondWaitsForFirst(
                () -> cardService.update(cardId, new CreditCardRequest("Outro nome", null,
                        CreditCardBrand.VISA, null, new BigDecimal("2000.00"),
                        20, 27, null, null), today()),
                () -> cardService.unarchive(cardId, today()));

        assertThat(archived()).isFalse();
        assertThat(jdbc.queryForMap("SELECT name, credit_limit FROM credit_cards WHERE id = ?",
                cardId))
                .containsEntry("name", "Outro nome")
                .containsEntry("credit_limit", new BigDecimal("2000.00"));
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aPaymentAndAnAdjustmentBothFinish(boolean paymentFirst) {
        long invoiceId = invoiceOf(purchase("50.00"));
        Runnable payment = () -> pay(invoiceId, "20.00");
        Runnable adjustment = () -> adjust(invoiceId, AdjustmentKind.FEE, "10.00");

        secondWaitsForFirst(paymentFirst ? payment : adjustment,
                paymentFirst ? adjustment : payment);

        assertThat(usedLimit()).isEqualByComparingTo("40");
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aPurchaseAndAPaymentReversalBothFinish(boolean purchaseFirst) {
        long invoiceId = invoiceOf(purchase("50.00"));
        long paymentId = pay(invoiceId, "50.00");
        Runnable purchase = () -> purchase("30.00");
        Runnable reversal = () -> payments.reverse(cardId, invoiceId, paymentId);

        secondWaitsForFirst(purchaseFirst ? purchase : reversal,
                purchaseFirst ? reversal : purchase);

        assertThat(usedLimit()).isEqualByComparingTo("80");
        assertThat(paymentStatus(paymentId)).isEqualTo(PaymentStatus.REVERSED.name());
    }

    @Test
    void simultaneousPaymentsAndAdjustmentsNeverFail() {
        long invoiceId = invoiceOf(purchase("50.00"));

        for (int round = 0; round < 5; round++) {
            startTogether(
                    () -> pay(invoiceId, "2.00"),
                    () -> adjust(invoiceId, AdjustmentKind.FEE, "1.00"));
        }

        assertThat(usedLimit()).isEqualByComparingTo("45");
    }

    @Test
    void simultaneousPurchasesAndPaymentReversalsNeverFail() {
        long invoiceId = invoiceOf(purchase("50.00"));

        for (int round = 0; round < 5; round++) {
            long paymentId = pay(invoiceId, "10.00");
            startTogether(
                    () -> purchase("1.00"),
                    () -> payments.reverse(cardId, invoiceId, paymentId));
        }

        assertThat(usedLimit()).isEqualByComparingTo("55");
    }

    /**
     * Leaves the used limit at zero and returns the operation that takes it to
     * 50.00.
     */
    private Runnable prepare(BalanceChange change) {
        PurchaseResponse purchase = purchase("50.00");
        long invoiceId = invoiceOf(purchase);
        return switch (change) {
            case DEBIT_ADJUSTMENT -> {
                cardPurchases.cancel(cardId, purchase.id());
                yield () -> adjust(invoiceId, AdjustmentKind.FEE, "50.00");
            }
            case CREDIT_REVERSAL -> {
                long creditId = adjust(invoiceId, AdjustmentKind.CREDIT, "50.00");
                yield () -> assertThat(adjustments.reverse(cardId, invoiceId, creditId).status())
                        .isEqualTo(AdjustmentStatus.REVERSED);
            }
            case PAYMENT_REVERSAL -> {
                long paymentId = pay(invoiceId, "50.00");
                yield () -> assertThat(payments.reverse(cardId, invoiceId, paymentId).status())
                        .isEqualTo(PaymentStatus.REVERSED);
            }
        };
    }

    private static void assertRefusedAsArchived(Runnable call) {
        assertThatThrownBy(call::run).isInstanceOfSatisfying(BusinessRuleException.class,
                refusal -> assertThat(refusal.getCode()).isEqualTo("CARD_ARCHIVED"));
    }

    private PurchaseResponse purchase(String amount) {
        return cardPurchases.create(cardId, new PurchaseRequest("Compra", null, categoryId,
                today(), new BigDecimal(amount), 1, null));
    }

    private static long invoiceOf(PurchaseResponse purchase) {
        return purchase.installments().getFirst().invoiceId();
    }

    private long adjust(long invoiceId, AdjustmentKind kind, String amount) {
        return adjustments.create(cardId, invoiceId, new AdjustmentRequest(
                kind, "Ajuste", new BigDecimal(amount), kind.isDebit() ? categoryId : null)).id();
    }

    private long pay(long invoiceId, String amount) {
        return payments.pay(cardId, invoiceId,
                new PaymentRequest(accountId, new BigDecimal(amount), today(), null)).id();
    }

    /**
     * Runs {@code first} and keeps its transaction open until {@code second}
     * is either blocked on a database lock or finished, then commits.
     */
    private void secondWaitsForFirst(Runnable first, Runnable second) {
        CountDownLatch done = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try {
            Future<?> holder = threads.submit(() -> {
                actAs(user);
                TransactionTemplate template = new TransactionTemplate(transactionManager);
                template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
                template.executeWithoutResult(tx -> {
                    first.run();
                    done.countDown();
                    await(commit);
                });
            });
            await(done);
            Future<?> waiting = threads.submit(() -> {
                actAs(user);
                second.run();
            });
            awaitBlockedOrDone(waiting);
            commit.countDown();
            finish(holder);
            finish(waiting);
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        } finally {
            commit.countDown();
            threads.shutdown();
        }
    }

    /** Releases both transactions at once, in whatever order the database picks. */
    private void startTogether(Runnable one, Runnable other) {
        CyclicBarrier start = new CyclicBarrier(2);
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try {
            Future<?> a = threads.submit(() -> releasedBy(start, one));
            Future<?> b = threads.submit(() -> releasedBy(start, other));
            finish(a);
            finish(b);
        } finally {
            threads.shutdown();
        }
    }

    private void releasedBy(CyclicBarrier start, Runnable operation) {
        actAs(user);
        try {
            start.await(30, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new AssertionError(e);
        }
        operation.run();
    }

    private static void finish(Future<?> operation) {
        try {
            operation.get(30, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            if (e.getCause() instanceof RuntimeException cause) {
                throw cause;
            }
            throw new AssertionError(e.getCause());
        } catch (InterruptedException | TimeoutException e) {
            throw new AssertionError(e);
        }
    }

    /** A database lock wait cannot signal a latch, so the server is asked. */
    private void awaitBlockedOrDone(Future<?> waiting) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (!waiting.isDone() && jdbc.queryForObject("""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND query ILIKE '%credit_card%'
                """, Long.class) == 0) {
            assertThat(System.nanoTime()).isLessThan(deadline);
            try {
                waiting.get(20, TimeUnit.MILLISECONDS);
            } catch (ExecutionException | TimeoutException e) {
                // The loop condition tells the two apart.
            }
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(60, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }

    private BigDecimal usedLimit() {
        actAs(user);
        return cardService.get(cardId, today()).limit().usedLimit();
    }

    private String paymentStatus(long paymentId) {
        return jdbc.queryForObject("SELECT status FROM credit_card_payments WHERE id = ?",
                String.class, paymentId);
    }

    private boolean archived() {
        return jdbc.queryForObject("SELECT archived FROM credit_cards WHERE id = ?",
                Boolean.class, cardId);
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    private long createdId(MockHttpServletRequestBuilder request, String body) throws Exception {
        String response = mockMvc.perform(request
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }
}
