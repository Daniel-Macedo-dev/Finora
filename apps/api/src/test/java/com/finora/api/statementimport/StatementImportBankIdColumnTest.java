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
import java.time.Clock;
import java.time.LocalDate;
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
import tools.jackson.databind.JsonNode;

/**
 * The same CSV mapped once with the bank id column and once without it is
 * still the same statement: the second import asks before it saves a line
 * again. Two lines that both have a bank id are told apart by the id.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementImportBankIdColumnTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private long accountId;
    private LocalDate date;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser("Importadora");
        accountId = createAccount("Conta Corrente");
        date = LocalDate.now(clock).minusDays(10);
    }

    @ParameterizedTest
    @CsvSource({"true,false", "true,true", "false,false", "false,true"})
    void theOtherMappingOfAnImportedLineAsksAndOneAnswerSavesItOnce(boolean firstWithId,
            boolean dateMoved) throws Exception {
        long first = uploadFare(firstWithId, "FARE-1");
        long second = uploadFare(!firstWithId, "FARE-1");
        editAndConfirm(first, dateMoved);
        assertThat(transactionCount()).isEqualTo(1);

        selectCategory(second);
        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertClass(second, "POSSIBLE_DUPLICATE");
        assertOneAnswerSavesOnce(second, 2);
    }

    @ParameterizedTest
    @CsvSource({"true,false", "true,true", "false,false", "false,true"})
    void anAnswerGivenBeforeTheOtherMappingWasImportedIsTakenBack(boolean firstWithId,
            boolean dateMoved) throws Exception {
        saveFare();
        long first = uploadFare(firstWithId, "FARE-1");
        long second = uploadFare(!firstWithId, "FARE-1");
        selectCategory(second);
        answer(second);
        editAndConfirm(first, dateMoved);
        assertThat(transactionCount()).isEqualTo(2);

        confirm(second);

        assertThat(transactionCount()).isEqualTo(2);
        assertClass(second, "POSSIBLE_DUPLICATE");
        assertThat(item(second).get("duplicateOverride").asBoolean()).isFalse();
        assertOneAnswerSavesOnce(second, 3);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void twoLinesWithDifferentBankIdsRaiseNoNewQuestion(boolean answered) throws Exception {
        if (answered) {
            saveFare();
        }
        long first = uploadFare(true, "FARE-1");
        long second = uploadFare(true, "FARE-2");
        selectCategory(second);
        if (answered) {
            answer(second);
        }
        editAndConfirm(first, false);

        confirm(second);

        assertThat(transactionCount()).isEqualTo(answered ? 3 : 2);
        assertClass(second, answered ? "POSSIBLE_DUPLICATE" : "UNIQUE");
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void anUndoneImportOfTheOtherMappingRaisesNoQuestion(boolean firstWithId) throws Exception {
        long first = uploadFare(firstWithId, "FARE-1");
        editAndConfirm(first, false);
        mockMvc.perform(post("/api/statement-imports/%d/undo".formatted(first))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());

        long second = uploadFare(!firstWithId, "FARE-1");
        assertClass(second, "UNIQUE");
        selectCategory(second);
        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void theRepeatsOfABankLineAskWithTheRowAnotherImportSaved(boolean firstRowSkipped)
            throws Exception {
        editAndConfirm(uploadFare(false, "FARE-1"), false);
        long second = upload(true, row("Passagem de onibus", "FARE-1")
                + row("Passagem centro", "FARE-1"));
        selectCategory(second, 0);
        selectCategory(second, 1);
        if (firstRowSkipped) {
            patchItem(second, 0, "{\"included\": false}");
        }

        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(second, 0).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertThat(item(second, 1).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        patchItem(second, 1, "{\"duplicateOverride\": true}");
        confirm(second);
        confirm(second);
        assertThat(transactionCount()).isEqualTo(2);
    }

    @Test
    void aRepeatedBankLineLeavesTheInvoicePaymentToTheRowThatIsIt() throws Exception {
        editAndConfirm(uploadFare(false, "FARE-1"), false);
        payCardInvoice("5.00");
        long second = upload(true, row("Passagem de onibus", "FARE-1")
                + row("Passagem centro", "FARE-1")
                + row("Pagamento de fatura", "PAY-1"));
        selectCategory(second, 0);
        selectCategory(second, 1);
        selectCategory(second, 2);

        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(second, 2).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertThat(item(second, 2).hasNonNull("matchedInvoicePayment")).isTrue();
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aBankLineWithAnAskedRowTakesOnlyOneInvoicePayment(boolean fiveFirst) throws Exception {
        editAndConfirm(uploadFare(false, "FARE-1"), false);
        payCardInvoice("5.00", "7.00");
        String five = row("Passagem de onibus", "FARE-1");
        String seven = row("Passagem centro", "7,00", "FARE-1");
        long second = upload(true, (fiveFirst ? five + seven : seven + five)
                + row("Pagamento de fatura", "7,00", "PAY-1"));
        selectCategory(second, 0);
        selectCategory(second, 1);
        selectCategory(second, 2);

        confirm(second);

        assertThat(transactionCount()).isEqualTo(1);
        assertThat(item(second, 2).get("duplicateStatus").asString())
                .isEqualTo("POSSIBLE_DUPLICATE");
        assertThat(item(second, 2).hasNonNull("matchedInvoicePayment")).isTrue();
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    /** The same file both times; only the mapping says whether the id is read. */
    private long uploadFare(boolean withId, String bankId) throws Exception {
        return upload(withId, row("Passagem de onibus", bankId));
    }

    private String row(String description, String bankId) {
        return row(description, "5,00", bankId);
    }

    private String row(String description, String amount, String bankId) {
        return "%s;%s;-%s;%s\n".formatted(date.format(DateTimeFormatter.ofPattern("dd/MM/yyyy")),
                description, amount, bankId);
    }

    private long upload(boolean withId, String rows) throws Exception {
        MvcResult uploaded = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.csv",
                                "application/octet-stream",
                                rows.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn();
        long batch = json(uploaded).get("id").asLong();
        mockMvc.perform(put("/api/statement-imports/%d/csv-mapping".formatted(batch))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"encoding": "UTF_8", "delimiter": "SEMICOLON",
                                 "hasHeader": false, "datePattern": "dd/MM/yyyy",
                                 "decimalSeparator": "COMMA", "thousandsSeparator": "DOT",
                                 "dateColumn": 0, "descriptionColumn": 1, "amountColumn": 2%s}
                                """.formatted(withId ? ", \"externalIdColumn\": 3" : "")))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/statement-imports/%d/reparse".formatted(batch))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
        return batch;
    }

    private void editAndConfirm(long batch, boolean dateMoved) throws Exception {
        selectCategory(batch);
        patchItem(batch, dateMoved
                ? "{\"postedDate\": \"%s\"}".formatted(date.minusDays(20))
                : "{\"description\": \"Onibus do aeroporto\"}");
        confirm(batch);
    }

    private void assertOneAnswerSavesOnce(long batch, long expected) throws Exception {
        answer(batch);
        confirm(batch);
        confirm(batch);
        assertThat(transactionCount()).isEqualTo(expected);
    }

    private void saveFare() throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": 5.00,
                                 "description": "Passagem de onibus", "date": "%s",
                                 "categoryId": %d, "accountId": %d}
                                """.formatted(date, category(), accountId)))
                .andExpect(status().isCreated());
    }

    private long category() throws Exception {
        return categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    private void selectCategory(long batch) throws Exception {
        patchItem(batch, "{\"selectedCategoryId\": %d}".formatted(category()));
    }

    private void answer(long batch) throws Exception {
        patchItem(batch, "{\"duplicateOverride\": true}");
    }

    private void selectCategory(long batch, int index) throws Exception {
        patchItem(batch, index, "{\"selectedCategoryId\": %d}".formatted(category()));
    }

    private void patchItem(long batch, String body) throws Exception {
        patchItem(batch, 0, body);
    }

    private void patchItem(long batch, int index, String body) throws Exception {
        mockMvc.perform(patch("/api/statement-imports/%d/items/%d"
                        .formatted(batch, item(batch, index).get("id").asLong()))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private void confirm(long batch) throws Exception {
        mockMvc.perform(post("/api/statement-imports/%d/confirm".formatted(batch))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
    }

    /** The first row of the file. */
    private JsonNode item(long batch) throws Exception {
        return item(batch, 0);
    }

    /** A row by its place in the file, from zero. */
    private JsonNode item(long batch, int index) throws Exception {
        return json(mockMvc.perform(get("/api/statement-imports/" + batch)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn()).get("items").get(index);
    }

    /** A card purchase of 1,000 with parts of its invoice paid from the account. */
    private void payCardInvoice(String... amounts) throws Exception {
        long card = create("/api/credit-cards", """
                {"name": "Cartao", "brand": "VISA", "creditLimit": 5000,
                 "closingDay": 10, "dueDay": 17}
                """).get("id").asLong();
        create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Compra no cartao", "categoryId": %d,
                 "purchaseDate": "%s", "totalAmount": 1000, "installmentCount": 1}
                """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                LocalDate.now(clock).minusDays(60)));
        long invoice = json(mockMvc.perform(
                        get("/api/credit-cards/%d/invoices".formatted(card))
                                .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn()).get(0).get("id").asLong();
        for (String amount : amounts) {
            create("/api/credit-cards/%d/invoices/%d/payments".formatted(card, invoice), """
                    {"accountId": %d, "amount": %s, "paidOn": "%s"}
                    """.formatted(accountId, amount, date));
        }
    }

    private JsonNode create(String path, String body) throws Exception {
        return json(mockMvc.perform(post(path)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn());
    }

    private void assertClass(long batch, String expected) throws Exception {
        assertThat(item(batch).get("duplicateStatus").asString()).isEqualTo(expected);
    }

    private long createAccount(String name) throws Exception {
        return json(mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": 1000}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andReturn()).get("id").asLong();
    }

    private long transactionCount() throws Exception {
        return json(mockMvc.perform(get("/api/transactions").cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn()).get("totalElements").asLong();
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }
}
