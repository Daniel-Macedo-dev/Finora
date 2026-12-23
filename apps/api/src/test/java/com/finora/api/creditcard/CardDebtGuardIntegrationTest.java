package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.creditcard.adjustment.AdjustmentDtos.AdjustmentRequest;
import com.finora.api.creditcard.adjustment.AdjustmentKind;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentService;
import com.finora.api.creditcard.invoice.CardInvoiceRepository;
import com.finora.api.creditcard.payment.InvoicePaymentService;
import com.finora.api.creditcard.payment.PaymentDtos.PaymentRequest;
import com.finora.api.creditcard.purchase.CardPurchaseService;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseRequest;
import com.finora.api.legacyconversion.LegacyConversionEngine;
import com.finora.api.legacyconversion.LegacyConversionPreviewService.PreviewInput;
import com.finora.api.legacyconversion.LegacyCreditConversion;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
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
import tools.jackson.databind.JsonNode;

/**
 * No change to a purchase or to a card may hide a debt: an archived card keeps
 * its purchase values, no invoice is left below zero by a cancel or an edit,
 * and archiving looks at every invoice.
 *
 * <p>Runs outside a test transaction so that a refusal really rolls back.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class CardDebtGuardIntegrationTest extends AbstractIntegrationTest {

    private static final String ARCHIVED_EDIT =
            "Este cartão está arquivado. Desarquive-o para alterar os valores da compra.";
    private static final String COVERED_CANCEL =
            "Uma fatura desta compra tem um crédito e ficaria negativa. "
                    + "Estorne esse crédito na fatura antes de cancelar a compra.";
    private static final String COVERED_EDIT =
            "Uma fatura desta compra tem um crédito e ficaria negativa. "
                    + "Estorne esse crédito na fatura antes de alterar os valores da compra.";
    private static final String COVERED_CANCEL_ARCHIVED =
            "Uma fatura desta compra tem um crédito e ficaria negativa. "
                    + "Este cartão está arquivado: desarquive-o e estorne esse crédito "
                    + "na fatura antes de cancelar a compra.";

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private InvoiceAdjustmentService adjustments;

    @Autowired
    private CreditCardService creditCards;

    @Autowired
    private LegacyConversionEngine conversions;

    @Autowired
    private CardPurchaseService purchases;

    @Autowired
    private InvoicePaymentService payments;

    @Autowired
    private CardInvoiceRepository invoices;

    private TestUser user;
    private Long categoryId;
    private long cardId;

    private record Answer(int status, String code, String detail) {
    }

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
        cardId = createdId(post("/api/credit-cards"), """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 1000.00,
                 "closingDay": 20, "dueDay": 27}
                """);
    }

    // ── an archived card keeps its purchase values ───────────────────────────

    @ParameterizedTest
    @CsvSource({"80.00, 0, 1", "50.00, 2, 1", "50.00, 0, 2"})
    void anArchivedCardRefusesAChangeOfValues(String amount, int monthsLater, int installments)
            throws Exception {
        long purchaseId = coveredPurchaseOnAnArchivedCard();
        Map<String, Object> before = savedState();

        assertRefused(edit(purchaseId, "Compra", amount, today().plusMonths(monthsLater),
                installments), "CARD_ARCHIVED", ARCHIVED_EDIT);

        assertThat(savedState()).isEqualTo(before);
    }

    @Test
    void anArchivedCardStillTakesAChangeOfDescription() throws Exception {
        long purchaseId = coveredPurchaseOnAnArchivedCard();

        assertThat(edit(purchaseId, "Cadeira", "50.00", today(), 1).status()).isEqualTo(200);

        assertThat(jdbc.queryForObject(
                "SELECT description FROM credit_card_purchases WHERE id = ?",
                String.class, purchaseId)).isEqualTo("Cadeira");
    }

    @Test
    void theEditWorksOnceTheCardIsUnarchived() throws Exception {
        long purchaseId = coveredPurchaseOnAnArchivedCard();
        assertThat(send(post(card() + "/unarchive"), null).status()).isEqualTo(200);

        assertThat(edit(purchaseId, "Compra", "80.00", today(), 1).status()).isEqualTo(200);

        assertThat(usedLimit()).isEqualByComparingTo("30");
    }

    // ── a credit is never left without its purchase ──────────────────────────

    @ParameterizedTest
    @CsvSource({"50.00, 50.00", "100.00, 30.00"})
    void aPurchaseCoveredByACreditCannotBeCancelledUntilTheCreditIsReversed(
            String amount, String credited) throws Exception {
        long purchaseId = purchase(amount, today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);
        long creditId = credit(invoiceId, credited);
        Map<String, Object> before = savedState();

        assertRefused(cancel(purchaseId), "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL);
        assertThat(savedState()).isEqualTo(before);

        reverseCredit(invoiceId, creditId);
        assertThat(cancel(purchaseId).status()).isEqualTo(200);
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @Test
    void theRefusalOnAnArchivedCardSaysToUnarchiveItFirst() throws Exception {
        long purchaseId = coveredPurchaseOnAnArchivedCard();
        Map<String, Object> before = savedState();

        assertRefused(cancel(purchaseId), "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL_ARCHIVED);

        assertThat(savedState()).isEqualTo(before);
    }

    @Test
    void aCreditThatOtherPurchasesStillCoverDoesNotBlockTheCancel() throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        purchase("80.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");

        assertThat(cancel(purchaseId).status()).isEqualTo(200);

        assertThat(usedLimit()).isEqualByComparingTo("30");
    }

    @Test
    void aCreditedInvoiceCannotHideAnotherUnpaidOne() throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");

        cancel(purchaseId);
        purchase("50.00", today().minusMonths(2), 1);

        assertRefused(send(post(card() + "/archive"), null), "CARD_HAS_OUTSTANDING_BALANCE",
                null);
        assertThat(isArchived()).isFalse();
    }

    @ParameterizedTest
    @CsvSource({"30.00, 0", "50.00, 2"})
    void anEditThatWouldLeaveTheCreditedInvoiceBelowZeroIsRefused(String amount, int monthsLater)
            throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");
        Map<String, Object> before = savedState();

        assertRefused(edit(purchaseId, "Outra", amount, today().plusMonths(monthsLater), 1),
                "PURCHASE_COVERED_BY_CREDIT", COVERED_EDIT);

        assertThat(savedState()).isEqualTo(before);
    }

    @ParameterizedTest
    @CsvSource({"45.00, 3", "90.00, 1"})
    void aCreditOnTheSecondInstallmentGuardsEditAndCancel(String amount, int installments)
            throws Exception {
        long purchaseId = purchase("90.00", today(), 3);
        credit(invoiceOf(purchaseId, 2), "20.00");
        Map<String, Object> before = savedState();

        assertRefused(edit(purchaseId, "Compra", amount, today(), installments),
                "PURCHASE_COVERED_BY_CREDIT", COVERED_EDIT);
        assertRefused(cancel(purchaseId), "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL);

        assertThat(savedState()).isEqualTo(before);
    }

    @Test
    void anEditThatLeavesTheCreditedInvoiceAtZeroIsAccepted() throws Exception {
        long purchaseId = purchase("90.00", today(), 3);
        credit(invoiceOf(purchaseId, 2), "20.00");

        assertThat(edit(purchaseId, "Compra", "60.00", today(), 3).status()).isEqualTo(200);

        assertThat(usedLimit()).isEqualByComparingTo("40");
    }

    // ── the reversals that cancel a purchase ─────────────────────────────────

    @Test
    void anOccurrenceCoveredByACreditKeepsItsStateUntilTheCreditIsReversed() throws Exception {
        long billId = createdId(post("/api/commitments"), """
                {"description": "Assinatura", "amount": 50.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "targetKind": "CREDIT_CARD_PURCHASE", "creditCardId": %d,
                 "installmentCount": 1}
                """.formatted(categoryId, today().getDayOfMonth(), today(), cardId));
        String occurrence = "/api/commitments/%d/occurrences/%s".formatted(billId, today());
        assertThat(send(post(occurrence + "/materialize"), null).status()).isEqualTo(200);
        long purchaseId = jdbc.queryForObject(
                "SELECT id FROM credit_card_purchases WHERE card_id = ?", Long.class, cardId);
        long invoiceId = invoiceOf(purchaseId, 1);
        long creditId = credit(invoiceId, "50.00");

        assertRefused(send(post(occurrence + "/reverse"), null),
                "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL);
        assertThat(occurrenceState(billId)).isEqualTo("MATERIALIZED:" + purchaseId);
        assertThat(purchaseStatus(purchaseId)).isEqualTo("ACTIVE");

        reverseCredit(invoiceId, creditId);
        assertThat(send(post(occurrence + "/reverse"), null).status()).isEqualTo(200);
        assertThat(occurrenceState(billId)).startsWith("REVERSED");
        assertThat(purchaseStatus(purchaseId)).isEqualTo("CANCELLED");
    }

    @Test
    void aConversionCoveredByACreditStaysActiveUntilTheCreditIsReversed() throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        long purchaseId = conversion.getCardPurchaseId();
        long invoiceId = invoiceOf(purchaseId, 1);
        long creditId = credit(invoiceId, "50.00");
        String reverse = "/api/legacy-conversions/%d/reverse".formatted(conversion.getId());

        assertRefused(send(post(reverse), null), "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL);
        assertThat(conversionState(conversion.getId())).isEqualTo("ACTIVE:false");
        assertThat(purchaseStatus(purchaseId)).isEqualTo("ACTIVE");

        reverseCredit(invoiceId, creditId);
        assertThat(send(post(reverse), null).status()).isEqualTo(200);
        assertThat(conversionState(conversion.getId())).isEqualTo("REVERSED:true");
        assertThat(purchaseStatus(purchaseId)).isEqualTo("CANCELLED");
    }

    // ── a conversion says what would refuse its reversal ─────────────────────

    @ParameterizedTest
    @CsvSource({"false", "true"})
    void aConversionCoveredByACreditSaysSoBeforeTheReversal(boolean archived) throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        credit(invoiceOf(conversion.getCardPurchaseId(), 1), "50.00");
        if (archived) {
            assertThat(send(post(card() + "/archive"), null).status()).isEqualTo(200);
        }

        assertCoveredByCredit(conversion,
                archived ? COVERED_CANCEL_ARCHIVED : COVERED_CANCEL);
    }

    @Test
    void aCreditOnTheSecondInstallmentAloneBlocksTheConversionReversal() throws Exception {
        LegacyCreditConversion conversion = conversion("90.00", 3);
        credit(invoiceOf(conversion.getCardPurchaseId(), 2), "20.00");

        assertCoveredByCredit(conversion, COVERED_CANCEL);
    }

    @ParameterizedTest
    @ValueSource(strings = {"50.00", "80.00"})
    void aCreditThatOtherPurchasesStillCoverLeavesTheConversionReversible(String other)
            throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        purchase(other, today(), 1);
        credit(invoiceOf(conversion.getCardPurchaseId(), 1), "50.00");

        assertReversal(conversion, true, null, null);
        assertThat(send(post(reversePath(conversion)), null).status()).isEqualTo(200);
    }

    @Test
    void aConversionIsReversibleAgainOnceTheCreditIsReversed() throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        long invoiceId = invoiceOf(conversion.getCardPurchaseId(), 1);
        long creditId = credit(invoiceId, "50.00");

        reverseCredit(invoiceId, creditId);

        assertReversal(conversion, true, null, null);
    }

    @Test
    void aPaidInvoiceIsAnnouncedAheadOfTheCredit() throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        long invoiceId = invoiceOf(conversion.getCardPurchaseId(), 1);
        credit(invoiceId, "20.00");
        assertThat(send(post("%s/invoices/%d/payments".formatted(card(), invoiceId)),
                paymentBody(account(), "30.00")).status()).isEqualTo(201);

        assertReversal(conversion, false, "CONVERSION_SETTLED",
                "Uma fatura da compra gerada já recebeu pagamento; "
                        + "estorne o pagamento antes de estornar a conversão.");
    }

    @Test
    void aReversedConversionStillSaysItWasReversed() throws Exception {
        LegacyCreditConversion conversion = conversion("50.00", 1);
        assertThat(send(post(reversePath(conversion)), null).status()).isEqualTo(200);

        assertReversal(conversion, false, "CONVERSION_NOT_ACTIVE",
                "Esta conversão já foi estornada.");
    }

    // ── archiving looks at every invoice ─────────────────────────────────────

    @Test
    void aNegativeInvoiceAlreadySavedDoesNotHideAnUnpaidOne() throws Exception {
        leaveASavedNegativeInvoice();
        purchase("50.00", today().minusMonths(2), 1);
        assertThat(usedLimit()).isEqualByComparingTo("0");

        assertRefused(send(post(card() + "/archive"), null), "CARD_HAS_OUTSTANDING_BALANCE",
                null);

        assertThat(isArchived()).isFalse();
    }

    @Test
    void aCardWithEveryInvoiceAtZeroOrBelowCanBeArchived() throws Exception {
        leaveASavedNegativeInvoice();
        long settled = purchase("50.00", today().minusMonths(2), 1);
        credit(invoiceOf(settled, 1), "50.00");

        assertThat(send(post(card() + "/archive"), null).status()).isEqualTo(200);

        assertThat(isArchived()).isTrue();
    }

    // ── what is committed during the wait for the card ───────────────────────

    @ParameterizedTest
    @ValueSource(strings = {"EDIT", "CANCEL"})
    void aCreditCommittedDuringTheWaitIsSeen(String operation) throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);

        Answer answer = whileAnotherChangeHoldsTheCard(
                () -> adjustments.create(cardId, invoiceId, new AdjustmentRequest(
                        AdjustmentKind.CREDIT, "Crédito", new BigDecimal("50.00"), null)),
                () -> operation.equals("EDIT")
                        ? edit(purchaseId, "Compra", "30.00", today(), 1)
                        : cancel(purchaseId));

        assertRefused(answer, "PURCHASE_COVERED_BY_CREDIT",
                operation.equals("EDIT") ? COVERED_EDIT : COVERED_CANCEL);
        assertThat(purchaseStatus(purchaseId)).isEqualTo("ACTIVE");
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @ParameterizedTest
    @ValueSource(strings = {"EDIT", "CANCEL"})
    void anArchiveCommittedDuringTheWaitIsSeen(String operation) throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");

        Answer answer = whileAnotherChangeHoldsTheCard(
                () -> creditCards.archive(cardId, today()),
                () -> operation.equals("EDIT")
                        ? edit(purchaseId, "Compra", "80.00", today(), 1)
                        : cancel(purchaseId));

        if (operation.equals("EDIT")) {
            assertRefused(answer, "CARD_ARCHIVED", ARCHIVED_EDIT);
        } else {
            assertRefused(answer, "PURCHASE_COVERED_BY_CREDIT", COVERED_CANCEL_ARCHIVED);
        }
        assertThat(purchaseStatus(purchaseId)).isEqualTo("ACTIVE");
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    // ── payments and purchase changes wait for each other ────────────────────

    @ParameterizedTest
    @ValueSource(strings = {"EDIT", "CANCEL"})
    void aPaymentCommittedDuringTheWaitIsSeen(String operation) throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);
        long accountId = account();

        Answer answer = whileAnotherChangeHoldsTheCard(
                () -> payments.pay(cardId, invoiceId, new PaymentRequest(
                        accountId, new BigDecimal("50.00"), today(), null)),
                () -> operation.equals("EDIT")
                        ? edit(purchaseId, "Compra", "30.00", today(), 1)
                        : cancel(purchaseId));

        assertRefused(answer, "PURCHASE_INVOICE_ALREADY_PAID", null);
        assertThat(purchaseStatus(purchaseId)).isEqualTo("ACTIVE");
        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @ParameterizedTest
    @ValueSource(strings = {"EDIT", "CANCEL"})
    void aPaymentWaitingForAPurchaseChangeSeesWhatIsStillOwed(String operation)
            throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);
        long accountId = account();

        Answer answer = whileAnotherChangeHoldsTheCard(
                () -> {
                    if (operation.equals("EDIT")) {
                        purchases.update(cardId, purchaseId, new PurchaseRequest("Compra", null,
                                categoryId, today(), new BigDecimal("30.00"), 1, null), today());
                    } else {
                        purchases.cancel(cardId, purchaseId);
                    }
                },
                () -> send(post("%s/invoices/%d/payments".formatted(card(), invoiceId)),
                        paymentBody(accountId, "50.00")));

        assertRefused(answer, "PAYMENT_EXCEEDS_OUTSTANDING", null);
        assertThat(usedLimit()).isEqualByComparingTo(operation.equals("EDIT") ? "30" : "0");
    }

    @Test
    void aPaymentJudgesTheInvoiceAsItIsUnderTheLock() throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);
        long accountId = account();
        TransactionTemplate meanwhile = new TransactionTemplate(transactionManager);
        meanwhile.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        actAs(user);

        assertThatThrownBy(() -> new TransactionTemplate(transactionManager)
                .executeWithoutResult(tx -> {
                    invoices.findById(invoiceId).orElseThrow();
                    meanwhile.executeWithoutResult(
                            other -> purchases.cancel(cardId, purchaseId));
                    payments.pay(cardId, invoiceId, new PaymentRequest(
                            accountId, new BigDecimal("50.00"), today(), null));
                }))
                .isInstanceOfSatisfying(BusinessRuleException.class, refusal ->
                        assertThat(refusal.getCode()).isEqualTo("PAYMENT_EXCEEDS_OUTSTANDING"));
    }

    // ── ownership ────────────────────────────────────────────────────────────

    @Test
    void anotherUsersCardOrPurchaseStaysNotFound() throws Exception {
        long purchaseId = coveredPurchaseOnAnArchivedCard();
        Map<String, Object> before = savedState();
        TestUser owner = user;
        user = registerUser();
        long strangersCard = createdId(post("/api/credit-cards"), """
                {"name": "Meu", "brand": "VISA", "creditLimit": 1000.00,
                 "closingDay": 20, "dueDay": 27}
                """);
        Long strangersCategory = categoryId(user, "Compras", CategoryType.EXPENSE);
        String body = purchaseBody(strangersCategory, "Compra", "80.00", today(), 1);
        long invoiceId = invoiceOf(purchaseId, 1);
        String payment = paymentBody(account(), "1.00");

        for (long card : new long[] {cardId, strangersCard}) {
            String path = "/api/credit-cards/%d/purchases/%d".formatted(card, purchaseId);
            assertThat(send(put(path), body).status()).isEqualTo(404);
            assertThat(send(post(path + "/cancel"), null).status()).isEqualTo(404);
            assertThat(send(post("/api/credit-cards/%d/invoices/%d/payments"
                    .formatted(card, invoiceId)), payment).status()).isEqualTo(404);
        }
        assertThat(send(post(card() + "/archive"), null).status()).isEqualTo(404);

        user = owner;
        assertThat(savedState()).isEqualTo(before);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private interface Request {
        Answer run() throws Exception;
    }

    /**
     * Runs {@code change}, which locks the card, keeps its transaction open
     * until {@code request} is blocked on that lock, then commits.
     */
    private Answer whileAnotherChangeHoldsTheCard(Runnable change, Request request)
            throws Exception {
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try {
            Future<?> holder = threads.submit(() ->
                    new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
                        actAs(user);
                        change.run();
                        locked.countDown();
                        await(commit);
                    }));
            await(locked);
            Future<Answer> waiting = threads.submit(request::run);
            awaitSessionBlockedOnTheCard(waiting);
            commit.countDown();
            holder.get(30, TimeUnit.SECONDS);
            return waiting.get(30, TimeUnit.SECONDS);
        } finally {
            commit.countDown();
            threads.shutdown();
        }
    }

    private void awaitSessionBlockedOnTheCard(Future<Answer> waiting) throws Exception {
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
        fail("the request never waited for the card lock"
                + (waiting.isDone() ? ", it answered " + waiting.get() : ""));
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(60, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }

    /** A legacy credit expense of today converted into a purchase on the card. */
    private LegacyCreditConversion conversion(String amount, int installments) throws Exception {
        long sourceId = createdId(post("/api/transactions"), """
                {"type": "EXPENSE", "amount": %s, "description": "Compra antiga",
                 "date": "%s", "categoryId": %d}
                """.formatted(amount, today(), categoryId));
        jdbc.update("UPDATE transactions SET payment_method = 'CREDIT', legacy_credit = TRUE "
                + "WHERE id = ?", sourceId);
        return conversions.convert(user.id(),
                new PreviewInput(sourceId, cardId, today(), installments, null));
    }

    private static String reversePath(LegacyCreditConversion conversion) {
        return "/api/legacy-conversions/%d/reverse".formatted(conversion.getId());
    }

    /** The detail announces the credit, changes nothing, and the reversal refuses alike. */
    private void assertCoveredByCredit(LegacyCreditConversion conversion, String message)
            throws Exception {
        Map<String, Object> before = savedState();

        assertReversal(conversion, false, "PURCHASE_COVERED_BY_CREDIT", message);
        assertThat(savedState()).isEqualTo(before);
        assertThat(conversionState(conversion.getId())).isEqualTo("ACTIVE:false");

        assertRefused(send(post(reversePath(conversion)), null),
                "PURCHASE_COVERED_BY_CREDIT", message);
    }

    private void assertReversal(LegacyCreditConversion conversion, boolean reversible,
                                String code, String message) throws Exception {
        var response = mockMvc.perform(get("/api/legacy-conversions/" + conversion.getId())
                .cookie(user.session())).andReturn().getResponse();
        String content = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus()).as(content).isEqualTo(200);
        JsonNode detail = objectMapper.readTree(content);
        assertThat(detail.get("reversible").asBoolean()).as(content).isEqualTo(reversible);
        assertThat(textOrNull(detail, "reversalBlockedCode")).isEqualTo(code);
        assertThat(textOrNull(detail, "reversalBlockedMessage")).isEqualTo(message);
    }

    private static String textOrNull(JsonNode node, String field) {
        return node.hasNonNull(field) ? node.get(field).asString() : null;
    }

    /** A purchase of 50.00 fully credited, then the card archived. */
    private long coveredPurchaseOnAnArchivedCard() throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");
        assertThat(send(post(card() + "/archive"), null).status()).isEqualTo(200);
        return purchaseId;
    }

    /** The rows an earlier version could leave: cancelled purchase, live credit. */
    private void leaveASavedNegativeInvoice() throws Exception {
        long purchaseId = purchase("50.00", today(), 1);
        credit(invoiceOf(purchaseId, 1), "50.00");
        jdbc.update("UPDATE credit_card_purchases SET status = 'CANCELLED' WHERE id = ?",
                purchaseId);
        jdbc.update("UPDATE credit_card_installments SET status = 'CANCELLED' "
                + "WHERE purchase_id = ?", purchaseId);
    }

    private long account() throws Exception {
        return createdId(post("/api/accounts"), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00}
                """);
    }

    private String paymentBody(long accountId, String amount) {
        return """
                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                """.formatted(accountId, amount, today());
    }

    private long purchase(String amount, LocalDate date, int installments) throws Exception {
        return createdId(post(card() + "/purchases"),
                purchaseBody(categoryId, "Compra", amount, date, installments));
    }

    private static String purchaseBody(Long category, String description, String amount,
                                       LocalDate date, int installments) {
        return """
                {"description": "%s", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": %d}
                """.formatted(description, category, date, amount, installments);
    }

    private Answer edit(long purchaseId, String description, String amount, LocalDate date,
                        int installments) throws Exception {
        return send(put(card() + "/purchases/" + purchaseId),
                purchaseBody(categoryId, description, amount, date, installments));
    }

    private Answer cancel(long purchaseId) throws Exception {
        return send(post("%s/purchases/%d/cancel".formatted(card(), purchaseId)), null);
    }

    private long credit(long invoiceId, String amount) throws Exception {
        return createdId(post("%s/invoices/%d/adjustments".formatted(card(), invoiceId)), """
                {"kind": "CREDIT", "description": "Crédito", "amount": %s}
                """.formatted(amount));
    }

    private void reverseCredit(long invoiceId, long creditId) throws Exception {
        assertThat(send(post("%s/invoices/%d/adjustments/%d/reverse"
                .formatted(card(), invoiceId, creditId)), null).status()).isEqualTo(200);
    }

    private long invoiceOf(long purchaseId, int installment) {
        return jdbc.queryForObject("SELECT invoice_id FROM credit_card_installments "
                        + "WHERE purchase_id = ? AND sequence_number = ?",
                Long.class, purchaseId, installment);
    }

    private String card() {
        return "/api/credit-cards/" + cardId;
    }

    private boolean isArchived() {
        return jdbc.queryForObject("SELECT archived FROM credit_cards WHERE id = ?",
                Boolean.class, cardId);
    }

    private String purchaseStatus(long purchaseId) {
        return jdbc.queryForObject("SELECT status FROM credit_card_purchases WHERE id = ?",
                String.class, purchaseId);
    }

    private String occurrenceState(long billId) {
        return jdbc.queryForObject("SELECT concat_ws(':', status, card_purchase_id) "
                + "FROM commitment_occurrences WHERE commitment_id = ?", String.class, billId);
    }

    private String conversionState(long conversionId) {
        return jdbc.queryForObject("""
                SELECT c.status || ':' || CASE WHEN t.financially_active THEN 'true'
                                               ELSE 'false' END
                FROM legacy_credit_conversions c
                JOIN transactions t ON t.id = c.source_transaction_id
                WHERE c.id = ?
                """, String.class, conversionId);
    }

    private Map<String, Object> savedState() {
        return jdbc.queryForMap("""
                SELECT
                  (SELECT archived FROM credit_cards WHERE id = ?) AS archived,
                  (SELECT string_agg(concat_ws(':', p.id, p.status, p.description,
                          p.total_amount, p.purchase_date, p.installment_count), ',' ORDER BY p.id)
                     FROM credit_card_purchases p WHERE p.card_id = ?) AS purchases,
                  (SELECT string_agg(concat_ws(':', i.id, i.invoice_id, i.amount, i.status),
                          ',' ORDER BY i.id)
                     FROM credit_card_installments i
                     JOIN credit_card_purchases p ON p.id = i.purchase_id
                     WHERE p.card_id = ?) AS installments,
                  (SELECT string_agg(v.id::text, ',' ORDER BY v.id)
                     FROM credit_card_invoices v WHERE v.card_id = ?) AS invoices
                """, cardId, cardId, cardId, cardId);
    }

    private BigDecimal usedLimit() throws Exception {
        String response = mockMvc.perform(get(card()).cookie(user.session()))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("limit").get("usedLimit").decimalValue();
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    private Answer send(MockHttpServletRequestBuilder request, String body) throws Exception {
        request.cookie(user.session()).with(csrf()).contentType(MediaType.APPLICATION_JSON);
        if (body != null) {
            request.content(body);
        }
        var response = mockMvc.perform(request).andReturn().getResponse();
        String content = response.getContentAsString(StandardCharsets.UTF_8);
        if (response.getStatus() < 400 || content.isBlank()) {
            return new Answer(response.getStatus(), null, null);
        }
        JsonNode problem = objectMapper.readTree(content);
        return new Answer(response.getStatus(),
                problem.has("code") ? problem.get("code").asString() : null,
                problem.has("detail") ? problem.get("detail").asString() : null);
    }

    /** A business refusal with this code and, when given, this exact message. */
    private static void assertRefused(Answer answer, String code, String detail) {
        assertThat(answer.status()).as(answer.toString()).isEqualTo(422);
        assertThat(answer.code()).isEqualTo(code);
        if (detail != null) {
            assertThat(answer.detail()).isEqualTo(detail);
        }
    }

    private long createdId(MockHttpServletRequestBuilder request, String body) throws Exception {
        request.cookie(user.session()).with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(body);
        var response = mockMvc.perform(request).andReturn().getResponse();
        String content = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus()).as(content).isEqualTo(201);
        return objectMapper.readTree(content).get("id").asLong();
    }
}
