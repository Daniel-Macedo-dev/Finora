package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.creditcard.InvoiceCycleCalculator.InvoiceCycle;
import com.finora.api.creditcard.purchase.CardPurchaseService;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseRequest;
import com.finora.api.legacyconversion.LegacyConversionEngine;
import com.finora.api.legacyconversion.LegacyConversionPreviewService.PreviewInput;
import com.finora.api.legacyconversion.LegacyCreditConversion;
import com.finora.api.wishlist.WishlistPurchaseService;
import com.finora.api.wishlist.WishlistPurchaseService.ExecutePurchaseRequest;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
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
 * A purchase must be judged by the card as it is once the card lock is held,
 * not as it was when the same transaction first read it.
 *
 * <p>Most paths are reproduced by loading the card in a transaction, committing
 * a change in another one and then calling the service in the first. The
 * conversion engine opens its own transaction, so there the change is held
 * under the card lock while the conversion waits for it.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class CardLockReloadIntegrationTest extends AbstractIntegrationTest {

    private static final int OLD_CLOSING_DAY = 20;
    private static final int OLD_DUE_DAY = 27;
    private static final int NEW_CLOSING_DAY = 5;
    private static final int NEW_DUE_DAY = 12;

    enum Path { NEW_PURCHASE, RECURRING_BILL, WISH, PURCHASE_EDIT, CONVERSION }

    @Autowired
    private CreditCardRepository cards;

    @Autowired
    private CardPurchaseService cardPurchases;

    @Autowired
    private WishlistPurchaseService wishlistPurchases;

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

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
    }

    @ParameterizedTest
    @EnumSource(Path.class)
    void limitLoweredDuringTheWaitRefusesThePurchase(Path path) throws Exception {
        long cardId = createCard("1000.00");
        Runnable purchase = prepare(path, cardId, today(), today());
        Map<String, Object> before = savedState(cardId);

        assertRefused(
                () -> changeConcurrently(path, cardId,
                        card -> card.setCreditLimit(new BigDecimal("100.00")), purchase),
                "INSUFFICIENT_CARD_LIMIT");

        assertThat(savedState(cardId)).isEqualTo(before);
    }

    @ParameterizedTest
    @EnumSource(Path.class)
    void limitRaisedDuringTheWaitAcceptsThePurchase(Path path) throws Exception {
        long cardId = createCard("100.00");
        Runnable purchase = prepare(path, cardId, today(), today());

        changeConcurrently(path, cardId,
                card -> card.setCreditLimit(new BigDecimal("1000.00")), purchase);

        assertThat(activeInstallmentTotal(cardId)).isEqualByComparingTo("500.00");
    }

    @ParameterizedTest
    @EnumSource(value = Path.class, names = "CONVERSION", mode = EnumSource.Mode.EXCLUDE)
    void cycleDaysChangedDuringTheWaitShapeTheNewInvoices(Path path) throws Exception {
        long cardId = createCard("1000.00");
        // An edit moves the purchase to months that have no invoice yet:
        // existing invoices rightly keep the dates they were created with.
        LocalDate date = path == Path.PURCHASE_EDIT ? midMonth(6) : midMonth(-3);
        Runnable purchase = prepare(path, cardId, date, today());

        changeConcurrently(path, cardId, this::moveCycleDays, purchase);

        assertThat(activeInvoices(cardId)).isEqualTo(cyclesWithNewDays(date));
    }

    @Test
    void cycleDaysChangedDuringTheWaitShapeTheConversionAndItsRecordedMonth() throws Exception {
        long cardId = createCard("1000.00");
        LocalDate date = midMonth(-3);
        long sourceId = createLegacyTransaction(date);
        AtomicReference<LegacyCreditConversion> converted = new AtomicReference<>();

        changeConcurrently(Path.CONVERSION, cardId, this::moveCycleDays,
                () -> converted.set(conversions.convert(user.id(),
                        new PreviewInput(sourceId, cardId, date, 2, null))));

        List<InvoiceCycle> invoices = activeInvoices(cardId);
        assertThat(invoices).isEqualTo(cyclesWithNewDays(date));
        assertThat(converted.get().getFirstInvoiceMonth())
                .isEqualTo(invoices.getFirst().referenceMonth());
    }

    // An edit is left out: it has no archived-card rule, with or without a wait.
    @ParameterizedTest
    @EnumSource(value = Path.class, names = "PURCHASE_EDIT", mode = EnumSource.Mode.EXCLUDE)
    void cardArchivedDuringTheWaitRefusesThePurchase(Path path) throws Exception {
        long cardId = createCard("1000.00");
        Runnable purchase = prepare(path, cardId, today(), today());
        Map<String, Object> before = savedState(cardId);

        assertRefused(
                () -> changeConcurrently(path, cardId, card -> card.setArchived(true), purchase),
                "CARD_ARCHIVED");

        assertThat(savedState(cardId)).isEqualTo(before);
    }

    @Test
    void anUnsavedCardChangeInTheSameTransactionSurvivesTheLock() throws Exception {
        long cardId = createCard("100.00");

        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            cards.findById(cardId).orElseThrow().setCreditLimit(new BigDecimal("1000.00"));
            cardPurchases.createForCommitment(user.id(), cardId, request(today(), "500.00"), null);
        });

        assertThat(jdbc.queryForObject("SELECT credit_limit FROM credit_cards WHERE id = ?",
                BigDecimal.class, cardId)).isEqualByComparingTo("1000.00");
        assertThat(activeInstallmentTotal(cardId)).isEqualByComparingTo("500.00");
    }

    /**
     * Commits whatever the path needs beforehand and returns the call, through
     * the real service entry point, that charges 500.00 to the card.
     */
    private Runnable prepare(Path path, long cardId, LocalDate date, LocalDate originalDate)
            throws Exception {
        return switch (path) {
            case NEW_PURCHASE -> () -> {
                actAs(user);
                cardPurchases.create(cardId, request(date, "500.00"));
            };
            case RECURRING_BILL -> () -> cardPurchases.createForCommitment(
                    user.id(), cardId, request(date, "500.00"), null);
            case WISH -> {
                long itemId = createdId(post("/api/wishlist"), """
                        {"name": "Cadeira", "priority": "HIGH", "categoryId": %d}
                        """.formatted(categoryId));
                long optionId = createdId(post("/api/wishlist/%d/options".formatted(itemId)), """
                        {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 500.00,
                         "installmentCount": 2, "installmentAmount": 250.00}
                        """);
                yield () -> {
                    actAs(user);
                    wishlistPurchases.execute(itemId,
                            new ExecutePurchaseRequest(optionId, null, cardId, date), today());
                };
            }
            case PURCHASE_EDIT -> {
                long purchaseId = createdId(
                        post("/api/credit-cards/%d/purchases".formatted(cardId)), """
                        {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                         "totalAmount": 50.00, "installmentCount": 1}
                        """.formatted(categoryId, originalDate));
                yield () -> {
                    actAs(user);
                    cardPurchases.update(cardId, purchaseId, request(date, "500.00"), today());
                };
            }
            case CONVERSION -> {
                long sourceId = createLegacyTransaction(date);
                yield () -> conversions.convert(user.id(),
                        new PreviewInput(sourceId, cardId, date, 2, null));
            }
        };
    }

    private void changeConcurrently(Path path, long cardId, Consumer<CreditCard> change,
                                    Runnable purchase) {
        if (path == Path.CONVERSION) {
            changeWhileThePurchaseWaits(cardId, change, purchase);
        } else {
            changeAfterTheCardWasLoaded(cardId, change, purchase);
        }
    }

    private void changeAfterTheCardWasLoaded(long cardId, Consumer<CreditCard> change,
                                             Runnable purchase) {
        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            cards.findById(cardId).orElseThrow();
            inNewTransaction().executeWithoutResult(
                    other -> change.accept(cards.findById(cardId).orElseThrow()));
            purchase.run();
        });
    }

    private void changeWhileThePurchaseWaits(long cardId, Consumer<CreditCard> change,
                                             Runnable purchase) {
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try {
            Future<?> editor = threads.submit(() -> inNewTransaction().executeWithoutResult(tx -> {
                change.accept(cards.findByIdAndUserIdForUpdate(cardId, user.id()).orElseThrow());
                locked.countDown();
                await(commit);
            }));
            await(locked);
            Future<?> waiting = threads.submit(purchase);
            awaitSessionBlockedOnTheCard(waiting);
            commit.countDown();
            editor.get(30, TimeUnit.SECONDS);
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

    private void awaitSessionBlockedOnTheCard(Future<?> waiting) throws InterruptedException {
        for (int attempt = 0; attempt < 600 && !waiting.isDone(); attempt++) {
            Long blocked = jdbc.queryForObject("""
                    SELECT count(*) FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'
                      AND query ILIKE '%credit_cards%'
                    """, Long.class);
            if (blocked > 0) {
                return;
            }
            Thread.sleep(50);
        }
        fail("the purchase never waited for the card lock");
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(60, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }

    private TransactionTemplate inNewTransaction() {
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        return template;
    }

    private static void assertRefused(Runnable call, String code) {
        assertThatThrownBy(call::run).isInstanceOfSatisfying(BusinessRuleException.class,
                refusal -> assertThat(refusal.getCode()).isEqualTo(code));
    }

    private void moveCycleDays(CreditCard card) {
        card.setClosingDay(NEW_CLOSING_DAY);
        card.setDueDay(NEW_DUE_DAY);
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    /** The 15th sits between the old and the new closing day. */
    private LocalDate midMonth(int monthsFromNow) {
        return YearMonth.from(today()).plusMonths(monthsFromNow).atDay(15);
    }

    /** The two invoices a two-installment purchase must open under the new days. */
    private static List<InvoiceCycle> cyclesWithNewDays(LocalDate purchaseDate) {
        YearMonth first = InvoiceCycleCalculator
                .cycleForPurchase(NEW_CLOSING_DAY, NEW_DUE_DAY, purchaseDate)
                .referenceMonth();
        return List.of(
                InvoiceCycleCalculator.cycleFor(NEW_CLOSING_DAY, NEW_DUE_DAY, first),
                InvoiceCycleCalculator.cycleFor(NEW_CLOSING_DAY, NEW_DUE_DAY, first.plusMonths(1)));
    }

    private List<InvoiceCycle> activeInvoices(long cardId) {
        return jdbc.query("""
                SELECT v.reference_month, v.closing_date, v.due_date
                FROM credit_card_installments i
                JOIN credit_card_invoices v ON v.id = i.invoice_id
                JOIN credit_card_purchases p ON p.id = i.purchase_id
                WHERE p.card_id = ? AND i.status = 'ACTIVE'
                ORDER BY v.reference_month
                """, (row, index) -> new InvoiceCycle(
                YearMonth.from(row.getObject("reference_month", LocalDate.class)),
                row.getObject("closing_date", LocalDate.class),
                row.getObject("due_date", LocalDate.class)), cardId);
    }

    private BigDecimal activeInstallmentTotal(long cardId) {
        return jdbc.queryForObject("""
                SELECT COALESCE(sum(i.amount), 0) FROM credit_card_installments i
                JOIN credit_card_purchases p ON p.id = i.purchase_id
                WHERE p.card_id = ? AND i.status = 'ACTIVE'
                """, BigDecimal.class, cardId);
    }

    private Map<String, Object> savedState(long cardId) {
        return jdbc.queryForMap("""
                SELECT
                  (SELECT count(*) FROM credit_card_purchases WHERE card_id = ?) AS purchases,
                  (SELECT COALESCE(sum(total_amount), 0) FROM credit_card_purchases
                    WHERE card_id = ?) AS purchased,
                  (SELECT count(*) FROM credit_card_invoices WHERE card_id = ?) AS invoices,
                  (SELECT count(*) FROM credit_card_installments i
                    JOIN credit_card_purchases p ON p.id = i.purchase_id
                    WHERE p.card_id = ?) AS installments,
                  (SELECT count(*) FROM legacy_credit_conversions WHERE card_id = ?) AS conversions,
                  (SELECT count(*) FROM wishlist_items
                    WHERE user_id = ? AND status = 'PURCHASED') AS wishes_bought,
                  (SELECT count(*) FROM transactions
                    WHERE user_id = ? AND NOT financially_active) AS sources_deactivated
                """, cardId, cardId, cardId, cardId, cardId, user.id(), user.id());
    }

    private PurchaseRequest request(LocalDate date, String amount) {
        return new PurchaseRequest("Compra", null, categoryId, date, new BigDecimal(amount), 2, null);
    }

    private long createCard(String limit) throws Exception {
        return createdId(post("/api/credit-cards"), """
                {"name": "Cartão", "brand": "VISA", "creditLimit": %s,
                 "closingDay": %d, "dueDay": %d}
                """.formatted(limit, OLD_CLOSING_DAY, OLD_DUE_DAY));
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
