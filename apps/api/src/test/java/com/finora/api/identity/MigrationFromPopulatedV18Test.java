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
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Real PostgreSQL proof that a populated database keyed by e-mail survives the
 * move to usernames: every account gets its old e-mail as username, no other
 * column or owned row changes, and no stored session is lost.
 */
class MigrationFromPopulatedV18Test {

    private static final String DOMAIN = "@finora.test";
    private static final String LONGEST = "a".repeat(255 - DOMAIN.length()) + DOMAIN;
    private static final String LONG = "b".repeat(101 - DOMAIN.length()) + DOMAIN;
    private static final String PLUS = "nome+etiqueta" + DOMAIN;
    private static final String PENDING = "legacy@finora.local";
    /** The old session column holds at most 100 characters. */
    private static final String SESSION_LIMIT = "c".repeat(100 - DOMAIN.length()) + DOMAIN;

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
    void everyAccountGetsItsEmailAsUsernameAndNothingElseChanges() throws Exception {
        assertThat(LONGEST).hasSize(255);
        assertThat(LONG).hasSize(101);
        assertThat(SESSION_LIMIT).hasSize(100);
        flywayTo("18").migrate();

        Map<String, List<String>> before = new LinkedHashMap<>();
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seed(sql);
            snapshot(sql, before);
        }

        flywayTo("latest").migrate();

        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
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
            if (email.length() <= 100) {
                insertSession(sql, n, email);
            }
        }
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

    /** Whole rows of every owned and session table; the old user columns by name. */
    private static void snapshot(Statement sql, Map<String, List<String>> into) throws Exception {
        into.put("users", rows(sql, "select concat_ws('|', id, display_name, email, "
                + "password_hash, status, created_at) from users order by id"));
        List<String> owned = rows(sql, "select table_name from information_schema.columns "
                + "where table_schema = 'public' and column_name = 'user_id' order by table_name");
        assertThat(owned).contains("accounts", "categories", "transactions", "app_settings");
        List<String> tables = new ArrayList<>(owned);
        tables.add("spring_session");
        tables.add("spring_session_attributes");
        for (String table : tables) {
            into.put(table, rows(sql, "select t::text from " + table + " t order by 1"));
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
