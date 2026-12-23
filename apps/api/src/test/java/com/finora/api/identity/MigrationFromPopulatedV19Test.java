package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Real PostgreSQL proof that a populated database keyed by e-mail survives the
 * move to usernames (V20): every account gets its old e-mail as username, no
 * other column or owned row changes, no stored session is lost, and the
 * occurrence links of V19 keep working. It starts from V19, and also from V18,
 * the schema of an installed v0.0.1.
 */
class MigrationFromPopulatedV19Test {

    private static final String DOMAIN = "@finora.test";
    private static final String LONGEST = "a".repeat(255 - DOMAIN.length()) + DOMAIN;
    private static final String LONG = "b".repeat(101 - DOMAIN.length()) + DOMAIN;
    private static final String PLUS = "nome+etiqueta" + DOMAIN;
    private static final String PENDING = "legacy@finora.local";
    /** The old session column holds at most 100 characters. */
    private static final String SESSION_LIMIT = "c".repeat(100 - DOMAIN.length()) + DOMAIN;

    private PostgreSQLContainer<?> postgres;

    @BeforeEach
    void startContainer() {
        postgres = new PostgreSQLContainer<>(DockerImageName.parse("postgres:16.6-alpine"));
        postgres.start();
    }

    @AfterEach
    void stopContainer() {
        postgres.stop();
    }

    private Flyway flywayTo(String version) {
        return Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .target(version)
                .load();
    }

