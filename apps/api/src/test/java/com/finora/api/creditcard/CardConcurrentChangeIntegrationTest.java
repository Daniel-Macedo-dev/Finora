package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.creditcard.CreditCardDtos.CreditCardRequest;
import com.finora.api.creditcard.purchase.CardPurchaseService;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseRequest;
import com.finora.api.legacyconversion.LegacyConversionEngine;
import com.finora.api.legacyconversion.LegacyConversionPreviewService.PreviewInput;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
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
 * Two real transactions on the same card: the first does its work and stays
 * open, the second starts and, where the card lock applies, waits for it.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class CardConcurrentChangeIntegrationTest extends AbstractIntegrationTest {

    private static final int CLOSING_DAY = 20;
    private static final int DUE_DAY = 27;

    enum FinancialEdit { AMOUNT, DATE, INSTALLMENT_COUNT }

    @Autowired
    private CreditCardRepository cards;

    @Autowired
    private CreditCardService cardService;

    @Autowired
    private CardPurchaseService cardPurchases;

    @Autowired
    private LegacyConversionEngine conversions;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long categoryId;
    private long cardId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
        cardId = createdId(post("/api/credit-cards"), """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 1000.00,
                 "closingDay": %d, "dueDay": %d}
                """.formatted(CLOSING_DAY, DUE_DAY));
    }

    @ParameterizedTest
    @EnumSource(FinancialEdit.class)
    void aFinancialEditWaitingForACancellationIsRefused(FinancialEdit edit) throws Exception {
        long purchaseId = createPurchase();
        PurchaseRequest request = switch (edit) {
            case AMOUNT -> request("Compra", today(), "500.00", 1);
            case DATE -> request("Compra", today().plusMonths(1), "50.00", 1);
            case INSTALLMENT_COUNT -> request("Compra", today(), "50.00", 3);
        };

        assertRefused(() -> secondWaitsForFirst(
                        () -> cardPurchases.cancel(cardId, purchaseId),
                        () -> cardPurchases.update(cardId, purchaseId, request, today())),
                "PURCHASE_NOT_ACTIVE");

        assertCancelled(purchaseId);
    }

    @Test
    void aDescriptionEditWaitingForACancellationIsRefused() throws Exception {
        long purchaseId = createPurchase();

        assertRefused(() -> secondWaitsForFirst(
                        () -> cardPurchases.cancel(cardId, purchaseId),
                        () -> cardPurchases.update(cardId, purchaseId,
                                request("Outra descrição", today(), "50.00", 1), today())),
                "PURCHASE_NOT_ACTIVE");

        assertCancelled(purchaseId);
        assertThat(purchase(purchaseId)).containsEntry("description", "Compra");
    }

    @Test
    void aSecondCancellationWaitingForTheFirstIsRefused() throws Exception {
        long purchaseId = createPurchase();

        assertRefused(() -> secondWaitsForFirst(
                        () -> cardPurchases.cancel(cardId, purchaseId),
                        () -> cardPurchases.cancel(cardId, purchaseId)),
                "PURCHASE_NOT_ACTIVE");

        assertCancelled(purchaseId);
    }

    @Test
    void aCancellationWaitingForAnEditKeepsTheEditedValues() throws Exception {
        long purchaseId = createPurchase();

        secondWaitsForFirst(
                () -> cardPurchases.update(cardId, purchaseId,
                        request("Compra", today(), "500.00", 1), today()),
                () -> cardPurchases.cancel(cardId, purchaseId));

        assertThat((BigDecimal) purchase(purchaseId).get("total_amount"))
                .isEqualByComparingTo("500.00");
        assertThat(purchase(purchaseId)).containsEntry("status", "CANCELLED");
        assertThat(activeInstallments(purchaseId)).isZero();
    }

    @Test
    void anArchiveWaitingForAPurchaseIsRefused() throws Exception {
        assertRefused(() -> secondWaitsForFirst(
                        () -> cardPurchases.create(cardId,
                                request("Compra", today(), "50.00", 1)),
                        () -> cardService.archive(cardId, today())),
                "CARD_HAS_OUTSTANDING_BALANCE");

        assertThat(archived()).isFalse();
        assertThat(purchaseCount()).isEqualTo(1);
    }

    @Test
    void aPurchaseWaitingForAnArchiveIsRefused() throws Exception {
        assertRefused(() -> secondWaitsForFirst(
                        () -> cardService.archive(cardId, today()),
                        () -> cardPurchases.create(cardId,
                                request("Compra", today(), "50.00", 1))),
                "CARD_ARCHIVED");

        assertThat(archived()).isTrue();
        assertThat(purchaseCount()).isZero();
    }

    @Test
    void aCardEditWaitingForAnArchiveDoesNotBringTheCardBack() throws Exception {
        secondWaitsForFirst(
                () -> cardService.archive(cardId, today()),
                () -> cardService.update(cardId, new CreditCardRequest("Cartão", null,
                        CreditCardBrand.VISA, null, new BigDecimal("2000.00"),
                        CLOSING_DAY, DUE_DAY, null, null), today()));

        assertThat(archived()).isTrue();
        assertThat(jdbc.queryForObject("SELECT credit_limit FROM credit_cards WHERE id = ?",
                BigDecimal.class, cardId)).isEqualByComparingTo("2000.00");
    }

    @Test
    void aConfirmedMonthMadeWrongByACycleChangeRefusesTheConversion() throws Exception {
        // The 15th sits between the old and the new closing day.
        LocalDate date = YearMonth.from(today()).minusMonths(3).atDay(15);
        long sourceId = createLegacyTransaction(date);
        YearMonth confirmed = InvoiceCycleCalculator
                .cycleForPurchase(CLOSING_DAY, DUE_DAY, date)
                .referenceMonth();

        assertRefused(() -> secondWaitsForFirst(
                        () -> changeLockedCard(card -> {
                            card.setClosingDay(5);
                            card.setDueDay(12);
                        }),
                        () -> conversions.convert(user.id(),
                                new PreviewInput(sourceId, cardId, date, 2, confirmed))),
                "FIRST_INVOICE_MISMATCH");

        assertThat(purchaseCount()).isZero();
        assertThat(count("SELECT count(*) FROM credit_card_invoices WHERE card_id = ?", cardId))
                .isZero();
        assertThat(count("SELECT count(*) FROM legacy_credit_conversions WHERE card_id = ?",
                cardId)).isZero();
        assertThat(jdbc.queryForObject("SELECT financially_active FROM transactions WHERE id = ?",
                Boolean.class, sourceId)).isTrue();
    }

    @Test
    void aRecurringBillSeesTheLimitLoweredWhileItWaited() throws Exception {
        LocalDate dueDate = YearMonth.from(today()).minusMonths(1).atDay(5);
        long commitmentId = createdId(post("/api/commitments"), """
                {"description": "Assinatura", "amount": 500.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": 5, "startDate": "%s",
                 "targetKind": "CREDIT_CARD_PURCHASE", "creditCardId": %d,
                 "installmentCount": 2}
                """.formatted(categoryId, dueDate.withDayOfMonth(1), cardId));

        secondWaitsForFirst(
                () -> changeLockedCard(card -> card.setCreditLimit(new BigDecimal("100.00"))),
                () -> materialize(commitmentId, dueDate));

        assertThat(purchaseCount()).isZero();
    }

    private void materialize(long commitmentId, LocalDate date) {
        try {
            mockMvc.perform(post("/api/commitments/%d/occurrences/%s/materialize"
                            .formatted(commitmentId, date))
                            .cookie(user.session()).with(csrf()))
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("INSUFFICIENT_CARD_LIMIT"));
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }

    private void changeLockedCard(Consumer<CreditCard> change) {
        change.accept(cards.findByIdAndUserIdForUpdate(cardId, user.id()).orElseThrow());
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
            holder.get(30, TimeUnit.SECONDS);
            waiting.get(30, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            if (e.getCause() instanceof RuntimeException cause) {
                throw cause;
            }
            throw new AssertionError(e.getCause());
        } catch (InterruptedException | TimeoutException e) {
            throw new AssertionError(e);
        } finally {
            commit.countDown();
            threads.shutdown();
        }
    }

    /** A database lock wait cannot signal a latch, so the server is asked. */
    private void awaitBlockedOrDone(Future<?> waiting) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (!waiting.isDone() && count("""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND query ILIKE ?
                """, "%credit_card%") == 0) {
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

    private static void assertRefused(Runnable call, String code) {
        assertThatThrownBy(call::run).isInstanceOfSatisfying(BusinessRuleException.class,
                refusal -> assertThat(refusal.getCode()).isEqualTo(code));
    }

    private void assertCancelled(long purchaseId) {
        assertThat(purchase(purchaseId)).containsEntry("status", "CANCELLED");
        assertThat((BigDecimal) purchase(purchaseId).get("total_amount"))
                .isEqualByComparingTo("50.00");
        // Every installment left is cancelled, so none consumes the limit.
        assertThat(activeInstallments(purchaseId)).isZero();
    }

    private Map<String, Object> purchase(long purchaseId) {
        return jdbc.queryForMap("SELECT status, description, total_amount "
                + "FROM credit_card_purchases WHERE id = ?", purchaseId);
    }

    private long activeInstallments(long purchaseId) {
        return count("SELECT count(*) FROM credit_card_installments "
                + "WHERE purchase_id = ? AND status = 'ACTIVE'", purchaseId);
    }

    private long purchaseCount() {
        return count("SELECT count(*) FROM credit_card_purchases WHERE card_id = ?", cardId);
    }

    private long count(String sql, Object argument) {
        return jdbc.queryForObject(sql, Long.class, argument);
    }

    private boolean archived() {
        return jdbc.queryForObject("SELECT archived FROM credit_cards WHERE id = ?",
                Boolean.class, cardId);
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    private long createPurchase() {
        actAs(user);
        return cardPurchases.create(cardId, request("Compra", today(), "50.00", 1)).id();
    }

    private PurchaseRequest request(String description, LocalDate date, String amount,
                                    int installments) {
        return new PurchaseRequest(description, null, categoryId, date, new BigDecimal(amount),
                installments, null);
    }

    /** A pre-card-era CREDIT expense of 500.00, forged as migration V7 did. */
    private long createLegacyTransaction(LocalDate date) throws Exception {
        long id = createdId(post("/api/transactions"), """
                {"type": "EXPENSE", "amount": 500.00, "description": "Compra antiga",
                 "date": "%s", "categoryId": %d}
                """.formatted(date, categoryId));
        jdbc.update("UPDATE transactions SET payment_method = 'CREDIT', legacy_credit = TRUE "
                + "WHERE id = ?", id);
        return id;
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
