package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Real PostgreSQL proof that a populated V20 database survives V21: the
 * statement rows gain an empty invoice-payment match, and neither they nor the
 * payments already recorded change.
 */
class MigrationFromPopulatedV20Test {

    private static final String OWNER =
            "(SELECT id FROM users WHERE username = 'owner@finora.test')";
    private static final String ACCOUNT = "(SELECT id FROM accounts WHERE name = 'Conta')";

    /** Every column of the rows that exist before the migration, as one text. */
    private static final String ITEMS = """
            SELECT string_agg((to_jsonb(i) - 'matched_payment_id')::text, '|' ORDER BY i.id)
            FROM statement_import_items i
            """;
    private static final String PAYMENTS = """
            SELECT string_agg(to_jsonb(p)::text, '|' ORDER BY p.id)
            FROM credit_card_payments p
            """;

    private static PostgreSQLContainer<?> postgres;

    @BeforeAll
    static void startContainer() {
        postgres = new PostgreSQLContainer<>(DockerImageName.parse("postgres:16.6-alpine"));
        postgres.start();
    }

    @AfterAll
    static void stopContainer() {
        postgres.stop();
    }

    private static Flyway flywayTo(String version) {
        return Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .target(version)
                .load();
    }

    private static Connection connect() throws Exception {
        return DriverManager.getConnection(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
    }

    @Test
    void populatedV20GainsAnEmptyPaymentMatchAndKeepsItsRows() throws Exception {
        flywayTo("20").migrate();

        String items;
        String payments;
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedV20(sql);
            items = scalar(sql, ITEMS);
            payments = scalar(sql, PAYMENTS);
        }

        flywayTo("21").migrate();

        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            assertThat(scalar(sql, ITEMS)).isEqualTo(items);
            assertThat(scalar(sql, PAYMENTS)).isEqualTo(payments);
            assertThat(scalar(sql, "SELECT count(*) FROM statement_import_items"
                    + " WHERE matched_payment_id IS NULL")).isEqualTo("2");
            assertThat(scalar(sql, "SELECT data_type || ' ' || is_nullable"
                    + " FROM information_schema.columns"
                    + " WHERE table_name = 'statement_import_items'"
                    + " AND column_name = 'matched_payment_id'")).isEqualTo("bigint YES");
            // Informational, with no foreign key: an id with no payment is kept.
            assertThat(sql.executeUpdate(
                    "UPDATE statement_import_items SET matched_payment_id = 999999")).isEqualTo(2);
        }
    }

    /** A preview row, an imported row and a recorded invoice payment. */
    private static void seedV20(Statement sql) throws Exception {
        sql.execute("""
                INSERT INTO users (display_name, username, password_hash, status)
                VALUES ('Owner', 'owner@finora.test', 'hash', 'ACTIVE')
                """);
        sql.execute("""
                INSERT INTO accounts (name, type, opening_balance, user_id, currency)
                VALUES ('Conta', 'CHECKING', 1500.45, %s, 'BRL')
                """.formatted(OWNER));
        sql.execute("""
                INSERT INTO credit_cards
                    (user_id, name, brand, credit_limit, closing_day, due_day, currency)
                VALUES (%s, 'Cartão', 'VISA', 5000, 10, 17, 'BRL')
                """.formatted(OWNER));
        sql.execute("""
                INSERT INTO credit_card_invoices
                    (user_id, card_id, reference_month, closing_date, due_date)
                VALUES (%s, (SELECT id FROM credit_cards), '2026-07-01', '2026-07-10',
                        '2026-07-17')
                """.formatted(OWNER));
        sql.execute("""
                INSERT INTO credit_card_payments (user_id, invoice_id, account_id, amount, paid_on)
                VALUES (%s, (SELECT id FROM credit_card_invoices), %s, 400.00, '2026-07-15')
                """.formatted(OWNER, ACCOUNT));
        sql.execute("""
                INSERT INTO statement_import_batches
                    (user_id, account_id, original_filename, format, file_sha256,
                     file_size_bytes, parser_version, fingerprint_version, status,
                     currency_source)
                VALUES (%s, %s, 'extrato.csv', 'CSV', repeat('a', 64), 120, 2, 1,
                        'PARTIALLY_COMPLETED', 'ACCOUNT')
                """.formatted(OWNER, ACCOUNT));
        sql.execute("""
                INSERT INTO statement_import_items
                    (user_id, batch_id, account_id, source_index, status, amount, posted_date,
                     type, description, duplicate_status, duplicate_override,
                     matched_transaction_id, imported_at)
                VALUES (%1$s, (SELECT id FROM statement_import_batches), %2$s, 1, 'READY',
                        400.00, '2026-07-15', 'EXPENSE', 'Pagamento', 'POSSIBLE_DUPLICATE',
                        TRUE, 77, NULL),
                       (%1$s, (SELECT id FROM statement_import_batches), %2$s, 2, 'IMPORTED',
                        12.34, '2026-07-02', 'EXPENSE', 'Padaria', 'UNIQUE', FALSE, NULL, now())
                """.formatted(OWNER, ACCOUNT));
    }

    private static String scalar(Statement sql, String query) throws Exception {
        try (ResultSet row = sql.executeQuery(query)) {
            row.next();
            return row.getString(1);
        }
    }
}