    private Connection connect() throws Exception {
        return DriverManager.getConnection(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
    }

    @Test
    void everyAccountGetsItsEmailAsUsernameAndNothingElseChanges() throws Exception {
        assertThat(LONGEST).hasSize(255);
        assertThat(LONG).hasSize(101);
        assertThat(SESSION_LIMIT).hasSize(100);
        flywayTo("19").migrate();

        Map<String, List<String>> before = new LinkedHashMap<>();
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seed(sql);
            linkOccurrences(sql);
            snapshot(sql, before);
        }

        flywayTo("latest").migrate();

        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            assertUpgraded(sql, before);
            assertLinksStillReleaseTheirOccurrence(sql);
        }
    }

    @Test
    void anInstalledV18DatabaseGoesThroughTheOccurrenceLinkAndThenUsernames() throws Exception {
        flywayTo("18").migrate();

        Map<String, List<String>> before = new LinkedHashMap<>();
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seed(sql);
            snapshot(sql, before);
        }

        flywayTo("19").migrate();
        flywayTo("latest").migrate();

        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            assertUpgraded(sql, before);
            assertThat(rows(sql, "select count(*) from commitment_occurrences where linked"))
                    .containsExactly("0");
            linkOccurrences(sql);
            assertLinksStillReleaseTheirOccurrence(sql);
        }
    }

    private static void assertUpgraded(Statement sql, Map<String, List<String>> before)
            throws Exception {
        Map<String, List<String>> after = new LinkedHashMap<>();
        snapshot(sql, after);
        assertThat(after).isEqualTo(before);

        assertThat(rows(sql, "select count(*) from users")).containsExactly("5");
        assertThat(rows(sql, "select count(*) from users where username = email"))
                .containsExactly("5");
        assertThat(rows(sql, "select count(*) from users where recovery_code_hash is null "
                + "and credentials_version = 0")).containsExactly("5");

        // New accounts have no e-mail; usernames stay unique ignoring case.
        sql.execute("insert into users (display_name, username, password_hash, status) "
                + "values ('Nova', 'nova.conta', 'hash', 'ACTIVE')");
        assertThatThrownBy(() -> sql.execute(
                "insert into users (display_name, username, password_hash, status) "
                        + "values ('Outra', 'NOVA.CONTA', 'hash', 'ACTIVE')"))
                .hasMessageContaining("uq_users_username");

        String longName = "d".repeat(255);
        insertSession(sql, 99, longName);
        assertThat(rows(sql, "select principal_name from spring_session "
                + "where principal_name like 'd%'")).containsExactly(longName);
    }

    /** One bill tied to a typed entry and one tied to a card purchase. */
    private static void linkOccurrences(Statement sql) throws Exception {
        sql.execute("update commitment_occurrences set linked = true "
                + "where scheduled_date in ('2026-07-05', '2026-08-05')");
    }

    private static void assertLinksStillReleaseTheirOccurrence(Statement sql) throws Exception {
        assertThat(rows(sql, "select count(*) from commitment_occurrences where linked"))
                .containsExactly("6");

        // Five typed entries and one card purchase are linked; losing one of each.
        sql.execute("delete from transactions where id = (select transaction_id "
                + "from commitment_occurrences where linked and transaction_id is not null "
                + "order by id limit 1)");
        sql.execute("update credit_card_purchases set status = 'CANCELLED' where id = ("
                + "select card_purchase_id from commitment_occurrences "
                + "where linked and card_purchase_id is not null)");

        assertThat(rows(sql, "select count(*) from commitment_occurrences "
                + "where status = 'SCHEDULED' and not linked and transaction_id is null "
                + "and card_purchase_id is null and materialized_at is null"))
                .containsExactly("2");
        assertThat(rows(sql, "select count(*) from commitment_occurrences where linked"))
                .containsExactly("4");
    }

    private static void seed(Statement sql) throws Exception {
        int n = 0;
        for (String email : List.of(LONGEST, LONG, PLUS, SESSION_LIMIT, PENDING)) {
            n++;
            String status = PENDING.equals(email) ? "PENDING_LEGACY_CLAIM" : "ACTIVE";
            sql.execute("""
                    insert into users (display_name, email, password_hash, status, created_at)
                    values ('Conta %d', '%s', 'hash-%d', '%s', '2026-01-0%d 10:00:00+00')
                    """.formatted(n, email, n, status, n));
            String owner = "(select id from users where email = '" + email + "')";
            sql.execute("insert into categories (name, type, user_id) values ('Casa %d', "
                    .formatted(n) + "'EXPENSE', " + owner + ")");
            sql.execute("insert into accounts (name, type, opening_balance, user_id, currency) "
                    + "values ('Carteira %d', 'CHECKING', %d.45, ".formatted(n, n * 100)
                    + owner + ", 'BRL')");
            sql.execute("insert into app_settings (minimum_cash_buffer, "
                    + "max_installment_commitment_ratio, monthly_opportunity_rate, "
                    + "budget_warning_threshold, user_id) values (%d, .3, .01, .8, ".formatted(n)
                    + owner + ")");
            sql.execute("""
                    insert into transactions (user_id, type, amount, description, occurred_on,
                        category_id, account_id, payment_method, currency)
                    values (%1$s, 'EXPENSE', 19.99, 'Compra %2$d', '2026-07-01',
                        (select id from categories where user_id = %1$s),
                        (select id from accounts where user_id = %1$s), 'PIX', 'BRL')
                    """.formatted(owner, n));
            sql.execute("""
                    insert into commitments (description, amount, category_id, cadence, due_day,
                        start_date, active, user_id, currency)
                    values ('Internet %2$d', 19.99,
                        (select id from categories where user_id = %1$s),
                        'MONTHLY', 5, '2026-01-05', true, %1$s, 'BRL')
                    """.formatted(owner, n));
            sql.execute("""
                    insert into commitment_occurrences (user_id, commitment_id, scheduled_date,
                        effective_date, status, transaction_id, materialized_at)
                    values (%1$s, (select id from commitments where user_id = %1$s),
                        '2026-07-05', '2026-07-05', 'MATERIALIZED',
                        (select id from transactions where user_id = %1$s),
                        '2026-07-05 10:00:00+00')
                    """.formatted(owner));
            if (PLUS.equals(email)) {
                seedCardBill(sql, owner);
            }
            if (email.length() <= 100) {
                insertSession(sql, n, email);
            }
        }
    }

    private static void seedCardBill(Statement sql, String owner) throws Exception {
        sql.execute("""
                insert into credit_cards (user_id, name, brand, credit_limit, closing_day,
                    due_day, currency)
                values (%s, 'Cartao', 'VISA', 500, 10, 17, 'BRL')
                """.formatted(owner));
        sql.execute("""
                insert into credit_card_purchases (user_id, card_id, category_id, description,
                    purchase_date, total_amount, installment_count)
                values (%1$s, (select id from credit_cards where user_id = %1$s),
                    (select id from categories where user_id = %1$s),
                    'Conta no cartao', '2026-08-05', 19.99, 1)
                """.formatted(owner));
        sql.execute("""
                insert into commitment_occurrences (user_id, commitment_id, scheduled_date,
                    effective_date, status, card_purchase_id, materialized_at)
                values (%1$s, (select id from commitments where user_id = %1$s),
                    '2026-08-05', '2026-08-05', 'MATERIALIZED',
                    (select id from credit_card_purchases where user_id = %1$s),
                    '2026-08-05 10:00:00+00')
                """.formatted(owner));
    }

    private static void insertSession(Statement sql, int n, String principal) throws Exception {
        String primaryId = "%08d-0000-0000-0000-000000000000".formatted(n);
        sql.execute("""
                insert into spring_session (primary_id, session_id, creation_time,
                    last_access_time, max_inactive_interval, expiry_time, principal_name)
                values ('%s', '%s', 1750000000000, 1750000000000, 43200, 1999999999999, '%s')
                """.formatted(primaryId, primaryId, principal));
        sql.execute("insert into spring_session_attributes (session_primary_id, attribute_name, "
                + "attribute_bytes) values ('%s', 'PROBE', '\\x0102'::bytea)".formatted(primaryId));
    }

    /**
     * Whole rows of every owned and session table; the old user columns by name.
     * The occurrence link column is left out because V18 does not have it yet.
     */
    private static void snapshot(Statement sql, Map<String, List<String>> into) throws Exception {
        into.put("users", rows(sql, "select concat_ws('|', id, display_name, email, "
                + "password_hash, status, created_at) from users order by id"));
        List<String> owned = rows(sql, "select table_name from information_schema.columns "
                + "where table_schema = 'public' and column_name = 'user_id' order by table_name");
        assertThat(owned).contains("accounts", "categories", "transactions", "app_settings",
                "commitment_occurrences", "credit_card_purchases");
        List<String> tables = new ArrayList<>(owned);
        tables.add("spring_session");
        tables.add("spring_session_attributes");
        for (String table : tables) {
            into.put(table, rows(sql,
                    "select (to_jsonb(t) - 'linked')::text from " + table + " t order by 1"));
        }
    }

    private static List<String> rows(Statement sql, String query) throws Exception {
        List<String> values = new ArrayList<>();
        try (ResultSet result = sql.executeQuery(query)) {
            while (result.next()) {
                values.add(result.getString(1));
            }
        }
        return values;
    }
}
