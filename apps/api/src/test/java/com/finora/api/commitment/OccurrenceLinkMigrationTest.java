package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/** V18 (populated) to V19: rows stay unlinked and triggers touch only linked ones. */
class OccurrenceLinkMigrationTest {

    @Test
    void upgradesPopulatedDatabaseAndReleasesOnlyLinkedRows() throws Exception {
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>(
                DockerImageName.parse("postgres:16.6-alpine"))) {
            postgres.start();
            flyway(postgres, "18");
            try (Connection connection = DriverManager.getConnection(postgres.getJdbcUrl(),
                    postgres.getUsername(), postgres.getPassword());
                    Statement statement = connection.createStatement()) {
                statement.execute("""
                        INSERT INTO users (display_name, email, password_hash, status)
                        VALUES ('Usuária A', 'a@finora.test', 'hash-a', 'ACTIVE')
                        """);
                statement.execute("""
                        INSERT INTO categories (name, type, user_id)
                        VALUES ('Conta de casa', 'EXPENSE', 1)
                        """);
                statement.execute("""
                        INSERT INTO commitments
                            (description, amount, category_id, cadence, due_day, start_date,
                             active, user_id, currency)
                        VALUES ('Internet', 99.90,
                                (SELECT id FROM categories WHERE name = 'Conta de casa'),
                                'MONTHLY', 5, '2026-01-05', TRUE, 1, 'BRL')
                        """);
                statement.execute("""
                        INSERT INTO transactions
                            (type, amount, description, occurred_on, category_id, user_id, currency)
                        VALUES ('EXPENSE', 99.90, 'gerada', '2026-05-05',
                                (SELECT id FROM categories WHERE name = 'Conta de casa'), 1, 'BRL')
                        """);
                statement.execute("""
                        INSERT INTO commitment_occurrences
                            (user_id, commitment_id, scheduled_date, effective_date, status,
                             transaction_id, materialized_at)
                        VALUES (1, 1, '2026-05-05', '2026-05-05', 'MATERIALIZED', 1, now())
                        """);

                // A second bill the app itself posted: its triggers must leave it alone.
                statement.execute("""
                        INSERT INTO credit_cards
                            (user_id, name, brand, credit_limit, closing_day, due_day, currency)
                        VALUES (1, 'Cartão', 'VISA', 500, 10, 17, 'BRL')
                        """);
                statement.execute("""
                        INSERT INTO credit_card_purchases
                            (user_id, card_id, category_id, description, purchase_date,
                             total_amount, installment_count)
                        VALUES (1, 1, (SELECT id FROM categories WHERE name = 'Conta de casa'),
                                'gerada no cartão', '2026-06-05', 99.90, 1)
                        """);
                statement.execute("""
                        INSERT INTO commitment_occurrences
                            (user_id, commitment_id, scheduled_date, effective_date, status,
                             card_purchase_id, materialized_at)
                        VALUES (1, 1, '2026-06-05', '2026-06-05', 'MATERIALIZED', 1, now())
                        """);

                flyway(postgres, "latest");

                try (ResultSet rs = statement.executeQuery(
                        "SELECT linked, transaction_id FROM commitment_occurrences "
                                + "WHERE transaction_id = 1")) {
                    rs.next();
                    assertThat(rs.getBoolean("linked")).isFalse();
                    assertThat(rs.getLong("transaction_id")).isEqualTo(1);
                }
                statement.execute("""
                        INSERT INTO notifications
                            (user_id, source_key, source_event_id, type, severity, event_date,
                             title, resource_type, route, first_seen_at, last_seen_at,
                             revision_changed_at, currency)
                        VALUES (1, 'k', 'e', 'RECURRING_CONFIRM_POSTED', 'INFO', '2026-05-05',
                                't', 'COMMITMENT', '/commitments', now(), now(), now(), 'BRL')
                        """);
                // Not linked: the delete trigger does nothing and the FK still protects it,
                // and cancelling its purchase changes nothing.
                assertThatThrownBy(() -> statement.execute("DELETE FROM transactions WHERE id = 1"))
                        .hasMessageContaining("fk_commitment_occurrences_transaction_owner");
                statement.execute(
                        "UPDATE credit_card_purchases SET status = 'CANCELLED' WHERE id = 1");
                try (ResultSet rs = statement.executeQuery("""
                        SELECT count(*) FROM commitment_occurrences
                        WHERE status = 'MATERIALIZED' AND materialized_at IS NOT NULL
                          AND (transaction_id = 1 OR card_purchase_id = 1)
                        """)) {
                    rs.next();
                    assertThat(rs.getLong(1)).isEqualTo(2);
                }
                statement.execute("UPDATE commitment_occurrences SET linked = TRUE "
                        + "WHERE transaction_id = 1");
                statement.execute("DELETE FROM transactions WHERE id = 1");
                try (ResultSet rs = statement.executeQuery("""
                        SELECT status, linked, transaction_id, materialized_at
                        FROM commitment_occurrences WHERE scheduled_date = '2026-05-05'
                        """)) {
                    rs.next();
                    assertThat(rs.getString("status")).isEqualTo("SCHEDULED");
                    assertThat(rs.getBoolean("linked")).isFalse();
                    assertThat(rs.getObject("transaction_id")).isNull();
                    assertThat(rs.getObject("materialized_at")).isNull();
                }
            }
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
