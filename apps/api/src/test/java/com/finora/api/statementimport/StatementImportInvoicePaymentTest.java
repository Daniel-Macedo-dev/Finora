package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;

/**
 * A statement row that is the payment of a card invoice already recorded in
 * Finora is never saved as a new expense without asking: the cash has already
 * left the account. Proven through the public API.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementImportInvoicePaymentTest extends AbstractIntegrationTest {

    private static final String CARD_NAME = "Cartão Pagável";

    @Autowired
    private Clock clock;

    private TestUser user;
    private long accountId;
    private Invoice invoice;
    private LocalDate paidOn;

    private record Invoice(long cardId, long invoiceId) {
    }

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser("Pagadora");
        paidOn = LocalDate.now(clock).minusDays(10);
        accountId = createAccount("Conta Corrente", "BRL");
        invoice = createInvoice(CARD_NAME, "BRL");
    }

    // ── The payment line asks ───────────────────────────────────────────────

    @Test
    void aPaidInvoiceImportedFromItsStatementAsksAndTheMoneyLeavesOnce() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String expenseBefore = monthExpense();
        assertBalance("2600.00");

        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE");
        JsonNode item = item(batch, 1);
        assertThat(item.get("matchedTransaction").isNull()).isTrue();
        assertMatchedPayment(item, paidOn, "400.00", "BRL");

        JsonNode confirmed = confirmWithCategories(batch);

        assertThat(confirmed.get("results").get(0).get("result").asString()).isEqualTo("SKIPPED");
        assertThat(transactionCount()).isZero();
        assertBalance("2600.00");
        assertThat(monthExpense()).isEqualTo(expenseBefore);

        // The person can always import it: a real expense is never blocked.
        override(batch, 1);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(1);
        assertBalance("2200.00");
    }

    @ParameterizedTest
    @ValueSource(ints = {-3, 3})
    void aRowThreeDaysAwayFromThePaymentAsks(int days) throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsv(row(paidOn.plusDays(days), "Debito automatico", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");
    }

    // ── No question ─────────────────────────────────────────────────────────

    @ParameterizedTest
    @ValueSource(ints = {-4, 4})
    void aRowFourDaysAwayFromThePaymentDoesNotAsk(int days) throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        assertNoQuestion(uploadCsv(row(paidOn.plusDays(days), "Debito automatico", "-400,00")));
    }

    @Test
    void anotherAmountDoesNotAsk() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        assertNoQuestion(uploadCsv(row(paidOn, "Debito automatico", "-400,01")));
    }

    @Test
    void aPaymentFromAnotherAccountDoesNotAsk() throws Exception {
        pay(invoice, createAccount("Conta Reserva", "BRL"), "400.00", paidOn);

        assertNoQuestion(uploadCsv(row(paidOn, "Debito automatico", "-400,00")));
    }

    @Test
    void aReversedPaymentDoesNotAsk() throws Exception {
        long payment = pay(invoice, accountId, "400.00", paidOn);
        reverse(invoice, payment);

        assertNoQuestion(uploadCsv(row(paidOn, "Debito automatico", "-400,00")));
    }

    @Test
    void anIncomeRowDoesNotAsk() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        assertNoQuestion(uploadCsv(row(paidOn, "Estorno recebido", "400,00")));
    }

    @Test
    void aPaymentOfAnotherUserDoesNotAsk() throws Exception {
        TestUser owner = user;
        user = registerUser("Outra Pagadora");
        pay(createInvoice(CARD_NAME, "BRL"), createAccount("Conta Corrente", "BRL"),
                "400.00", paidOn);
        user = owner;

        assertNoQuestion(uploadCsv(row(paidOn, "Debito automatico", "-400,00")));
    }

    // ── One payment answers for one row ─────────────────────────────────────

    @Test
    void paymentsOfDifferentAmountsMatchTheirOwnRows() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        pay(invoice, accountId, "250.00", paidOn.plusDays(1));

        long batch = uploadCsv(row(paidOn, "Fatura parte um", "-250,00")
                + row(paidOn, "Fatura parte dois", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn.plusDays(1), "250.00", "BRL");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    @Test
    void twoEqualPaymentsAndTwoEqualRowsBothAsk() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");

        long batch = uploadCsv(line + line);

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(batch);
        assertThat(transactionCount()).isZero();
    }

    @Test
    void twoEqualPaymentsAreSpreadSoThatBothRowsInReachAsk() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        pay(invoice, accountId, "400.00", paidOn.plusDays(4));

        // The first row is nearest to the only payment the second one reaches.
        long batch = uploadCsv(row(paidOn.plusDays(1), "Fatura um", "-400,00")
                + row(paidOn.minusDays(3), "Fatura dois", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn.plusDays(4), "400.00", "BRL");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    @Test
    void onePaymentAsksOnlyAboutTheNearestOfTwoEqualRows() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsv(row(paidOn.minusDays(2), "Debito automatico", "-400,00")
                + row(paidOn.plusDays(1), "Debito automatico", "-400,00"));

        assertClasses(batch, "UNIQUE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(batch);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void atTheSameDistanceTheFirstRowOfTheFileAsks() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsv(row(paidOn.plusDays(1), "Debito automatico", "-400,00")
                + row(paidOn.minusDays(1), "Debito automatico", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE", "UNIQUE");
    }

    @Test
    void anEqualTransactionWinsAndDoesNotUseUpThePayment() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        saveExpense("Padaria", "400.00", paidOn);

        long batch = uploadCsv(row(paidOn, "Padaria", "-400,00")
                + row(paidOn.plusDays(1), "Pagamento de fatura", "-400,00"));

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertThat(item(batch, 1).get("matchedTransaction").isNull()).isFalse();
        assertThat(item(batch, 1).hasNonNull("matchedInvoicePayment")).isFalse();
        assertThat(item(batch, 2).get("matchedTransaction").isNull()).isTrue();
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    // ── Currency ────────────────────────────────────────────────────────────

    @Test
    void theAmountAndCurrencyOfADollarPaymentAreReturnedAsTheyAre() throws Exception {
        long dollars = createAccount("Conta em dólar", "USD");
        accountId = dollars;
        pay(createInvoice("Cartão em dólar", "USD"), dollars, "100.50", paidOn);

        long batch = uploadCsv(row(paidOn, "Card payment", "-100,50"));

        assertClasses(batch, "POSSIBLE_DUPLICATE");
        JsonNode payment = item(batch, 1).get("matchedInvoicePayment");
        assertThat(payment.get("cardName").asString()).isEqualTo("Cartão em dólar");
        assertMatchedPayment(item(batch, 1), "Cartão em dólar", paidOn, "100.50", "USD");
    }

    // ── What changes between the upload and the confirmation ────────────────

    @Test
    void aPaymentRecordedAfterTheUploadStopsTheConfirmation() throws Exception {
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        assertClasses(batch, "UNIQUE");
        selectCategories(batch);
        pay(invoice, accountId, "400.00", paidOn);

        JsonNode confirmed = confirm(batch);

        assertThat(confirmed.get("results").get(0).get("result").asString()).isEqualTo("SKIPPED");
        assertThat(transactionCount()).isZero();
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");
    }

    @Test
    void aPaymentReversedAfterTheUploadNoLongerAsks() throws Exception {
        long payment = pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        selectCategories(batch);
        reverse(invoice, payment);

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch, "UNIQUE");
        assertThat(item(batch, 1).hasNonNull("matchedInvoicePayment")).isFalse();
    }

    @Test
    void aRowImportedAnywayIsNeverSavedASecondTimeWithoutAsking() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        long first = uploadCsv(line);
        selectCategories(first);
        override(first, 1);

        confirm(first);
        confirm(first);
        assertThat(transactionCount()).isEqualTo(1);

        long again = uploadCsv(line);
        confirmWithCategories(again);
        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(again, "POSSIBLE_DUPLICATE");
    }

    // ── A refused payment goes to the next row ──────────────────────────────

    @Test
    void aPaymentRefusedOnAnImportedRowAsksAboutTheNextOne() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        long batch = uploadCsv(line + line);
        selectCategories(batch);
        override(batch, 1);

        confirm(batch, itemId(batch, 1));
        confirm(batch, itemId(batch, 2));

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");

        override(batch, 2);
        confirm(batch, itemId(batch, 2));
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void confirmingAllAtOnceAsksAboutTheRowTheRefusedPaymentMovesTo() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        long batch = uploadCsv(line + line);
        selectCategories(batch);
        override(batch, 1);

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertThat(item(batch, 2).get("status").asString()).isEqualTo("SKIPPED");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");

        override(batch, 2);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void aRefusedRowKeepsItsDecisionWhileItIsNotImportedYet() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        long batch = uploadCsv(line + line);
        selectCategories(batch);
        override(batch, 1);

        confirm(batch, itemId(batch, 2));

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isTrue();
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    // ── Rows that must not take the payment from another ────────────────────

    @Test
    void anInvalidRowDoesNotTakeThePayment() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsv(row(paidOn, "", "-400,00")
                + row(paidOn, "Pagamento de fatura", "-400,00"));
        confirmWithCategories(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 1).hasNonNull("matchedInvoicePayment")).isFalse();
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    @Test
    void aRowThatAlreadyAsksLeavesThePaymentToOneThatDoesNot() throws Exception {
        // "Loja" was imported under another description: it asks without help.
        long earlier = uploadCsv(row(paidOn, "Loja", "-400,00"));
        patchItem(earlier, 1, "{\"description\": \"Presente\"}");
        confirmWithCategories(earlier);
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsv(row(paidOn, "Loja", "-400,00")
                + row(paidOn.plusDays(1), "Pagamento de fatura", "-400,00"));
        confirmWithCategories(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    // ── The same bank line twice ────────────────────────────────────────────

    @Test
    void aRepeatedBankIdAsksAboutTheSameSavedTransaction() throws Exception {
        saveExpense("Padaria", "400.00", paidOn);
        String line = idRow(paidOn, "Padaria", "-400,00", "FIT-1");

        long batch = uploadCsvWithIds(line + line);

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertThat(item(batch, 2).get("matchedTransaction"))
                .isEqualTo(item(batch, 1).get("matchedTransaction"));
        confirmWithCategories(batch);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void aRepeatedBankIdAsksAboutTheSamePaymentAndUsesNoOther() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = idRow(paidOn, "Pagamento de fatura", "-400,00", "FIT-1");

        long batch = uploadCsvWithIds(line + line);

        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
        confirmWithCategories(batch);
        assertThat(transactionCount()).isZero();

        // A second payment is for another fact, not for the repeat.
        pay(invoice, accountId, "400.00", paidOn.plusDays(1));
        long again = uploadCsvWithIds(line + line
                + idRow(paidOn, "Outra linha", "-400,00", "FIT-2"));
        assertMatchedPayment(item(again, 2), paidOn, "400.00", "BRL");
        assertMatchedPayment(item(again, 3), paidOn.plusDays(1), "400.00", "BRL");
    }

    @Test
    void theFirstValidRowOfARepeatedBankIdIsTheOneCompared() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);

        long batch = uploadCsvWithIds(idRow(paidOn, "", "-400,00", "FIT-1")
                + idRow(paidOn, "Pagamento de fatura", "-400,00", "FIT-1"));
        confirmWithCategories(batch);

        assertThat(transactionCount()).isZero();
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
    }

    @Test
    void aRepeatedBankIdWithNothingEqualSavedStaysARepeat() throws Exception {
        String line = idRow(paidOn, "Padaria", "-400,00", "FIT-1");

        long batch = uploadCsvWithIds(line + line);

        assertClasses(batch, "UNIQUE", "DUPLICATE_WITHIN_FILE");
        confirmWithCategories(batch);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void aRepeatedBankIdImportedAnywayIsSavedOnce() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = idRow(paidOn, "Pagamento de fatura", "-400,00", "FIT-1");
        long batch = uploadCsvWithIds(line + line);
        selectCategories(batch);
        override(batch, 1);
        override(batch, 2);

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void theDestinationAccountChosenInThePreviewIsTheOneCompared() throws Exception {
        long other = createAccount("Conta Reserva", "BRL");
        pay(invoice, other, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        assertClasses(batch, "UNIQUE");

        changeAccount(batch, other);
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");

        changeAccount(batch, accountId);
        assertClasses(batch, "UNIQUE");
        assertThat(item(batch, 1).hasNonNull("matchedInvoicePayment")).isFalse();
    }

    @Test
    void aRepeatedBankIdAsksWhenItsFirstRowMovedOutOfReach() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = idRow(paidOn, "Pagamento de fatura", "-400,00", "FIT-1");
        long batch = uploadCsvWithIds(line + line);
        patchItem(batch, 1, "{\"postedDate\": \"%s\", \"included\": false}"
                .formatted(paidOn.minusDays(8)));

        confirmWithCategories(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 2).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
        override(batch, 2);
        confirm(batch);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void aRepeatedBankIdAsksAboutATransactionOnlyItsSecondRowMatches() throws Exception {
        saveExpense("Padaria", "400.00", paidOn);
        String line = idRow(paidOn, "Padaria", "-400,00", "FIT-1");
        long batch = uploadCsvWithIds(line + line);
        patchItem(batch, 1, "{\"description\": \"Outro nome\", \"included\": false}");

        confirmWithCategories(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, 2).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertThat(item(batch, 2).get("matchedTransaction").isNull()).isFalse();
        override(batch, 2);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void theAnswerOfASkippedRowRefusesNothing() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        long batch = uploadCsv(line + line);
        selectCategories(batch);
        override(batch, 1);
        patchItem(batch, 1, "{\"included\": false}");

        confirm(batch);

        // As if the first row had been skipped without an answer: it is the payment.
        assertClasses(batch, "POSSIBLE_DUPLICATE", "DUPLICATE_WITHIN_FILE");
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void aSkippedRowIncludedAgainAsksAgain() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        // The third row stays pending, so the batch can still be edited.
        long batch = uploadCsv(line + line + row(paidOn, "Padaria", "-7,00"));
        selectCategories(batch);
        override(batch, 1);
        patchItem(batch, 1, "{\"included\": false}");
        confirm(batch, itemId(batch, 2));

        patchItem(batch, 1, "{\"included\": true}");
        confirm(batch, itemId(batch, 1));

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isFalse();
        assertThat(item(batch, 1).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 1), paidOn, "400.00", "BRL");
    }

    // ── A decision is about the payment the person saw ──────────────────────

    @Test
    void aDecisionIsClearedWhenThePaymentBecomesAnotherOne() throws Exception {
        long payment = pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        reverse(invoice, payment);
        pay(invoice, accountId, "400.00", paidOn.plusDays(1));

        confirm(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isFalse();
        assertMatchedPayment(item(batch, 1), paidOn.plusDays(1), "400.00", "BRL");
    }

    @Test
    void aDecisionIsClearedWhenAPaymentAppearsOnARowThatAlreadyAsked() throws Exception {
        String line = row(paidOn, "Pagamento de fatura", "-400,00");
        // Imported once under another description: the file asks again by what
        // it said, with no transaction to show and no payment yet.
        long first = uploadCsv(line);
        patchItem(first, 1, "{\"description\": \"Outro nome\"}");
        confirmWithCategories(first);
        long second = uploadCsv(line);
        assertClasses(second, "POSSIBLE_DUPLICATE");
        selectCategories(second);
        override(second, 1);
        pay(invoice, accountId, "400.00", paidOn);

        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(second, 1).get("duplicateOverride").asBoolean()).isFalse();
        assertMatchedPayment(item(second, 1), paidOn, "400.00", "BRL");
    }

    @Test
    void aDecisionIsClearedWhenAnEqualTransactionAppears() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Padaria", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        saveExpense("Padaria", "400.00", paidOn);

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isFalse();
        assertThat(item(batch, 1).get("matchedTransaction").isNull()).isFalse();
    }

    // ── Anything equal saved after the answer asks again ────────────────────

    @Test
    void aPaymentRecordedAfterAnAnswerAboutAnotherPaymentAsksAgain() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        pay(invoice, accountId, "400.00", paidOn.plusDays(1));

        assertAsksAgainThenGoesInOnce(batch, 1, 0);
    }

    @Test
    void aPaymentRecordedAfterAnAnswerAboutATransactionAsksAgain() throws Exception {
        saveExpense("Padaria", "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Padaria", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        pay(invoice, accountId, "400.00", paidOn);

        assertAsksAgainThenGoesInOnce(batch, 1, 1);
    }

    @Test
    void aNewPaymentAsksAgainAfterTheOtherRowOfTheBankLineMoved() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        String line = idRow(paidOn, "Pagamento de fatura", "-400,00", "F1");
        long batch = uploadCsvWithIds(line + line);
        selectCategories(batch);
        override(batch, 2);
        pay(invoice, accountId, "400.00", paidOn.plusDays(2));
        patchItem(batch, 1, "{\"postedDate\": \"%s\", \"included\": false}"
                .formatted(paidOn.plusDays(4)));

        assertAsksAgainThenGoesInOnce(batch, 2, 0);
    }

    @Test
    void anOlderExpenseEditedToMatchAnotherRowOfTheBankLineAsksAgain() throws Exception {
        long cinema = saveExpense("Cinema", "400.00", paidOn);
        saveExpense("Padaria", "400.00", paidOn);
        saveExpense("Mercado", "400.00", paidOn);
        long batch = uploadCsvWithIds(idRow(paidOn, "Padaria", "-400,00", "F1")
                + idRow(paidOn, "Mercado", "-400,00", "F1")
                + idRow(paidOn, "Outro", "-400,00", "F1"));
        selectCategories(batch);
        override(batch, 3);
        editExpense(cinema, "Padaria", "400.00", paidOn);

        assertAsksAgainThenGoesInOnce(batch, 3, 3);
    }

    @Test
    void aRepeatedRowAsksAboutWhatOnlyAnEarlierRowReaches() throws Exception {
        LocalDate first = paidOn.minusDays(5);
        long cinema = saveExpense("Cinema", "400.00", first.minusDays(1));
        saveExpense("Padaria", "400.00", first.plusDays(2));
        long batch = uploadCsvWithIds(idRow(first, "Padaria", "-400,00", "F1")
                + idRow(first.plusDays(5), "Padaria", "-400,00", "F1")
                + idRow(first.plusDays(9), "Padaria", "-400,00", "F1"));
        selectCategories(batch);
        override(batch, 3);
        editExpense(cinema, "Padaria", "400.00", first.minusDays(1));

        assertAsksAgainThenGoesInOnce(batch, 3, 2);
    }

    @Test
    void anAnsweredRowAsksAboutWhatMatchesAnotherRowOfItsBankLine() throws Exception {
        saveExpense("Padaria", "400.00", paidOn);
        long batch = uploadCsvWithIds(idRow(paidOn, "Padaria", "-400,00", "F1")
                + idRow(paidOn, "Compra Padaria", "-400,00", "F1"));
        selectCategories(batch);
        override(batch, 1);
        saveExpense("Compra Padaria", "400.00", paidOn);

        assertAsksAgainThenGoesInOnce(batch, 1, 2);
    }

    @Test
    void editingAnotherRowOfTheBankLineDoesNotHideWhatOnlyItMatched() throws Exception {
        saveExpense("Compra Padaria", "400.00", paidOn);
        long batch = uploadCsvWithIds(idRow(paidOn, "Padaria", "-400,00", "F1")
                + idRow(paidOn, "Compra Padaria", "-400,00", "F1"));
        selectCategories(batch);
        override(batch, 2);
        saveExpense("Padaria", "400.00", paidOn);
        patchItem(batch, 1, "{\"description\": \"Outro nome\"}");

        assertAsksAgainThenGoesInOnce(batch, 2, 2);
    }

    @Test
    void anAnswerGivenAgainWhileTheOldOneStillShowsCounts() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        pay(invoice, accountId, "400.00", paidOn.plusDays(1));

        override(batch, 1);
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
    }

    // ── What happens to one row never silences another ──────────────────────

    @Test
    void takingBackAnAnswerDoesNotRemoveTheQuestionOfAnotherRow() throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Pagamento de fatura", "-400,00")
                + row(paidOn.minusDays(1), "Pagamento de fatura", "-400,00")
                + row(paidOn.plusDays(3), "Pagamento de fatura", "-400,00"));
        override(batch, 1);
        // Editing after the answer classifies again: the second row now asks.
        selectCategories(batch);
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");
        pay(invoice, accountId, "400.00", paidOn.plusDays(3));

        confirm(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isFalse();

        confirm(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 2).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 2), paidOn, "400.00", "BRL");

        override(batch, 1);
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, 1).get("status").asString()).isEqualTo("IMPORTED");
    }

    @Test
    void aCoveredBankIdSpendsNoPaymentAnotherLineNeeds() throws Exception {
        saveExpense("Padaria", "400.00", paidOn);
        String line = idRow(paidOn, "Padaria", "-400,00", "F1");
        long batch = uploadCsvWithIds(line + line
                + idRow(paidOn.plusDays(1), "Fatura", "-250,00", "F2"));
        selectCategories(batch);
        override(batch, 1);
        patchItem(batch, 2, "{\"amount\": 250.00}");
        pay(invoice, accountId, "250.00", paidOn);

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch,
                "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        assertThat(item(batch, 1).get("duplicateOverride").asBoolean()).isFalse();

        override(batch, 1);
        override(batch, 3);
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(3);
    }

    /** No edit between the answer and the new payment: no other row asked again yet. */
    @ParameterizedTest
    @CsvSource({"1, 5", "2, 2"})
    void aRefusedPaymentStillCountsWhenItsAnswerIsOutdated(int second, int third)
            throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsv(row(paidOn, "Fatura um", "-400,00")
                + row(paidOn.plusDays(second), "Fatura dois", "-400,00")
                + row(paidOn.plusDays(third), "Fatura três", "-400,00"));
        selectCategories(batch);
        override(batch, 1);
        pay(invoice, accountId, "400.00", paidOn.plusDays(2));

        confirm(batch);

        assertThat(transactionCount()).isZero();

        confirm(batch);

        assertThat(transactionCount()).isZero();
        assertClasses(batch,
                "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");

        override(batch, 1);
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, 1).get("status").asString()).isEqualTo("IMPORTED");
    }

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void aPartlySkippedBankLineKeepsAsking(int answered) throws Exception {
        pay(invoice, accountId, "400.00", paidOn);
        long batch = uploadCsvWithIds(
                idRow(paidOn.minusDays(3), "Fatura zero", "-400,00", "F0")
                        + idRow(paidOn, "Fatura dois", "-400,00", "F2")
                        + idRow(paidOn.plusDays(1), "Fatura um", "-400,00", "F1")
                        + idRow(paidOn.plusDays(5), "Fatura um", "-400,00", "F1"));
        selectCategories(batch);
        override(batch, 2);
        patchItem(batch, 1, "{\"description\": \"Outro nome\"}");
        assertMatchedPayment(item(batch, 3), paidOn, "400.00", "BRL");
        assertMatchedPayment(item(batch, 4), paidOn, "400.00", "BRL");
        patchItem(batch, 3, "{\"included\": false}");
        pay(invoice, accountId, "400.00", paidOn.minusDays(3));

        confirm(batch);

        assertThat(transactionCount()).isZero();

        confirm(batch);

        assertThat(transactionCount()).isZero();
        assertThat(item(batch, 4).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertMatchedPayment(item(batch, 4), paidOn, "400.00", "BRL");

        override(batch, answered);
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(batch, answered).get("status").asString()).isEqualTo("IMPORTED");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    /** Nothing is saved, the answer is gone, and one new answer saves the row once. */
    private void assertAsksAgainThenGoesInOnce(long batch, int sourceIndex, long saved)
            throws Exception {
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(saved);
        assertThat(item(batch, sourceIndex).get("duplicateOverride").asBoolean()).isFalse();
        override(batch, sourceIndex);
        confirm(batch);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(saved + 1);
    }

    private void assertNoQuestion(long batch) throws Exception {
        assertClasses(batch, "UNIQUE");
        assertThat(item(batch, 1).hasNonNull("matchedInvoicePayment")).isFalse();
    }

    private void assertMatchedPayment(JsonNode item, LocalDate date, String amount,
                                      String currency) {
        assertMatchedPayment(item, CARD_NAME, date, amount, currency);
    }

    private void assertMatchedPayment(JsonNode item, String cardName, LocalDate date,
                                      String amount, String currency) {
        assertThat(item.hasNonNull("matchedInvoicePayment")).isTrue();
        JsonNode payment = item.get("matchedInvoicePayment");
        assertThat(payment.get("cardName").asString()).isEqualTo(cardName);
        assertThat(payment.get("date").asString()).isEqualTo(date.toString());
        assertThat(payment.get("amount").decimalValue())
                .isEqualByComparingTo(new BigDecimal(amount));
        assertThat(payment.get("currency").asString()).isEqualTo(currency);
    }

    private static String row(LocalDate date, String description, String amount) {
        return "%s;%s;%s\n".formatted(
                date.format(DateTimeFormatter.ofPattern("dd/MM/yyyy")), description, amount);
    }

    private static String idRow(LocalDate date, String description, String amount, String id) {
        return row(date, description, amount).replace("\n", ";" + id + "\n");
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private JsonNode send(MockHttpServletRequestBuilder request, String body) throws Exception {
        request.cookie(user.session()).with(csrf());
        if (body != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(body);
        }
        return json(mockMvc.perform(request)
                .andExpect(result -> assertThat(result.getResponse().getStatus())
                        .as(result.getResponse().getContentAsString())
                        .isBetween(200, 201))
                .andReturn());
    }

    private JsonNode read(String path) throws Exception {
        return json(mockMvc.perform(get(path).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn());
    }

    private long createAccount(String name, String currency) throws Exception {
        return send(post("/api/accounts"), """
                {"name": "%s", "type": "CHECKING", "openingBalance": 3000, "currency": "%s"}
                """.formatted(name, currency)).get("id").asLong();
    }

    /** A card of the current user with one purchase of 1,000 waiting to be paid. */
    private Invoice createInvoice(String cardName, String currency) throws Exception {
        long card = send(post("/api/credit-cards"), """
                {"name": "%s", "brand": "VISA", "creditLimit": 5000,
                 "closingDay": 10, "dueDay": 17, "currency": "%s"}
                """.formatted(cardName, currency)).get("id").asLong();
        send(post("/api/credit-cards/%d/purchases".formatted(card)), """
                {"description": "Compra no cartão", "categoryId": %d,
                 "purchaseDate": "%s", "totalAmount": 1000, "installmentCount": 1}
                """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                LocalDate.now(clock).minusDays(60)));
        return new Invoice(card,
                read("/api/credit-cards/%d/invoices".formatted(card)).get(0).get("id").asLong());
    }

    private long pay(Invoice paid, long account, String amount, LocalDate date) throws Exception {
        return send(post("/api/credit-cards/%d/invoices/%d/payments"
                .formatted(paid.cardId(), paid.invoiceId())), """
                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                """.formatted(account, amount, date)).get("id").asLong();
    }

    private void reverse(Invoice paid, long payment) throws Exception {
        send(post("/api/credit-cards/%d/invoices/%d/payments/%d/reverse"
                .formatted(paid.cardId(), paid.invoiceId(), payment)), null);
    }

    private long saveExpense(String description, String amount, LocalDate date) throws Exception {
        return send(post("/api/transactions"), expense(description, amount, date))
                .get("id").asLong();
    }

    private void editExpense(long id, String description, String amount, LocalDate date)
            throws Exception {
        send(put("/api/transactions/" + id), expense(description, amount, date));
    }

    private String expense(String description, String amount, LocalDate date) throws Exception {
        return """
                {"type": "EXPENSE", "amount": %s, "description": "%s",
                 "date": "%s", "categoryId": %d, "accountId": %d}
                """.formatted(amount, description, date,
                categoryId(user, "Alimentação", CategoryType.EXPENSE), accountId);
    }

    private void assertBalance(String expected) throws Exception {
        assertThat(read("/api/accounts/" + accountId).get("currentBalance").decimalValue())
                .isEqualByComparingTo(new BigDecimal(expected));
    }

    private String monthExpense() throws Exception {
        return read("/api/dashboard?month=" + YearMonth.from(paidOn))
                .get("expense").toString();
    }

    private long transactionCount() throws Exception {
        return read("/api/transactions").get("totalElements").asLong();
    }

    /** Uploads a headerless date;description;amount CSV and parses it into a preview. */
    private long uploadCsv(String rows) throws Exception {
        return uploadCsv(rows, "");
    }

    /** The same file with a fourth column holding the bank's id of each row. */
    private long uploadCsvWithIds(String rows) throws Exception {
        return uploadCsv(rows, ", \"externalIdColumn\": 3");
    }

    private long uploadCsv(String rows, String moreMapping) throws Exception {
        MvcResult result = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.csv",
                                "application/octet-stream",
                                rows.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn();
        long batch = json(result).get("id").asLong();
        send(put("/api/statement-imports/%d/csv-mapping".formatted(batch)), """
                {"encoding": "UTF_8", "delimiter": "SEMICOLON",
                 "hasHeader": false, "datePattern": "dd/MM/yyyy",
                 "decimalSeparator": "COMMA", "thousandsSeparator": "DOT",
                 "dateColumn": 0, "descriptionColumn": 1, "amountColumn": 2%s}
                """.formatted(moreMapping));
        send(post("/api/statement-imports/%d/reparse".formatted(batch)), null);
        return batch;
    }

    private JsonNode item(long batch, int sourceIndex) throws Exception {
        for (JsonNode item : read("/api/statement-imports/" + batch).get("items")) {
            if (item.get("sourceIndex").asInt() == sourceIndex) {
                return item;
            }
        }
        throw new AssertionError("item %d não encontrado".formatted(sourceIndex));
    }

    private long itemId(long batch, int sourceIndex) throws Exception {
        return item(batch, sourceIndex).get("id").asLong();
    }

    private void assertClasses(long batch, String... expected) throws Exception {
        assertThat(read("/api/statement-imports/" + batch).get("items"))
                .extracting(item -> item.get("duplicateStatus").asString())
                .containsExactly(expected);
    }

    private void patchItem(long batch, int sourceIndex, String body) throws Exception {
        send(patch("/api/statement-imports/%d/items/%d"
                .formatted(batch, itemId(batch, sourceIndex))), body);
    }

    private void override(long batch, int sourceIndex) throws Exception {
        patchItem(batch, sourceIndex, "{\"duplicateOverride\": true}");
    }

    private void changeAccount(long batch, long account) throws Exception {
        send(patch("/api/statement-imports/" + batch),
                "{\"accountId\": %d}".formatted(account));
    }

    private JsonNode confirm(long batch, long... itemIds) throws Exception {
        return send(post("/api/statement-imports/%d/confirm".formatted(batch)),
                itemIds.length == 0 ? null
                        : "{\"itemIds\": %s}".formatted(java.util.Arrays.toString(itemIds)));
    }

    private void selectCategories(long batch) throws Exception {
        long expense = categoryId(user, "Alimentação", CategoryType.EXPENSE);
        for (JsonNode item : read("/api/statement-imports/" + batch).get("items")) {
            if (item.get("selectedCategoryId").isNull()
                    && item.get("type").asString().equals("EXPENSE")) {
                patchItem(batch, item.get("sourceIndex").asInt(),
                        "{\"selectedCategoryId\": %d}".formatted(expense));
            }
        }
    }

    private JsonNode confirmWithCategories(long batch) throws Exception {
        selectCategories(batch);
        return confirm(batch);
    }
}
