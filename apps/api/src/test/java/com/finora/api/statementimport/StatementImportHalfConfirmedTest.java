package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * A confirmation that stopped midway leaves rows saved in one account while the
 * batch still reads PREVIEW_READY. The rest of that statement goes to the same
 * account, or the import is undone first.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementImportHalfConfirmedTest extends AbstractIntegrationTest {

    private static final String REFUSAL = "Parte deste extrato já entrou na conta escolhida. "
            + "Importe o resto nela ou desfaça a importação para trocar de conta.";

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
            <FITID>FIT-HALF-1
            <NAME>Padaria Sao Joao
            </STMTTRN>
            <STMTTRN>
            <TRNTYPE>DEBIT
            <DTPOSTED>20260606
            <TRNAMT>-40.00
            <FITID>FIT-HALF-2
            <NAME>Farmacia Central
            </STMTTRN>
            </BANKTRANLIST>
            </STMTRS></STMTTRNRS></BANKMSGSRSV1>
            </OFX>
            """;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    private TestUser user;
    private long accountId;
    private long otherAccountId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser("Interrompida");
        accountId = createAccount("Conta Corrente");
        otherAccountId = createAccount("Conta Reserva");
    }

    @Test
    void aBatchWithOneRowImportedKeepsItsAccount() throws Exception {
        long batch = uploadWithCategories();
        halfConfirm(batch);
        String batchBefore = batchRow(batch);
        String rowsBefore = itemRows(batch);

        JsonNode refusal = changeAccount(batch, otherAccountId, 422);

        assertThat(refusal.get("code").asString()).isEqualTo("STATEMENT_BATCH_LOCKED");
        assertThat(refusal.get("detail").asString()).isEqualTo(REFUSAL);
        assertThat(batchRow(batch)).isEqualTo(batchBefore);
        assertThat(itemRows(batch)).isEqualTo(rowsBefore);

        confirm(batch);
        assertThat(transactionsIn(accountId)).isEqualTo(2);
        assertThat(transactionsIn(otherAccountId)).isZero();
    }

    @Test
    void undoingEveryImportedRowFreesTheAccountAgain() throws Exception {
        long batch = uploadWithCategories();
        halfConfirm(batch);
        mockMvc.perform(post("/api/statement-imports/%d/undo".formatted(batch))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());

        JsonNode moved = changeAccount(batch, otherAccountId, 200);

        assertThat(moved.get("accountId").asLong()).isEqualTo(otherAccountId);
        confirm(batch);
        assertThat(transactionsIn(accountId)).isZero();
        assertThat(transactionsIn(otherAccountId)).isEqualTo(1);
    }

    @Test
    void aBatchWithNothingImportedChangesAccount() throws Exception {
        long batch = uploadWithCategories();

        JsonNode moved = changeAccount(batch, otherAccountId, 200);

        assertThat(moved.get("accountId").asLong()).isEqualTo(otherAccountId);
        confirm(batch);
        assertThat(transactionsIn(accountId)).isZero();
        assertThat(transactionsIn(otherAccountId)).isEqualTo(2);
    }

    @Test
    void anAccountChangeThatWaitsForARowBeingImportedIsRefused() throws Exception {
        long batch = uploadWithCategories();
        long first = itemId(batch, 1);

        ExecutorService executor = Executors.newFixedThreadPool(2);
        // Closing the connection rolls back, so a failure here frees the account too.
        try (Connection holder = dataSource.getConnection()) {
            holder.setAutoCommit(false);
            try (PreparedStatement lock = holder.prepareStatement(
                    "select id from accounts where id = ? for update")) {
                lock.setLong(1, accountId);
                lock.executeQuery();
            }
            // The confirmation stops while saving the transaction, holding the
            // statement row; the change arrives while nothing of the batch is
            // committed as imported yet.
            Future<JsonNode> confirmation = executor.submit(() -> confirm(batch, first));
            awaitSessionsWaitingForALock(1);
            Future<JsonNode> change =
                    executor.submit(() -> changeAccount(batch, otherAccountId, 422));
            awaitSessionsWaitingForALock(2);
            holder.commit();

            confirmation.get(30, TimeUnit.SECONDS);
            assertThat(change.get(30, TimeUnit.SECONDS).get("detail").asString())
                    .isEqualTo(REFUSAL);
        } finally {
            executor.shutdown();
        }
        assertThat(detail(batch).get("accountId").asLong()).isEqualTo(accountId);
        confirm(batch);
        assertThat(transactionsIn(accountId)).isEqualTo(2);
        assertThat(transactionsIn(otherAccountId)).isZero();
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    /**
     * What a confirmation leaves when the app dies after the first row: the
     * row is committed, the batch status never moved.
     */
    private void halfConfirm(long batch) throws Exception {
        confirm(batch, itemId(batch, 1));
        jdbc.update("""
                UPDATE statement_import_batches
                SET status = 'PREVIEW_READY', confirmed_at = NULL
                WHERE id = ?
                """, batch);
    }

    private String batchRow(long batch) {
        return jdbc.queryForList("SELECT * FROM statement_import_batches WHERE id = ?", batch)
                .toString();
    }

    private String itemRows(long batch) {
        return jdbc.queryForList(
                "SELECT * FROM statement_import_items WHERE batch_id = ? ORDER BY id", batch)
                .toString();
    }

    private long transactionsIn(long account) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM transactions WHERE account_id = ?", Long.class, account);
        return count != null ? count : -1;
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

    private long uploadWithCategories() throws Exception {
        MvcResult result = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.ofx",
                                "application/octet-stream", OFX.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn();
        long batch = json(result).get("id").asLong();
        long category = categoryId(user, "Alimentação", CategoryType.EXPENSE);
        for (JsonNode item : json(result).get("items")) {
            mockMvc.perform(patch("/api/statement-imports/%d/items/%d"
                            .formatted(batch, item.get("id").asLong()))
                            .cookie(user.session()).with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"selectedCategoryId\": %d}".formatted(category)))
                    .andExpect(status().isOk());
        }
        return batch;
    }

    private JsonNode detail(long batch) throws Exception {
        return json(mockMvc.perform(get("/api/statement-imports/" + batch).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn());
    }

    private long itemId(long batch, int sourceIndex) throws Exception {
        for (JsonNode item : detail(batch).get("items")) {
            if (item.get("sourceIndex").asInt() == sourceIndex) {
                return item.get("id").asLong();
            }
        }
        throw new AssertionError("item %d não encontrado".formatted(sourceIndex));
    }

    private JsonNode confirm(long batch, long... itemIds) throws Exception {
        var request = post("/api/statement-imports/%d/confirm".formatted(batch))
                .cookie(user.session()).with(csrf());
        if (itemIds.length > 0) {
            request.contentType(MediaType.APPLICATION_JSON)
                    .content("{\"itemIds\": %s}".formatted(java.util.Arrays.toString(itemIds)));
        }
        return json(mockMvc.perform(request).andExpect(status().isOk()).andReturn());
    }

    private JsonNode changeAccount(long batch, long account, int expected) throws Exception {
        return json(mockMvc.perform(patch("/api/statement-imports/" + batch)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accountId\": %d}".formatted(account)))
                .andExpect(status().is(expected))
                .andReturn());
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
}
