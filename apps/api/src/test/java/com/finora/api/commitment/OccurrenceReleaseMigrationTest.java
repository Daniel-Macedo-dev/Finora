package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * V20 (populated) to the release rule: no existing row changes, and from then on
 * a released date of an automatic bill waits for the person.
 */
class OccurrenceReleaseMigrationTest {

    @Test
    void upgradesPopulatedDatabaseWithoutChangingRowsAndAppliesTheNewRelease() throws Exception {
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>(
                DockerImageName.parse("postgres:16.6-alpine"))) {
            postgres.start();
            flyway(postgres, "20");
            try (Connection connection = DriverManager.getConnection(postgres.getJdbcUrl(),
                    postgres.getUsername(), postgres.getPassword());
                    Statement statement = connection.createStatement()) {
                populate(statement);
                List<String> before = rows(statement);

                flyway(postgres, "latest");

                assertThat(rows(statement)).hasSize(7).isEqualTo(before);

                // Automatic bill: transaction deleted, purchase cancelled, purchase deleted.
                statement.execute("DELETE FROM transactions WHERE id = 1");
                statement.execute(
                        "UPDATE credit_card_purchases SET status = 'CANCELLED' WHERE id = 1");
                statement.execute("DELETE FROM credit_card_purchases WHERE id = 2");
                for (String date : List.of("2026-01-05", "2026-02-05", "2026-03-05")) {
                    assertThat(released(statement, 1, date)).containsExactly("FAILED",
                            "OCCURRENCE_ENTRY_REMOVED",
                            "O lançamento ligado a esta data foi retirado. "
                                    + "Lance, pule ou ligue outro.",
                            "f", null, null, null);
                }

                // Manual bill: back to pending.
                statement.execute("DELETE FROM transactions WHERE id = 2");
                assertThat(released(statement, 2, "2026-01-05"))
                        .containsExactly("SCHEDULED", null, null, "f", null, null, null);
            }
        }
    }

    /** Bill 1 is automatic, bill 2 manual; linked, posted, failed and released rows. */
    private static void populate(Statement statement) throws SQLException {
        statement.execute("""
                INSERT INTO users (display_name, email, username, password_hash, status)
                VALUES ('Usuária A', 'a@finora.test', 'a@finora.test', 'hash-a', 'ACTIVE')
                """);
        statement.execute("""
                INSERT INTO categories (name, type, user_id)
                VALUES ('Conta de casa', 'EXPENSE', 1)
                """);
        statement.execute("""
                INSERT INTO accounts (name, type, user_id, currency)
                VALUES ('Conta', 'CHECKING', 1, 'BRL')
                """);
        for (String mode : List.of("AUTOMATIC", "MANUAL")) {
            statement.execute("""
                    INSERT INTO commitments
                        (description, amount, category_id, cadence, due_day, start_date,
                         active, user_id, currency, execution_mode, target_kind, account_id)
                    VALUES ('Internet', 99.90,
                            (SELECT id FROM categories WHERE name = 'Conta de casa'),
                            'MONTHLY', 5, '2026-01-05', TRUE, 1, 'BRL', '%s',
                            'ACCOUNT_TRANSACTION', 1)
                    """.formatted(mode));
        }
        for (int i = 0; i < 3; i++) {
            statement.execute("""
                    INSERT INTO transactions
                        (type, amount, description, occurred_on, category_id, user_id, currency)
                    VALUES ('EXPENSE', 99.90, 'paga', '2026-01-05',
                            (SELECT id FROM categories WHERE name = 'Conta de casa'), 1, 'BRL')
                    """);
        }
        statement.execute("""
                INSERT INTO credit_cards
                    (user_id, name, brand, credit_limit, closing_day, due_day, currency)
                VALUES (1, 'Cartão', 'VISA', 500, 10, 17, 'BRL')
                """);
        for (int i = 0; i < 2; i++) {
            statement.execute("""
                    INSERT INTO credit_card_purchases
                        (user_id, card_id, category_id, description, purchase_date,
                         total_amount, installment_count)
                    VALUES (1, 1, (SELECT id FROM categories WHERE name = 'Conta de casa'),
                            'paga no cartão', '2026-02-05', 99.90, 1)
                    """);
        }
        // Linked rows.
        statement.execute("""
                INSERT INTO commitment_occurrences
                    (user_id, commitment_id, scheduled_date, effective_date, status,
                     transaction_id, card_purchase_id, linked, materialized_at)
                VALUES (1, 1, '2026-01-05', '2026-01-05', 'MATERIALIZED', 1, NULL, TRUE, now()),
                       (1, 1, '2026-02-05', '2026-02-05', 'MATERIALIZED', NULL, 1, TRUE, now()),
                       (1, 1, '2026-03-05', '2026-03-05', 'MATERIALIZED', NULL, 2, TRUE, now()),
                       (1, 2, '2026-01-05', '2026-01-05', 'MATERIALIZED', 2, NULL, TRUE, now())
                """);
        // Posted by the app, failed, and released before the update.
        statement.execute("""
                INSERT INTO commitment_occurrences
                    (user_id, commitment_id, scheduled_date, effective_date, status,
                     auto_generated, transaction_id, materialized_at, failure_code,
                     failure_message)
                VALUES (1, 1, '2026-04-05', '2026-04-05', 'MATERIALIZED', TRUE, 3, now(),
                        NULL, NULL),
                       (1, 1, '2026-05-05', '2026-05-05', 'FAILED', FALSE, NULL, NULL,
                        'ACCOUNT_ARCHIVED', 'x'),
                       (1, 1, '2026-06-05', '2026-06-05', 'SCHEDULED', FALSE, NULL, NULL,
                        NULL, NULL)
                """);
    }

    private static List<String> rows(Statement statement) throws SQLException {
        List<String> rows = new ArrayList<>();
        try (ResultSet rs = statement.executeQuery(
                "SELECT row_to_json(o)::text FROM commitment_occurrences o ORDER BY id")) {
            while (rs.next()) {
                rows.add(rs.getString(1));
            }
        }
        return rows;
    }

    private static List<String> released(Statement statement, int bill, String date)
            throws SQLException {
        try (ResultSet rs = statement.executeQuery("""
                SELECT status, failure_code, failure_message, linked, transaction_id,
                       card_purchase_id, materialized_at
                FROM commitment_occurrences
                WHERE commitment_id = %d AND scheduled_date = '%s'
                """.formatted(bill, date))) {
            rs.next();
            List<String> row = new ArrayList<>();
            for (int column = 1; column <= 7; column++) {
                row.add(rs.getString(column));
            }
            return row;
        }
    }

    private static void flyway(PostgreSQLContainer<?> postgres, String target) {
        Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .target(target)
                .load()
                .migrate();
    }
}
