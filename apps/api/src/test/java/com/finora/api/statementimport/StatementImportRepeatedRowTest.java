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
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * Importing a statement again never saves a row a second time without asking,
 * through the public API. The rows here have no bank id, so only their content
 * tells them apart: two equal bus fares on one day are two real expenses on a
 * first import, and a question on every later one.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementImportRepeatedRowTest extends AbstractIntegrationTest {

    private static final String TWO_FARES = """
            05/06/2026;Passagem de onibus;-5,00
            05/06/2026;Passagem de onibus;-5,00
            """;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private Clock clock;

    private TestUser user;
    private long accountId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser("Importadora");
        accountId = createAccount("Conta Corrente");
    }

    // ── Importing again ─────────────────────────────────────────────────────

    @Test
    void theSameFileAgainAsksAboutEveryEqualRowAndSavesNothingAlone() throws Exception {
        long first = uploadCsv(TWO_FARES);
        assertClasses(first, "UNIQUE", "DUPLICATE_WITHIN_FILE");
        confirmWithCategories(first);
        assertThat(transactionCount()).isEqualTo(2);

        long second = uploadCsv(TWO_FARES);
        confirmWithCategories(second);
        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        for (JsonNode item : detail(second).get("items")) {
            assertThat(item.get("matchedTransaction").isNull()).isFalse();
        }

        // Importing one anyway saves exactly one more.
        override(second, 1);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(3);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @Test
    void theSameFileUploadedTwiceAndThenBothConfirmedIsSavedOnce() throws Exception {
        long first = uploadCsv(TWO_FARES);
        long second = uploadCsv(TWO_FARES);
        confirmWithCategories(first);
        JsonNode confirmed = confirmWithCategories(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertThat(confirmed.get("results")).hasSize(2);
        for (JsonNode result : confirmed.get("results")) {
            assertThat(result.get("result").asString()).isEqualTo("SKIPPED");
            assertThat(result.get("message").asString())
                    .isEqualTo("Possível duplicidade: decida entre pular ou importar mesmo assim.");
        }
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
    }

    @Test
    void aFileThatOverlapsOneSavedFareAsksAboutBothOfItsTwo() throws Exception {
        confirmWithCategories(uploadCsv("05/06/2026;Passagem de onibus;-5,00\n"));

        long overlapping = uploadCsv(TWO_FARES + "06/06/2026;Padaria;-7,00\n");
        assertClasses(overlapping, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE", "UNIQUE");
        confirmWithCategories(overlapping);

        // Only the row nothing is equal to went in.
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void aTypedTransactionEqualToTwoEqualRowsAsksAboutBoth() throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(typedFare("Passagem de ônibus", "2026-06-04")))
                .andExpect(status().isCreated());

        long batch = uploadCsv(TWO_FARES);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(batch);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void anImportedRowStillCountsAfterItsTransactionWasEdited() throws Exception {
        long first = uploadCsv(TWO_FARES);
        selectCategories(first);
        JsonNode confirmed = confirm(first);
        for (JsonNode result : confirmed.get("results")) {
            mockMvc.perform(put("/api/transactions/" + result.get("transactionId").asLong())
                            .cookie(user.session()).with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(typedFare("Volta para casa", "2026-06-05")))
                    .andExpect(status().isOk());
        }

        long second = uploadCsv(TWO_FARES);
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        for (JsonNode item : detail(second).get("items")) {
            assertThat(item.get("matchedTransaction").isNull()).isTrue();
        }
        confirmWithCategories(second);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void threeEqualRowsGoInOnceAndAllAskTheNextTime() throws Exception {
        String three = TWO_FARES + "05/06/2026;Passagem de onibus;-5,00\n";
        long first = uploadCsv(three);
        assertClasses(first, "UNIQUE", "DUPLICATE_WITHIN_FILE", "DUPLICATE_WITHIN_FILE");
        confirmWithCategories(first);
        assertThat(transactionCount()).isEqualTo(3);

        long second = uploadCsv(three);
        assertClasses(second,
                "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(second);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @Test
    void aRowAlreadySavedSinceTheUploadIsNotSavedByTheConfirmation() throws Exception {
        long batch = uploadCsv(TWO_FARES);
        selectCategories(batch);
        // A decision on the repeated row does not survive the change of class.
        override(batch, 2);
        mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(typedFare("Passagem de onibus", "2026-06-05")))
                .andExpect(status().isCreated());

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
    }

    // ── Confirming a batch in parts ─────────────────────────────────────────

    @Test
    void equalRowsConfirmedOneAtATimeBothGoInWithoutAQuestion() throws Exception {
        long batch = uploadCsv(TWO_FARES);
        selectCategories(batch);

        confirm(batch, itemId(batch, 1));
        JsonNode second = confirm(batch, itemId(batch, 2));

        assertThat(second.get("results").get(0).get("result").asString()).isEqualTo("SUCCESS");
        assertThat(second.get("batchStatus").asString()).isEqualTo("COMPLETED");
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void theLaterOfTwoEqualRowsCanBeConfirmedFirst() throws Exception {
        long batch = uploadCsv(TWO_FARES);
        selectCategories(batch);

        confirm(batch, itemId(batch, 2));
        confirm(batch, itemId(batch, 1));

        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(batch, "UNIQUE", "DUPLICATE_WITHIN_FILE");
    }

    @Test
    void importAnywayDecidedBeforehandStillCountsForEachPart() throws Exception {
        confirmWithCategories(uploadCsv(TWO_FARES));
        long second = uploadCsv(TWO_FARES);
        selectCategories(second);
        override(second, 1);
        override(second, 2);

        confirm(second, itemId(second, 1));
        confirm(second, itemId(second, 2));

        assertThat(transactionCount()).isEqualTo(4);
    }

    @Test
    void rowsWithDifferentBankIdsAndEqualContentAreStillSavedOneAtATime() throws Exception {
        long batch = upload("extrato.ofx", """
                OFXHEADER:100
                DATA:OFXSGML

                <OFX>
                <BANKMSGSRSV1><STMTTRNRS><STMTRS>
                <CURDEF>BRL
                <BANKTRANLIST>
                <STMTTRN>
                <TRNTYPE>DEBIT
                <DTPOSTED>20260605
                <TRNAMT>-5.00
                <FITID>FARE-1
                <NAME>Passagem de onibus
                </STMTTRN>
                <STMTTRN>
                <TRNTYPE>DEBIT
                <DTPOSTED>20260605
                <TRNAMT>-5.00
                <FITID>FARE-2
                <NAME>Passagem de onibus
                </STMTTRN>
                </BANKTRANLIST>
                </STMTRS></STMTTRNRS></BANKMSGSRSV1>
                </OFX>
                """).get("id").asLong();
        selectCategories(batch);

        confirm(batch, itemId(batch, 1));
        confirm(batch, itemId(batch, 2));

        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(batch, "UNIQUE", "UNIQUE");
    }

    @Test
    void simultaneousConfirmationsSaveEachEqualRowOnce() throws Exception {
        long batch = uploadCsv(TWO_FARES);
        selectCategories(batch);

        CountDownLatch start = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(4);
        try {
            List<Future<JsonNode>> attempts = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                attempts.add(executor.submit(() -> {
                    start.await();
                    return confirm(batch);
                }));
            }
            start.countDown();
            for (Future<JsonNode> attempt : attempts) {
                for (JsonNode result : attempt.get().get("results")) {
                    assertThat(result.get("result").asString())
                            .isIn("SUCCESS", "ALREADY_IMPORTED");
                }
            }
        } finally {
            executor.shutdown();
        }
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void aConfirmationThatWaitsForAnAccountChangeComparesWithTheNewAccount() throws Exception {
        long otherAccount = createAccount("Conta Reserva");
        saveExpense("5.00", otherAccount);
        long batch = uploadCsv("05/06/2026;Passagem de onibus;-5,00\n");
        selectCategories(batch);
        long item = itemId(batch, 1);

        ExecutorService executor = Executors.newFixedThreadPool(2);
        // Closing the connection rolls back, so a failure here frees the row too.
        try (Connection holder = dataSource.getConnection()) {
            holder.setAutoCommit(false);
            try (PreparedStatement lock = holder.prepareStatement(
                    "select id from statement_import_items where id = ? for update")) {
                lock.setLong(1, item);
                lock.executeQuery();
            }
            // The change stops at the held row; the confirmation arrives
            // while it is still being written.
            Future<?> change = executor.submit(() -> {
                changeAccount(batch, otherAccount);
                return null;
            });
            awaitSessionsWaitingForALock(1);
            Future<JsonNode> confirmation = executor.submit(() -> confirm(batch));
            awaitSessionsWaitingForALock(2);
            holder.commit();

            change.get(30, TimeUnit.SECONDS);
            JsonNode result = confirmation.get(30, TimeUnit.SECONDS).get("results").get(0);

            assertThat(transactionCount()).isEqualTo(1);
            assertThat(result.get("result").asString()).isEqualTo("SKIPPED");
            assertThat(detail(batch).get("items").get(0).get("status").asString())
                    .isEqualTo("SKIPPED");
            assertClasses(batch, "POSSIBLE_DUPLICATE");
        } finally {
            executor.shutdown();
        }
    }

    // ── Editing, moving and undoing ─────────────────────────────────────────

    @Test
    void anEditThatMakesTwoRowsEqualAsksOnlyWhenOneIsAlreadySaved() throws Exception {
        String different = """
                05/06/2026;Passagem de onibus;-5,00
                05/06/2026;Passagem de metro;-5,00
                """;
        long first = uploadCsv(different);
        assertClasses(first, "UNIQUE", "UNIQUE");
        patchItem(first, 2, "{\"description\": \"Passagem de onibus\"}");
        assertClasses(first, "UNIQUE", "DUPLICATE_WITHIN_FILE");
        confirmWithCategories(first);
        assertThat(transactionCount()).isEqualTo(2);

        long second = uploadCsv(different.replace("metro", "trem"));
        assertClasses(second, "POSSIBLE_DUPLICATE", "UNIQUE");
        patchItem(second, 2, "{\"description\": \"Passagem de onibus\"}");
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(second);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void anEditAfterAPartialConfirmationKeepsTheOtherFareWithoutAQuestion() throws Exception {
        long batch = uploadCsv(TWO_FARES + "06/06/2026;Padaria;-7,00\n");
        selectCategories(batch);
        confirm(batch, itemId(batch, 1));

        patchItem(batch, 3, "{\"description\": \"Mercado\"}");

        assertClasses(batch, "UNIQUE", "DUPLICATE_WITHIN_FILE", "UNIQUE");
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @Test
    void movingToAnotherAccountAndBackAsksAgain() throws Exception {
        confirmWithCategories(uploadCsv(TWO_FARES));
        long otherAccount = createAccount("Conta Reserva");
        long batch = uploadCsv(TWO_FARES);
        selectCategories(batch);
        override(batch, 1);

        changeAccount(batch, otherAccount);
        assertClasses(batch, "UNIQUE", "DUPLICATE_WITHIN_FILE");
        changeAccount(batch, accountId);
        assertClasses(batch, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        for (JsonNode item : detail(batch).get("items")) {
            assertThat(item.get("duplicateOverride").asBoolean()).isFalse();
        }

        confirm(batch);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void anUndoneImportCanBeDoneAgainAndIsThenSavedAgain() throws Exception {
        long first = uploadCsv(TWO_FARES);
        confirmWithCategories(first);
        undo("/api/statement-imports/%d/undo".formatted(first));
        assertThat(transactionCount()).isZero();

        long again = uploadCsv(TWO_FARES);
        assertClasses(again, "UNIQUE", "DUPLICATE_WITHIN_FILE");
        confirmWithCategories(again);
        assertThat(transactionCount()).isEqualTo(2);

        confirmWithCategories(uploadCsv(TWO_FARES));
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void undoingOneOfTwoEqualRowsLeavesBothAskingInTheNextImport() throws Exception {
        long first = uploadCsv(TWO_FARES);
        confirmWithCategories(first);
        undo("/api/statement-imports/%d/items/%d/undo".formatted(first, itemId(first, 1)));

        long again = uploadCsv(TWO_FARES);
        assertClasses(again, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
        confirmWithCategories(again);
        assertThat(transactionCount()).isEqualTo(1);
    }

    @Test
    void aSkippedRowIsClassifiedAgainWhenConfirmedLater() throws Exception {
        long first = uploadCsv(TWO_FARES);
        long second = uploadCsv(TWO_FARES);
        confirmWithCategories(first);
        confirmWithCategories(second);
        undo("/api/statement-imports/%d/undo".formatted(first));

        // Nothing equal is saved any more, so the two real fares go in.
        confirm(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(second, "UNIQUE", "DUPLICATE_WITHIN_FILE");
    }

    // ── A decision belongs to the row as it was ─────────────────────────────

    @Test
    void anEditThatMovesTheRowToAnotherSavedPurchaseAsksAgain() throws Exception {
        saveExpense("5.00", accountId);
        saveExpense("7.00", accountId);
        long batch = uploadFareAndImportAnyway();

        patchItem(batch, 1, "{\"amount\": 7.00}");

        assertAsksAgainAndSavesNothing(batch, 2);
    }

    @Test
    void anAccountChangeToAnotherSavedPurchaseAsksAgain() throws Exception {
        long otherAccount = createAccount("Conta Reserva");
        saveExpense("5.00", accountId);
        saveExpense("5.00", otherAccount);
        long batch = uploadFareAndImportAnyway();

        changeAccount(batch, otherAccount);

        assertAsksAgainAndSavesNothing(batch, 2);
    }

    @Test
    void aDecisionSentTogetherWithAnEditIsNotKept() throws Exception {
        saveExpense("5.00", accountId);
        saveExpense("7.00", accountId);
        long batch = uploadCsv("05/06/2026;Passagem de onibus;-5,00\n");
        selectCategories(batch);

        patchItem(batch, 1, "{\"amount\": 7.00, \"duplicateOverride\": true}");

        assertAsksAgainAndSavesNothing(batch, 2);
    }

    @Test
    void anEditThatLeavesTheRowTheSameKeepsTheDecision() throws Exception {
        saveExpense("5.00", accountId);
        long batch = uploadFareAndImportAnyway();

        patchItem(batch, 1,
                "{\"description\": \"PASSAGEM DE ÔNIBUS\", \"amount\": 5.00}");
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(2);
    }

    // ── An answer holds for what was saved when it was given ────────────────

    @Test
    void theSameAnswerInTwoPreviewsSavesTheRowOnceMore() throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        saveFare(date);
        long first = uploadAnsweredFare(date);
        long second = uploadAnsweredFare(date);

        confirm(first);
        confirm(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertAsksAgainAndSavesNothing(second, 2);
        override(second, 1);
        confirm(second);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 2})
    void anEqualExpenseSavedAfterTheAnswerAsksAgainNearerOrFarther(int daysBeforeTheRow)
            throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        saveFare(date.minusDays(1));
        long batch = uploadAnsweredFare(date);
        saveFare(date.minusDays(daysBeforeTheRow));

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(2);
        assertAsksAgainAndSavesNothing(batch, 2);
        override(batch, 1);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void anotherImportSavingTheSameLineEditedAsksAgain(boolean dateMoved) throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        saveFare(date);
        long first = uploadCsv(fare(date));
        long second = uploadAnsweredFare(date);
        selectCategories(first);
        patchItem(first, 1, dateMoved
                ? "{\"postedDate\": \"%s\"}".formatted(date.minusDays(20))
                : "{\"description\": \"Onibus do aeroporto\"}");
        confirm(first);
        assertThat(transactionCount()).isEqualTo(2);

        assertAsksAgainAndSavesNothing(second, 2);
        override(second, 1);
        confirm(second);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(3);
    }

    @Test
    void anOlderExpenseEditedIntoEqualityAfterTheAnswerAsksAgain() throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        long other = saveExpense("Cinema", date.minusDays(2));
        saveFare(date);
        long batch = uploadAnsweredFare(date);

        editExpense(other, "Passagem de onibus", date.minusDays(2));
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(2);
        assertAsksAgainAndSavesNothing(batch, 2);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void editingTheFirstMatchAfterAnotherWasSavedDoesNotHideTheNewOne(boolean rowWrittenBetween)
            throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        long original = saveFare(date);
        long batch = uploadAnsweredFare(date);
        saveFare(date);
        // Still equal and on the same day, but now the one changed last.
        editExpense(original, "PASSAGEM DE ONIBUS", date);
        if (rowWrittenBetween) {
            patchItem(batch, 1, "{\"selectedCategoryId\": %d}"
                    .formatted(categoryId(user, "Compras", CategoryType.EXPENSE)));
        }

        confirm(batch);

        assertThat(transactionCount()).isEqualTo(2);
        assertAsksAgainAndSavesNothing(batch, 2);
    }

    @Test
    void anAnswerStaysWhileNothingNewIsSaved() throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        saveFare(date);
        long batch = uploadCsv(fare(date) + fare(date).replace("Passagem de onibus", "Padaria"));
        selectCategories(batch);
        override(batch, 1);

        patchItem(batch, 2, "{\"description\": \"Mercado\"}");
        patchItem(batch, 1, "{\"description\": \"PASSAGEM DE ÔNIBUS\"}");
        confirm(batch);
        confirm(batch);

        assertThat(transactionCount()).isEqualTo(3);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void twoAnsweredEqualRowsBothGetIn(boolean oneAtATime) throws Exception {
        LocalDate date = LocalDate.now(clock).minusDays(10);
        saveFare(date);
        long batch = uploadCsv(fare(date) + fare(date));
        selectCategories(batch);
        override(batch, 1);
        override(batch, 2);

        if (oneAtATime) {
            confirm(batch, itemId(batch, 1));
            confirm(batch, itemId(batch, 2));
        } else {
            confirm(batch);
        }

        assertThat(transactionCount()).isEqualTo(3);
    }

    // ── A row edited before it was imported ─────────────────────────────────

    private static final String ONE_FARE = "05/06/2026;Passagem de onibus;-5,00\n";

    @Test
    void aRowImportedWithAnEditedDescriptionAsksWhenTheFileComesAgain() throws Exception {
        assertEditedRowAsksWhenTheFileComesAgain("{\"description\": \"Ida ao trabalho\"}");
    }

    @Test
    void aRowImportedWithAnEditedAmountAsksWhenTheFileComesAgain() throws Exception {
        assertEditedRowAsksWhenTheFileComesAgain("{\"amount\": 6.50}");
    }

    @Test
    void aRowImportedWithAnEditedDateAsksWhenTheFileComesAgain() throws Exception {
        assertEditedRowAsksWhenTheFileComesAgain("{\"postedDate\": \"2026-06-15\"}");
    }

    @Test
    void importAnywaySavesAnEditedRowExactlyOnceMore() throws Exception {
        importEdited("{\"description\": \"Ida ao trabalho\"}");

        long second = uploadCsv(ONE_FARE);
        assertClasses(second, "POSSIBLE_DUPLICATE");
        selectCategories(second);
        override(second, 1);
        confirm(second);
        confirm(second);

        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void editingTheNewRowDoesNotMakeItUniqueAndADecisionAfterTheEditCounts()
            throws Exception {
        importEdited("{\"description\": \"Ida ao trabalho\"}");
        long second = uploadCsv(ONE_FARE);
        selectCategories(second);
        override(second, 1);

        patchItem(second, 1, "{\"description\": \"Volta para casa\", \"amount\": 8.00}");

        assertAsksAgainAndSavesNothing(second, 1);
        override(second, 1);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void anEditedRowImportedSinceTheUploadIsNotSavedByTheConfirmation() throws Exception {
        long first = uploadCsv(ONE_FARE);
        long second = uploadCsv(ONE_FARE);
        patchItem(first, 1, "{\"description\": \"Ida ao trabalho\"}");
        confirmWithCategories(first);

        confirmWithCategories(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(second, "POSSIBLE_DUPLICATE");
    }

    @Test
    void theOriginalsOfAnotherAccountOrAnotherUserRaiseNoQuestion() throws Exception {
        importEdited("{\"description\": \"Ida ao trabalho\"}");

        long otherAccount = createAccount("Conta Reserva");
        long moved = uploadCsv(ONE_FARE);
        changeAccount(moved, otherAccount);
        assertClasses(moved, "UNIQUE");

        user = registerUser("Outra Importadora");
        accountId = createAccount("Conta Corrente");
        assertClasses(uploadCsv(ONE_FARE), "UNIQUE");
    }

    @Test
    void anUndoneEditedRowRaisesNoQuestion() throws Exception {
        long first = importEdited("{\"description\": \"Ida ao trabalho\"}");
        undo("/api/statement-imports/%d/undo".formatted(first));

        assertClasses(uploadCsv(ONE_FARE), "UNIQUE");
    }

    @Test
    void aRowWithAnotherAmountThanTheOriginalRaisesNoQuestion() throws Exception {
        importEdited("{\"description\": \"Ida ao trabalho\"}");

        assertClasses(uploadCsv("05/06/2026;Passagem de onibus;-7,00\n"), "UNIQUE");
    }

    @Test
    void aRowEditedIntoAnotherSavedPurchaseStillAsks() throws Exception {
        importEdited("{\"description\": \"Ida ao trabalho\"}");
        saveExpense("7.00", accountId);
        long batch = uploadCsv("05/06/2026;Padaria;-7,00\n");
        assertClasses(batch, "UNIQUE");

        patchItem(batch, 1, "{\"description\": \"Passagem de onibus\"}");

        assertClasses(batch, "POSSIBLE_DUPLICATE");
    }

    @Test
    void twoEqualRowsWithOneEditedBothAskWhenTheFileComesAgain() throws Exception {
        long first = uploadCsv(TWO_FARES);
        patchItem(first, 2, "{\"description\": \"Ida ao trabalho\"}");
        confirmWithCategories(first);
        assertThat(transactionCount()).isEqualTo(2);

        long second = uploadCsv(TWO_FARES);
        confirmWithCategories(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
    }

    @Test
    void twoEqualRowsBothEditedBothAskWhenTheFileComesAgain() throws Exception {
        long first = uploadCsv(TWO_FARES);
        patchItem(first, 1, "{\"description\": \"Volta para casa\"}");
        patchItem(first, 2, "{\"description\": \"Ida ao trabalho\"}");
        confirmWithCategories(first);
        assertThat(transactionCount()).isEqualTo(2);

        long second = uploadCsv(TWO_FARES);
        confirmWithCategories(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertClasses(second, "POSSIBLE_DUPLICATE", "POSSIBLE_DUPLICATE");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    /** Imports the one fare of a file after changing it in the preview. */
    private long importEdited(String edit) throws Exception {
        long batch = uploadCsv(ONE_FARE);
        patchItem(batch, 1, edit);
        confirmWithCategories(batch);
        assertThat(transactionCount()).isEqualTo(1);
        return batch;
    }

    private void assertEditedRowAsksWhenTheFileComesAgain(String edit) throws Exception {
        importEdited(edit);

        long second = uploadCsv(ONE_FARE);
        confirmWithCategories(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertClasses(second, "POSSIBLE_DUPLICATE");
    }

    private static String fare(LocalDate date) {
        return "%s;Passagem de onibus;-5,00\n"
                .formatted(date.format(DateTimeFormatter.ofPattern("dd/MM/yyyy")));
    }

    private long uploadAnsweredFare(LocalDate date) throws Exception {
        long batch = uploadCsv(fare(date));
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        selectCategories(batch);
        override(batch, 1);
        return batch;
    }

    private long saveFare(LocalDate date) throws Exception {
        return saveExpense("Passagem de onibus", date);
    }

    private long saveExpense(String description, LocalDate date) throws Exception {
        return json(mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(typedFare(description, date.toString())))
                .andExpect(status().isCreated())
                .andReturn()).get("id").asLong();
    }

    private void editExpense(long id, String description, LocalDate date) throws Exception {
        mockMvc.perform(put("/api/transactions/" + id)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(typedFare(description, date.toString())))
                .andExpect(status().isOk());
    }

    private String typedFare(String description, String date) throws Exception {
        return typedExpense(description, date, "5.00", accountId);
    }

    private String typedExpense(String description, String date, String amount, long account)
            throws Exception {
        return """
                {"type": "EXPENSE", "amount": %s, "description": "%s",
                 "date": "%s", "categoryId": %d, "accountId": %d}
                """.formatted(amount, description, date,
                categoryId(user, "Alimentação", CategoryType.EXPENSE), account);
    }

    private void saveExpense(String amount, long account) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(typedExpense("Passagem de onibus", "2026-06-05", amount, account)))
                .andExpect(status().isCreated());
    }

    /** One fare that asks because of a saved purchase, already told to go in anyway. */
    private long uploadFareAndImportAnyway() throws Exception {
        long batch = uploadCsv("05/06/2026;Passagem de onibus;-5,00\n");
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        selectCategories(batch);
        override(batch, 1);
        return batch;
    }

    private void assertAsksAgainAndSavesNothing(long batch, long saved) throws Exception {
        assertClasses(batch, "POSSIBLE_DUPLICATE");
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(saved);
        assertThat(detail(batch).get("items").get(0).get("duplicateOverride").asBoolean())
                .isFalse();
    }

    private void awaitSessionsWaitingForALock(int expected) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        try (Connection observer = dataSource.getConnection();
             PreparedStatement waiting = observer.prepareStatement("""
                     select count(*) from pg_stat_activity
                     where datname = current_database() and wait_event_type = 'Lock'
                     """)) {
            while (true) {
                try (ResultSet rows = waiting.executeQuery()) {
                    rows.next();
                    if (rows.getInt(1) >= expected) {
                        return;
                    }
                }
                if (System.nanoTime() > deadline) {
                    throw new AssertionError(
                            "%d sessões esperando um lock não apareceram".formatted(expected));
                }
                Thread.sleep(20);
            }
        }
    }

    private void changeAccount(long batchId, long account) throws Exception {
        mockMvc.perform(patch("/api/statement-imports/" + batchId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accountId\": %d}".formatted(account)))
                .andExpect(status().isOk());
    }

    private void undo(String path) throws Exception {
        mockMvc.perform(post(path).cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
    }

    private long createAccount(String name) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": 1000}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).get("id").asLong();
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private JsonNode upload(String filename, String content) throws Exception {
        MvcResult result = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", filename,
                                "application/octet-stream",
                                content.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result);
    }

    /** Uploads a headerless date;description;amount CSV and parses it into a preview. */
    private long uploadCsv(String rows) throws Exception {
        long batchId = upload("extrato.csv", rows).get("id").asLong();
        mockMvc.perform(put("/api/statement-imports/%d/csv-mapping".formatted(batchId))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"encoding": "UTF_8", "delimiter": "SEMICOLON",
                                 "hasHeader": false, "datePattern": "dd/MM/yyyy",
                                 "decimalSeparator": "COMMA", "thousandsSeparator": "DOT",
                                 "dateColumn": 0, "descriptionColumn": 1, "amountColumn": 2}
                                """))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/statement-imports/%d/reparse".formatted(batchId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
        return batchId;
    }

    private JsonNode detail(long batchId) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/statement-imports/" + batchId)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();
        return json(result);
    }

    private long itemId(long batchId, int sourceIndex) throws Exception {
        for (JsonNode item : detail(batchId).get("items")) {
            if (item.get("sourceIndex").asInt() == sourceIndex) {
                return item.get("id").asLong();
            }
        }
        throw new AssertionError("item %d não encontrado".formatted(sourceIndex));
    }

    private void assertClasses(long batchId, String... expected) throws Exception {
        assertThat(detail(batchId).get("items"))
                .extracting(item -> item.get("duplicateStatus").asString())
                .containsExactly(expected);
    }

    private JsonNode patchItem(long batchId, int sourceIndex, String body) throws Exception {
        MvcResult result = mockMvc.perform(patch("/api/statement-imports/%d/items/%d"
                        .formatted(batchId, itemId(batchId, sourceIndex)))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json(result);
    }

    private void override(long batchId, int sourceIndex) throws Exception {
        patchItem(batchId, sourceIndex, "{\"duplicateOverride\": true}");
    }

    private JsonNode confirm(long batchId, long... itemIds) throws Exception {
        var request = post("/api/statement-imports/%d/confirm".formatted(batchId))
                .cookie(user.session()).with(csrf());
        if (itemIds.length > 0) {
            request.contentType(MediaType.APPLICATION_JSON)
                    .content("{\"itemIds\": %s}".formatted(java.util.Arrays.toString(itemIds)));
        }
        return json(mockMvc.perform(request).andExpect(status().isOk()).andReturn());
    }

    private void selectCategories(long batchId) throws Exception {
        long category = categoryId(user, "Alimentação", CategoryType.EXPENSE);
        for (JsonNode item : detail(batchId).get("items")) {
            String state = item.get("status").asString();
            if (item.get("selectedCategoryId").isNull()
                    && (state.equals("READY") || state.equals("SKIPPED"))) {
                patchItem(batchId, item.get("sourceIndex").asInt(),
                        "{\"selectedCategoryId\": %d}".formatted(category));
            }
        }
    }

    private JsonNode confirmWithCategories(long batchId) throws Exception {
        selectCategories(batchId);
        return confirm(batchId);
    }

    private long transactionCount() throws Exception {
        MvcResult result = mockMvc.perform(get("/api/transactions").cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).get("totalElements").asLong();
    }
}
