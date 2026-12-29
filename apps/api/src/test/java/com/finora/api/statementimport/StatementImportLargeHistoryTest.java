package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import jakarta.persistence.EntityManagerFactory;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * Checking an answered row costs the same however long the account's history
 * is. A query that takes one parameter per imported entry is slow after some
 * years and fails above 65,535 of them.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class StatementImportLargeHistoryTest extends AbstractIntegrationTest {

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    @Autowired
    private EntityManagerFactory entityManagerFactory;

    private TestUser user;
    private long accountId;
    private long category;

    /** What one request asked of the database. */
    private record Cost(List<String> statements, long entitiesLoaded) {
    }

    @Test
    void aClickOnAnAnsweredRowRunsTheSameQueriesWhateverTheImportedHistory() throws Exception {
        user = registerUser("Importadora");
        category = categoryId(user, "Alimentação", CategoryType.EXPENSE);
        accountId = json(mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000}
                                """))
                .andExpect(status().isCreated())
                .andReturn()).get("id").asLong();
        LocalDate date = LocalDate.now(clock).minusDays(10);

        // One imported row, long before the statement, is the model for more.
        long seed = uploadCsv(date.minusDays(400), "Compra");
        long seedItem = item(seed).get("id").asLong();
        selectCategory(seed, seedItem);
        mockMvc.perform(post("/api/statement-imports/%d/confirm".formatted(seed))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": 5.00, "description": "Passagem",
                                 "date": "%s", "categoryId": %d, "accountId": %d}
                                """.formatted(date, category, accountId)))
                .andExpect(status().isCreated());
        long batch = uploadCsv(date, "Passagem");
        long row = item(batch).get("id").asLong();
        selectCategory(batch, row);
        patchItem(batch, row, "{\"duplicateOverride\": true}");

        Cost small = click(batch, row);
        importedHistory(seedItem, 300);
        Cost large = click(batch, row);

        assertThat(small.statements()).anyMatch(sql -> sql.contains("original_date"));
        assertThat(large).isEqualTo(small);
        assertThat(item(batch).get("duplicateOverride").asBoolean()).isTrue();
    }

    private Cost click(long batch, long row) throws Exception {
        selectCategory(batch, row);
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class)
                .getStatistics();
        Logger sql = (Logger) LoggerFactory.getLogger("org.hibernate.SQL");
        Level level = sql.getLevel();
        ListAppender<ILoggingEvent> logged = new ListAppender<>();
        logged.start();
        sql.addAppender(logged);
        sql.setLevel(Level.DEBUG);
        statistics.setStatisticsEnabled(true);
        statistics.clear();
        try {
            selectCategory(batch, row);
            return new Cost(logged.list.stream().map(ILoggingEvent::getFormattedMessage).toList(),
                    statistics.getEntityLoadCount());
        } finally {
            statistics.setStatisticsEnabled(false);
            sql.setLevel(level);
            sql.detachAppender(logged);
        }
    }

    /** Imported rows and their transactions, all before the statement's dates. */
    private void importedHistory(long seedItem, int count) {
        jdbc.update("""
                with seed as (select * from statement_import_items where id = ?),
                rows as (
                    insert into statement_import_items (user_id, batch_id, account_id,
                        source_index, posted_date, amount, type, description, original_date,
                        original_amount, original_type, original_description,
                        normalized_description, status, imported_at)
                    select s.user_id, s.batch_id, s.account_id, n + 1,
                        s.posted_date - n, s.amount, s.type, 'Compra ' || n,
                        s.posted_date - n, s.amount, s.type, 'Compra ' || n,
                        'compra ' || n, 'IMPORTED', now()
                    from seed s, generate_series(1, ?) n
                    returning id, user_id, posted_date, amount, description)
                insert into transactions (user_id, currency, type, amount, description,
                    occurred_on, category_id, account_id, statement_import_item_id)
                select r.user_id, t.currency, t.type, r.amount, r.description, r.posted_date,
                    t.category_id, t.account_id, r.id
                from rows r join transactions t on t.statement_import_item_id = ?
                """, seedItem, count, seedItem);
    }

    private long uploadCsv(LocalDate date, String description) throws Exception {
        String row = "%s;%s;-5,00\n".formatted(
                date.format(DateTimeFormatter.ofPattern("dd/MM/yyyy")), description);
        long batch = json(mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.csv",
                                "application/octet-stream",
                                row.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isCreated())
                .andReturn()).get("id").asLong();
        mockMvc.perform(put("/api/statement-imports/%d/csv-mapping".formatted(batch))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"encoding": "UTF_8", "delimiter": "SEMICOLON",
                                 "hasHeader": false, "datePattern": "dd/MM/yyyy",
                                 "decimalSeparator": "COMMA", "thousandsSeparator": "DOT",
                                 "dateColumn": 0, "descriptionColumn": 1, "amountColumn": 2}
                                """))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/statement-imports/%d/reparse".formatted(batch))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
        return batch;
    }

    private void selectCategory(long batch, long row) throws Exception {
        patchItem(batch, row, "{\"selectedCategoryId\": %d}".formatted(category));
    }

    private void patchItem(long batch, long row, String body) throws Exception {
        mockMvc.perform(patch("/api/statement-imports/%d/items/%d".formatted(batch, row))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private JsonNode item(long batch) throws Exception {
        return json(mockMvc.perform(get("/api/statement-imports/" + batch)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn()).get("items").get(0);
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }
}
