package com.finora.api.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;

/**
 * Base currency exists per user, defaults to BRL, and stops being changeable
 * once there is a ledger it would reinterpret.
 */
class BaseCurrencyApiIntegrationTest extends AbstractIntegrationTest {

    private static final Pattern BLOCKING_DOMAINS =
            Pattern.compile("dados financeiros \\((.*?)\\)\\. A altera");

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    @PersistenceContext
    private EntityManager entityManager;

    @Test
    void newUserDefaultsToBrlAndMayStillChangeIt() throws Exception {
        TestUser user = registerUser();

        mockMvc.perform(get("/api/settings").cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("BRL"))
                .andExpect(jsonPath("$.baseCurrencyChangeable").value(true));
    }

    @Test
    void emptyUserCanChangeBaseCurrency() throws Exception {
        TestUser user = registerUser();

        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("USD", "0")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("USD"));

        mockMvc.perform(get("/api/settings").cookie(user.session()))
                .andExpect(jsonPath("$.baseCurrency").value("USD"));
    }

    @Test
    void userWithFinancialDataCannotChangeBaseCurrency() throws Exception {
        TestUser user = registerUser();
        createAccount(user);

        mockMvc.perform(get("/api/settings").cookie(user.session()))
                .andExpect(jsonPath("$.baseCurrencyChangeable").value(false));

        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("USD", "0")))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("BASE_CURRENCY_CHANGE_BLOCKED"));

        // The ledger was not reinterpreted.
        mockMvc.perform(get("/api/settings").cookie(user.session()))
                .andExpect(jsonPath("$.baseCurrency").value("BRL"));
    }

    @Test
    void aNonZeroCashBufferAloneBlocksTheChange() throws Exception {
        TestUser user = registerUser();
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody(null, "500.00")))
                .andExpect(status().isOk());

        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("EUR", "500.00")))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("BASE_CURRENCY_CHANGE_BLOCKED"));
    }

    @Test
    void omittingBaseCurrencyKeepsTheCurrentOneInsteadOfResettingToBrl() throws Exception {
        TestUser user = registerUser();
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("JPY", "0")))
                .andExpect(jsonPath("$.baseCurrency").value("JPY"));

        // An old client that does not know about baseCurrency at all.
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody(null, "0")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("JPY"));
    }

    @Test
    void resendingTheCurrentBaseCurrencyIsNotTreatedAsAChange() throws Exception {
        TestUser user = registerUser();
        createAccount(user);

        // Data exists, but BRL -> BRL changes nothing, so it must not be blocked.
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("BRL", "0")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("BRL"));
    }

    @Test
    void unsupportedBaseCurrencyIsRejected() throws Exception {
        TestUser user = registerUser();

        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("BTC", "0")))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_UNSUPPORTED"));
    }

    @Test
    void anotherUsersDataDoesNotBlockThisUser() throws Exception {
        TestUser other = registerUser("Outro");
        createAccount(other);

        TestUser user = registerUser();
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(settingsBody("USD", "0")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("USD"));
    }

    /**
     * One row in exactly one probed table is enough to block the switch, and
     * the same row owned by somebody else is not. The guard probes seventeen
     * tables; a typo in any of them would silently let a user with data in that
     * domain reinterpret it.
     *
     * <p>Foreign keys are switched off for this test's transaction
     * ({@code session_replication_role = replica}) so a child table can hold its
     * single row without the parents that would otherwise show up in the probe
     * and make the case prove the parent instead. The transaction rolls back.
     */
    @ParameterizedTest
    @EnumSource(ProbedTable.class)
    void aRowInOnlyThisTableBlocksTheSwitchAndAnotherUsersRowDoesNot(ProbedTable table)
            throws Exception {
        jdbc.execute("SET LOCAL session_replication_role = replica");
        TestUser owner = registerUser();
        TestUser bystander = registerUser();
        LocalDate today = LocalDate.now(clock);
        jdbc.update(table.insertFor(owner.id(), today, categoryOf(owner)));

        mockMvc.perform(get("/api/settings").cookie(owner.session()))
                .andExpect(jsonPath("$.baseCurrencyChangeable").value(false));
        MvcResult refused = switchTo(owner, "USD")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("BASE_CURRENCY_CHANGE_BLOCKED"))
                .andReturn();
        // Blocked by this table and by nothing else.
        assertThat(blockingDomains(refused)).isEqualTo(table.label);
        mockMvc.perform(get("/api/settings").cookie(owner.session()))
                .andExpect(jsonPath("$.baseCurrency").value("BRL"));

        // The owner's row is invisible to the other user.
        mockMvc.perform(get("/api/settings").cookie(bystander.session()))
                .andExpect(jsonPath("$.baseCurrencyChangeable").value(true));
        switchTo(bystander, "USD")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseCurrency").value("USD"));
    }

    /**
     * An offline receipt outlives the resource it created: deleting the budget
     * leaves the receipt (and its stored response) behind. That residue still
     * describes an amount denominated in the old base, so it blocks the switch.
     */
    @Test
    void aReceiptWhoseResourceWasDeletedStillBlocksTheSwitch() throws Exception {
        TestUser user = registerUser();
        Long category = categoryId(user, "Alimentação", CategoryType.EXPENSE);
        MvcResult created = mockMvc.perform(post("/api/budgets")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"month": "%s", "categoryId": %d, "limitAmount": 800.00}
                                """.formatted(YearMonth.now(clock), category)))
                .andExpect(status().isCreated())
                .andReturn();
        long budgetId = objectMapper
                .readTree(created.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
        jdbc.update("""
                INSERT INTO offline_mutation_receipts
                    (user_id, client_mutation_id, resource_type, operation, request_hash,
                     resource_id, result_code, response_payload)
                VALUES (?, gen_random_uuid(), 'BUDGET', 'CREATE', repeat('b', 64), ?,
                        'APPLIED', '{"limitAmount": 800.00}'::jsonb)
                """, user.id(), budgetId);
        mockMvc.perform(delete("/api/budgets/{id}", budgetId)
                        .cookie(user.session())
                        .with(csrf()))
                .andExpect(status().isNoContent());
        // The delete is only queued in the test transaction until flushed.
        entityManager.flush();

        // Receipt-only ledger: the budget is gone, the receipt is not.
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM budgets WHERE user_id = ?", Long.class, user.id()))
                .isZero();
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM offline_mutation_receipts WHERE user_id = ?",
                Long.class, user.id()))
                .isEqualTo(1L);

        MvcResult refused = switchTo(user, "USD")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("BASE_CURRENCY_CHANGE_BLOCKED"))
                .andReturn();
        assertThat(blockingDomains(refused)).isEqualTo("mutações offline");
    }

    private org.springframework.test.web.servlet.ResultActions switchTo(TestUser user,
            String baseCurrency) throws Exception {
        return mockMvc.perform(put("/api/settings")
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(settingsBody(baseCurrency, "0")));
    }

    private long categoryOf(TestUser user) {
        return categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    /** The domain list the guard put in the refusal message. */
    private String blockingDomains(MvcResult refused) throws Exception {
        String detail = objectMapper
                .readTree(refused.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("detail").stringValue();
        Matcher matcher = BLOCKING_DOMAINS.matcher(detail);
        assertThat(matcher.find()).as("blocking domains in: %s", detail).isTrue();
        return matcher.group(1);
    }

    /**
     * The seventeen tables {@code BaseCurrencyGuard} probes, with the pt-BR
     * label it reports and one minimal synthetic row each. Parent ids that are
     * not part of the row (card, invoice, account, ...) are deliberately
     * dangling; see the test above. Dates come from the injected clock.
     */
    enum ProbedTable {
        ACCOUNTS("contas", """
                INSERT INTO accounts (name, type, opening_balance, user_id, currency)
                VALUES ('Conta sintética', 'CHECKING', 0, %1$d, 'BRL')
                """),
        TRANSACTIONS("lançamentos", """
                INSERT INTO transactions
                    (user_id, type, amount, description, occurred_on, category_id,
                     payment_method, currency)
                VALUES (%1$d, 'EXPENSE', 10, 'Compra sintética', '%2$s', %3$d, 'PIX', 'BRL')
                """),
        BUDGETS("orçamentos", """
                INSERT INTO budgets (month_ref, category_id, limit_amount, user_id)
                VALUES (date_trunc('month', DATE '%2$s')::date, %3$d, 100, %1$d)
                """),
        COMMITMENTS("compromissos", """
                INSERT INTO commitments
                    (user_id, description, amount, category_id, cadence, due_day, start_date,
                     currency)
                VALUES (%1$d, 'Assinatura sintética', 30, %3$d, 'MONTHLY', 10, '%2$s', 'BRL')
                """),
        COMMITMENT_OCCURRENCES("ocorrências de compromissos", """
                INSERT INTO commitment_occurrences
                    (user_id, commitment_id, scheduled_date, effective_date)
                VALUES (%1$d, 999999, '%2$s', '%2$s')
                """),
        CREDIT_CARDS("cartões de crédito", """
                INSERT INTO credit_cards
                    (user_id, name, brand, credit_limit, closing_day, due_day, currency)
                VALUES (%1$d, 'Cartão sintético', 'VISA', 1000, 5, 12, 'BRL')
                """),
        CREDIT_CARD_INVOICES("faturas", """
                INSERT INTO credit_card_invoices
                    (user_id, card_id, reference_month, closing_date, due_date)
                VALUES (%1$d, 999999, date_trunc('month', DATE '%2$s')::date, '%2$s', '%2$s')
                """),
        CREDIT_CARD_PURCHASES("compras no cartão", """
                INSERT INTO credit_card_purchases
                    (user_id, card_id, category_id, description, purchase_date, total_amount,
                     installment_count)
                VALUES (%1$d, 999999, %3$d, 'Compra sintética', '%2$s', 100, 1)
                """),
        CREDIT_CARD_PAYMENTS("pagamentos de fatura", """
                INSERT INTO credit_card_payments
                    (user_id, invoice_id, account_id, amount, paid_on)
                VALUES (%1$d, 999999, 999999, 10, '%2$s')
                """),
        CREDIT_CARD_ADJUSTMENTS("ajustes de fatura", """
                INSERT INTO credit_card_adjustments
                    (user_id, invoice_id, kind, description, amount)
                VALUES (%1$d, 999999, 'CREDIT', 'Estorno sintético', 10)
                """),
        GOALS("metas", """
                INSERT INTO goals (name, target_amount, current_amount, user_id, currency)
                VALUES ('Meta sintética', 100, 0, %1$d, 'BRL')
                """),
        WISHLIST_ITEMS("itens da lista de desejos", """
                INSERT INTO wishlist_items
                    (user_id, name, category_id, reference_price, target_price, priority,
                     status, currency)
                VALUES (%1$d, 'Item sintético', %3$d, 100, 90, 'HIGH', 'MONITORING', 'BRL')
                """),
        PURCHASE_OPTIONS("opções de compra", """
                INSERT INTO purchase_options
                    (user_id, wishlist_item_id, merchant, payment_kind, base_price, shipping,
                     fees, installment_count, installment_amount, credit_card_id)
                VALUES (%1$d, 999999, 'Loja sintética', 'INSTALLMENT', 4800.20, 20.10, 10.05,
                        12, 400.86, 999999)
                """),
        WISHLIST_PRICE_SNAPSHOTS("histórico de preços", """
                INSERT INTO wishlist_price_snapshots
                    (user_id, wishlist_item_id, series_key, client_request_id, merchant,
                     merchant_normalized, payment_kind, base_price, shipping, fees,
                     nominal_cost, observed_on)
                VALUES (%1$d, 999999, 'MANUAL:loja:CASH', gen_random_uuid(), 'Loja', 'loja',
                        'CASH', 100, 0, 0, 100, '%2$s')
                """),
        STATEMENT_IMPORT_BATCHES("importações de extrato", """
                INSERT INTO statement_import_batches
                    (user_id, account_id, original_filename, format, file_sha256,
                     file_size_bytes, parser_version, fingerprint_version, status,
                     currency_source)
                VALUES (%1$d, 999999, 'sintetico.csv', 'CSV', repeat('a', 64), 10, 1, 1,
                        'PREVIEW_READY', 'ACCOUNT')
                """),
        NOTIFICATIONS("notificações", """
                INSERT INTO notifications
                    (user_id, source_key, source_event_id, type, severity, event_date, title,
                     resource_type, route, revision, first_seen_at, last_seen_at,
                     revision_changed_at, amount, currency)
                VALUES (%1$d, 'INVOICE:DUE', 'evt-1', 'INVOICE_DUE_SOON', 'WARNING', '%2$s',
                        'Fatura', 'CARD_INVOICE', '/cards/1', 1, now(), now(), now(), 10, 'BRL')
                """),
        OFFLINE_MUTATION_RECEIPTS("mutações offline", """
                INSERT INTO offline_mutation_receipts
                    (user_id, client_mutation_id, resource_type, operation, request_hash,
                     result_code, response_payload)
                VALUES (%1$d, gen_random_uuid(), 'TRANSACTION', 'CREATE', repeat('b', 64),
                        'APPLIED', '{"amount": 10}'::jsonb)
                """);

        final String label;
        private final String insert;

        ProbedTable(String label, String insert) {
            this.label = label;
            this.insert = insert;
        }

        /** Owner id, date and category id come from the test, never from user input. */
        String insertFor(long userId, LocalDate date, long categoryId) {
            return insert.formatted(userId, date, categoryId);
        }
    }

    private void createAccount(TestUser user) throws Exception {
        mockMvc.perform(post("/api/accounts")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta", "type": "CHECKING", "openingBalance": 0}
                                """))
                .andExpect(status().isCreated());
    }

    private static String settingsBody(String baseCurrency, String buffer) {
        String currencyField = baseCurrency == null
                ? ""
                : "\"baseCurrency\": \"%s\", ".formatted(baseCurrency);
        return """
                {%s"minimumCashBuffer": %s, "maxInstallmentCommitmentRatio": 0.3,
                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                """.formatted(currencyField, buffer);
    }
}
