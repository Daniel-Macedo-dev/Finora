package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.stream.Collectors;
import org.hibernate.exception.ConstraintViolationException;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * A constraint violation while confirming an item must never put statement
 * data in the logs: PostgreSQL's constraint messages quote the offending row
 * ("Key (...)=(...) already exists"), so only the constraint name and the
 * SQLState may be logged. The HTTP answer is unchanged.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementConfirmationLoggingTest extends AbstractIntegrationTest {

    private static final String ROW_VALUE_DESCRIPTION = "Padaria Sao Joao";
    private static final String ROW_VALUE_AMOUNT = "25.90";
    private static final String CONSTRAINT = "uq_transactions_import_item";
    private static final String SQL_STATE = "23505";

    private static final String OFX = """
            OFXHEADER:100
            DATA:OFXSGML

            <OFX>
            <BANKMSGSRSV1><STMTTRNRS><STMTRS>
            <CURDEF>BRL
            <BANKTRANLIST>
            <STMTTRN>
            <TRNTYPE>DEBIT
            <DTPOSTED>20260605
            <TRNAMT>-25.90
            <FITID>FIT-LOG-1
            <NAME>Padaria Sao Joao
            </STMTTRN>
            </BANKTRANLIST>
            </STMTRS></STMTTRNRS></BANKMSGSRSV1>
            </OFX>
            """;

    @MockitoSpyBean
    private StatementMaterializationService materialization;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private Logger serviceLogger;
    private Level previousLevel;

    private TestUser user;
    private long accountId;

    @BeforeEach
    void setUp() throws Exception {
        serviceLogger = (Logger) LoggerFactory.getLogger(StatementConfirmationService.class);
        previousLevel = serviceLogger.getLevel();
        serviceLogger.setLevel(Level.ALL);
        appender.start();
        serviceLogger.addAppender(appender);

        user = registerUser("Logger");
        MvcResult account = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta Corrente", "type": "CHECKING",
                                 "openingBalance": 1000}
                                """))
                .andExpect(status().isCreated())
                .andReturn();
        accountId = json(account).get("id").asLong();
    }

    @AfterEach
    void tearDown() {
        serviceLogger.detachAppender(appender);
        serviceLogger.setLevel(previousLevel);
        appender.stop();
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    /** Uploads the statement and picks a category; returns the batch id. */
    private long uploadReadyBatch() throws Exception {
        MvcResult upload = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.ofx",
                                "application/octet-stream", OFX.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn();
        JsonNode batch = json(upload);
        long batchId = batch.get("id").asLong();
        long itemId = batch.get("items").get(0).get("id").asLong();
        mockMvc.perform(patch("/api/statement-imports/%d/items/%d".formatted(batchId, itemId))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"selectedCategoryId\": %d}".formatted(
                                categoryId(user, "Alimentação", CategoryType.EXPENSE))))
                .andExpect(status().isOk());
        return batchId;
    }

    private JsonNode confirm(long batchId) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/statement-imports/%d/confirm"
                        .formatted(batchId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andReturn();
        return json(result);
    }

    private String loggedText() {
        return renderedText(appender);
    }

    /**
     * The whole captured event: formatted message plus the full throwable
     * (stack trace and every nested cause message), so a leaked driver message
     * anywhere in the cause chain is visible to the assertions.
     */
    private static String renderedText(ListAppender<ILoggingEvent> source) {
        return source.list.stream()
                .map(event -> event.getFormattedMessage() + " "
                        + (event.getThrowableProxy() == null
                                ? ""
                                : ThrowableProxyUtil.asString(event.getThrowableProxy())))
                .collect(Collectors.joining("\n"));
    }

    /**
     * The unexpected-failure event carries a random error id (36-char UUID)
     * so the log line can be correlated; dropping it must turn a test red.
     */
    private static void assertErrorEventCarriesErrorId(ListAppender<ILoggingEvent> source) {
        assertThat(source.list)
                .filteredOn(event -> event.getLevel() == Level.ERROR)
                .isNotEmpty()
                .allSatisfy(event -> assertThat(event.getFormattedMessage())
                        .containsPattern("erro=[0-9a-f-]{36}"));
    }

    private void assertFailedWithoutRowData(JsonNode response) {
        JsonNode result = response.get("results").get(0);
        assertThat(result.get("result").asString()).isEqualTo("FAILED");
        assertThat(result.get("code").asString()).isEqualTo("STATEMENT_ITEM_FAILED");
        assertThat(result.get("message").asString())
                .isEqualTo("Não foi possível importar este lançamento.");
    }

    private static SQLException driverErrorWithRowValues() {
        return new SQLException(
                "ERROR: duplicate key value violates unique constraint \"" + CONSTRAINT + "\"\n"
                        + "  Detail: Key (description, amount)=(" + ROW_VALUE_DESCRIPTION + ", "
                        + ROW_VALUE_AMOUNT + ") already exists.",
                SQL_STATE);
    }

    private void assertConflictAnsweredWithoutRowData(JsonNode response) {
        JsonNode result = response.get("results").get(0);
        assertThat(result.get("result").asString()).isEqualTo("FAILED");
        assertThat(result.get("code").asString()).isEqualTo("STATEMENT_ITEM_CONFLICT");
        assertThat(result.get("message").asString())
                .isEqualTo("O lançamento conflita com dados existentes.");
    }

    @Test
    void hibernateConstraintViolationLogsOnlyConstraintNameAndSqlState() throws Exception {
        SQLException driverError = new SQLException(
                "ERROR: duplicate key value violates unique constraint \"" + CONSTRAINT + "\"\n"
                        + "  Detail: Key (description, amount)=(" + ROW_VALUE_DESCRIPTION + ", "
                        + ROW_VALUE_AMOUNT + ") already exists.",
                SQL_STATE);
        doThrow(new DataIntegrityViolationException("could not execute statement",
                new ConstraintViolationException("could not execute statement", driverError,
                        CONSTRAINT)))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertConflictAnsweredWithoutRowData(response);
        String logs = loggedText();
        assertThat(logs).doesNotContain(ROW_VALUE_DESCRIPTION).doesNotContain(ROW_VALUE_AMOUNT);
        assertThat(logs).contains(CONSTRAINT).contains(SQL_STATE);
    }

    @Test
    @SuppressWarnings("deprecation")
    void postgresDriverExceptionLogsOnlyConstraintNameAndSqlState() throws Exception {
        PSQLException driverError = new PSQLException(new ServerErrorMessage(
                "SERROR\0C" + SQL_STATE
                        + "\0Mduplicate key value violates unique constraint \"" + CONSTRAINT
                        + "\"\0DKey (description, amount)=(" + ROW_VALUE_DESCRIPTION + ", "
                        + ROW_VALUE_AMOUNT + ") already exists.\0n" + CONSTRAINT + "\0\0"));
        doThrow(new DataIntegrityViolationException("could not execute statement", driverError))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertConflictAnsweredWithoutRowData(response);
        String logs = loggedText();
        assertThat(logs).doesNotContain(ROW_VALUE_DESCRIPTION).doesNotContain(ROW_VALUE_AMOUNT);
        assertThat(logs).contains("restrição=" + CONSTRAINT).contains("sqlState=" + SQL_STATE);
    }

    @Test
    void plainSqlExceptionLogsOnlySqlStateNeverItsMessage() throws Exception {
        SQLException driverError = new SQLException(
                "Detail: Key (description)=(" + ROW_VALUE_DESCRIPTION + ", " + ROW_VALUE_AMOUNT
                        + ") already exists.",
                SQL_STATE);
        doThrow(new DataIntegrityViolationException("could not execute statement", driverError))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertConflictAnsweredWithoutRowData(response);
        String logs = loggedText();
        assertThat(logs).doesNotContain(ROW_VALUE_DESCRIPTION).doesNotContain(ROW_VALUE_AMOUNT);
        assertThat(logs).contains(SQL_STATE);
    }

    @Test
    void unexpectedExceptionWrappingDriverErrorLogsNoRowValuesAndNoThrowable() throws Exception {
        doThrow(new IllegalStateException("unexpected failure", driverErrorWithRowValues()))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertFailedWithoutRowData(response);
        String logs = loggedText();
        assertThat(logs).doesNotContain(ROW_VALUE_DESCRIPTION).doesNotContain(ROW_VALUE_AMOUNT);
        assertThat(logs)
                .contains(SQL_STATE)
                .contains(IllegalStateException.class.getName());
        assertThat(appender.list).isNotEmpty()
                .allSatisfy(event -> assertThat(event.getThrowableProxy()).isNull());
        assertErrorEventCarriesErrorId(appender);
    }

    @Test
    void unexpectedExceptionWrappingConstraintViolationLogsConstraintAndSqlState()
            throws Exception {
        doThrow(new IllegalStateException("unexpected failure",
                new ConstraintViolationException("could not execute statement",
                        driverErrorWithRowValues(), CONSTRAINT)))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertFailedWithoutRowData(response);
        String logs = loggedText();
        assertThat(logs).doesNotContain(ROW_VALUE_DESCRIPTION).doesNotContain(ROW_VALUE_AMOUNT);
        assertThat(logs)
                .contains("restrição=" + CONSTRAINT)
                .contains("sqlState=" + SQL_STATE)
                .contains(IllegalStateException.class.getName());
        assertThat(appender.list).isNotEmpty()
                .allSatisfy(event -> assertThat(event.getThrowableProxy()).isNull());
        assertErrorEventCarriesErrorId(appender);
    }

    @Test
    void undoFailureWrappingDriverErrorLogsNoRowValuesAndNoThrowable() throws Exception {
        Logger undoLogger = (Logger) LoggerFactory.getLogger(StatementUndoService.class);
        Level undoPreviousLevel = undoLogger.getLevel();
        ListAppender<ILoggingEvent> undoAppender = new ListAppender<>();
        undoLogger.setLevel(Level.ALL);
        undoAppender.start();
        undoLogger.addAppender(undoAppender);
        try {
            long batchId = uploadReadyBatch();
            confirm(batchId);
            doThrow(new IllegalStateException("unexpected failure", driverErrorWithRowValues()))
                    .when(materialization).undo(anyLong(), anyLong(), anyLong());

            MvcResult result = mockMvc.perform(post("/api/statement-imports/%d/undo"
                            .formatted(batchId))
                            .cookie(user.session()).with(csrf()))
                    .andExpect(status().isOk())
                    .andReturn();

            JsonNode item = json(result).get("results").get(0);
            assertThat(item.get("result").asString()).isEqualTo("FAILED");
            assertThat(item.get("code").asString()).isEqualTo("STATEMENT_UNDO_FAILED");
            assertThat(item.get("message").asString())
                    .isEqualTo("Não foi possível desfazer este lançamento.");
            String logs = renderedText(undoAppender);
            assertThat(logs)
                    .doesNotContain(ROW_VALUE_DESCRIPTION)
                    .doesNotContain(ROW_VALUE_AMOUNT);
            assertThat(logs)
                    .contains(SQL_STATE)
                    .contains(IllegalStateException.class.getName());
            assertThat(undoAppender.list).isNotEmpty()
                    .allSatisfy(event -> assertThat(event.getThrowableProxy()).isNull());
            assertErrorEventCarriesErrorId(undoAppender);
        } finally {
            undoLogger.detachAppender(undoAppender);
            undoLogger.setLevel(undoPreviousLevel);
            undoAppender.stop();
        }
    }

    @Test
    void violationWithoutAnySqlCauseLogsNothingFromTheMessage() throws Exception {
        doThrow(new DataIntegrityViolationException(
                "Key (description)=(" + ROW_VALUE_DESCRIPTION + ") " + ROW_VALUE_AMOUNT))
                .when(materialization).materialize(anyLong(), anyLong(), anyLong());

        JsonNode response = confirm(uploadReadyBatch());

        assertConflictAnsweredWithoutRowData(response);
        assertThat(loggedText())
                .doesNotContain(ROW_VALUE_DESCRIPTION)
                .doesNotContain(ROW_VALUE_AMOUNT);
    }
}
