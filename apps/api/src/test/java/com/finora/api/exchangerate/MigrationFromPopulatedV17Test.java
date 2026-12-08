package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.LinkedHashMap;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Real PostgreSQL proof that a populated V17 ledger survives V18.
 *
 * <p>V18 only creates the exchange-rate ledger, so the contract is twofold:
 * nothing that already exists may move (not a row, not a monetary value), and
 * the new table must defend its own invariants in the database, not only in
 * the service that will write to it: positive rate, supported currencies,
 * two different currencies, a known source, an existing owner and at most one
 * quotation per (owner, pair, date).
 */
class MigrationFromPopulatedV17Test {

    private static PostgreSQLContainer<?> postgres;

    private static final String USER_A = "(SELECT id FROM users WHERE email = 'a@finora.test')";
    private static final String USER_B = "(SELECT id FROM users WHERE email = 'b@finora.test')";
    private static final String CATEGORY_A = "(SELECT id FROM categories WHERE name = 'Casa A')";
    private static final String ACCOUNT_A = "(SELECT id FROM accounts WHERE name = 'Conta A')";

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
                .cleanDisabled(false)
                .load();
    }

    /** All tests share one container, so each starts from an empty schema. */
    private static void migrateFreshTo(String version) {
        flywayTo(version).clean();
        flywayTo(version).migrate();
    }

    private static Connection connect() throws Exception {
        return DriverManager.getConnection(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
    }

    @Test
    void populatedV17GainsAnEmptyLedgerWithoutMovingAnyExistingValue() throws Exception {
        migrateFreshTo("17");

        Map<String, BigDecimal> before = new LinkedHashMap<>();
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedV17(sql);
            captureAmounts(sql, before);
        }

        flywayTo("18").migrate();

        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            // The ledger is born empty: no rate is ever invented.
            assertCount(sql, "exchange_rates", 0);

            // Nothing that existed was dropped...
            assertCount(sql, "users", 2);
            assertCount(sql, "accounts", 2);
            assertCount(sql, "transactions", 2);
            assertCount(sql, "credit_cards", 1);
            assertCount(sql, "budgets", 1);
            assertCount(sql, "goals", 1);

            // ...nor relabelled...
            assertThat(scalar(sql, "SELECT currency FROM accounts WHERE name = 'Conta USD'"))
                    .isEqualTo("USD");
            assertThat(scalar(sql, "SELECT currency FROM transactions WHERE description = 'Compra'"))
                    .isEqualTo("USD");
            assertThat(scalar(sql, "SELECT currency FROM goals WHERE name = 'Viagem'"))
                    .isEqualTo("EUR");

            // ...and not one amount moved.
            Map<String, BigDecimal> after = new LinkedHashMap<>();
            captureAmounts(sql, after);
            assertThat(after).isEqualTo(before);
            after.forEach((label, value) ->
                    assertThat(value).as(label).isEqualByComparingTo(before.get(label)));
        }
    }

    @Test
    void ledgerAcceptsAWellFormedRateAndKeepsTenDecimalPlaces() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            insertRate(sql, USER_A, "USD", "BRL", "2026-12-05", "5.4321000000", "MANUAL");
            insertRate(sql, USER_A, "JPY", "BRL", "2026-12-05", "0.0345678901", "CSV_IMPORT");

            assertThat(new BigDecimal(scalar(sql, "SELECT rate FROM exchange_rates"
                    + " WHERE from_currency = 'JPY'"))).isEqualByComparingTo("0.0345678901");
            assertThat(scalar(sql, "SELECT version FROM exchange_rates"
                    + " WHERE from_currency = 'USD'")).isEqualTo("0");
            assertThat(count(sql, "SELECT count(*) FROM exchange_rates"
                    + " WHERE created_at IS NOT NULL AND updated_at IS NOT NULL")).isEqualTo(2);
        }
    }

    @Test
    void databaseRejectsAnUnsupportedCurrencyOnEitherSide() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "BTC", "BRL", "2026-12-05", "5.0", "MANUAL"))
                    .hasMessageContaining("ck_exchange_rates_from_currency");
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "BTC", "2026-12-05", "5.0", "MANUAL"))
                    .hasMessageContaining("ck_exchange_rates_to_currency");
            assertCount(sql, "exchange_rates", 0);
        }
    }

    @Test
    void databaseRejectsAZeroOrNegativeRate() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "BRL", "2026-12-05", "0", "MANUAL"))
                    .hasMessageContaining("ck_exchange_rates_rate_positive");
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "BRL", "2026-12-05", "-5.4321", "MANUAL"))
                    .hasMessageContaining("ck_exchange_rates_rate_positive");
            assertCount(sql, "exchange_rates", 0);
        }
    }

    @Test
    void databaseRejectsAnUnknownSource() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "BRL", "2026-12-05", "5.0", "PROVIDER"))
                    .hasMessageContaining("ck_exchange_rates_source");
            assertCount(sql, "exchange_rates", 0);
        }
    }

    @Test
    void databaseRejectsAPairWithTheSameCurrencyOnBothSides() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "USD", "2026-12-05", "1.0", "MANUAL"))
                    .hasMessageContaining("ck_exchange_rates_distinct_currencies");
            assertCount(sql, "exchange_rates", 0);
        }
    }

    @Test
    void databaseRejectsARateForAUserThatDoesNotExist() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            assertThatThrownBy(() -> insertRate(
                    sql, "999999", "USD", "BRL", "2026-12-05", "5.0", "MANUAL"))
                    .hasMessageContaining("fk_exchange_rates_user");
            assertCount(sql, "exchange_rates", 0);
        }
    }

    @Test
    void uniqueIndexAllowsOneRatePerOwnerPairAndDateOnly() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            seedUsers(sql);
            insertRate(sql, USER_A, "USD", "BRL", "2026-12-05", "5.4321", "MANUAL");

            // The same (owner, from, to, date) is refused, whatever the rate or source.
            assertThatThrownBy(() -> insertRate(
                    sql, USER_A, "USD", "BRL", "2026-12-05", "6.0", "CSV_IMPORT"))
                    .hasMessageContaining("uq_exchange_rates_user_pair_date");

            // Any one of the four key columns changing makes it a different quotation.
            insertRate(sql, USER_A, "USD", "BRL", "2026-12-04", "5.4000", "MANUAL");
            insertRate(sql, USER_A, "BRL", "USD", "2026-12-05", "0.1841", "MANUAL");
            insertRate(sql, USER_A, "USD", "EUR", "2026-12-05", "0.9500", "MANUAL");
            insertRate(sql, USER_B, "USD", "BRL", "2026-12-05", "5.5000", "MANUAL");
            assertCount(sql, "exchange_rates", 5);
        }
    }

    @Test
    void theUniqueIndexIsTheOnlyIndexBesidesThePrimaryKey() throws Exception {
        migrateFreshTo("18");
        try (Connection connection = connect(); Statement sql = connection.createStatement()) {
            // A second index would double the write cost of a 20,000-row import.
            assertThat(count(sql, "SELECT count(*) FROM pg_indexes"
                    + " WHERE tablename = 'exchange_rates'")).isEqualTo(2);
            assertThat(scalar(sql, "SELECT indexdef FROM pg_indexes"
                    + " WHERE tablename = 'exchange_rates'"
                    + " AND indexname = 'uq_exchange_rates_user_pair_date'"))
                    .contains("UNIQUE")
                    .contains("(user_id, from_currency, to_currency, rate_date DESC)");
        }
    }

    private static void insertRate(Statement sql, String owner, String from, String to,
                                   String date, String rate, String source) throws Exception {
        sql.execute("""
                INSERT INTO exchange_rates
                    (user_id, from_currency, to_currency, rate_date, rate, source,
                     created_at, updated_at)
                VALUES (%s, '%s', '%s', '%s', %s, '%s', now(), now())
                """.formatted(owner, from, to, date, rate, source));
    }

    private static void seedUsers(Statement sql) throws Exception {
        sql.execute("""
                INSERT INTO users (display_name, email, password_hash, status)
                VALUES ('Owner A', 'a@finora.test', 'hash', 'ACTIVE'),
                       ('Owner B', 'b@finora.test', 'hash', 'ACTIVE')
                """);
    }

    /**
     * Representative V17 data in every domain the ledger will be read beside.
     * Values are deliberately awkward (trailing cents, whole numbers, a
     * zero-decimal currency) so a stray re-scale would show up as a difference.
     */
    private static void seedV17(Statement sql) throws Exception {
        seedUsers(sql);
        sql.execute("""
                INSERT INTO categories (name, type, user_id)
                VALUES ('Casa A', 'EXPENSE', %s), ('Casa B', 'EXPENSE', %s)
                """.formatted(USER_A, USER_B));
        sql.execute("""
                INSERT INTO accounts (name, type, opening_balance, user_id, currency)
                VALUES ('Conta A', 'CHECKING', 8000.45, %1$s, 'BRL'),
                       ('Conta USD', 'CHECKING', 1234.56, %1$s, 'USD')
                """.formatted(USER_A));
        sql.execute("""
                INSERT INTO transactions
                    (user_id, type, amount, description, occurred_on, category_id,
                     account_id, payment_method, currency)
                VALUES (%1$s, 'EXPENSE', 199.99, 'Compra', '2026-07-01', %2$s,
                        (SELECT id FROM accounts WHERE name = 'Conta USD'), 'PIX', 'USD'),
                       (%1$s, 'INCOME', 5000, 'Salário', '2026-07-05', %2$s, NULL, 'PIX', 'JPY')
                """.formatted(USER_A, CATEGORY_A));
        sql.execute("""
                INSERT INTO credit_cards
                    (user_id, name, brand, credit_limit, closing_day, due_day,
                     default_payment_account_id, currency)
                VALUES (%s, 'Cartão A', 'VISA', 12000.01, 5, 12, %s, 'BRL')
                """.formatted(USER_A, ACCOUNT_A));
        sql.execute("""
                INSERT INTO budgets (month_ref, category_id, limit_amount, user_id)
                VALUES ('2026-07-01', %s, 2500.75, %s)
                """.formatted(CATEGORY_A, USER_A));
        sql.execute("""
                INSERT INTO goals (name, target_amount, current_amount, user_id, currency)
                VALUES ('Viagem', 15000.99, 2500.01, %s, 'EUR')
                """.formatted(USER_A));
    }

    private static void captureAmounts(Statement sql, Map<String, BigDecimal> into)
            throws Exception {
        record Probe(String label, String query) {}
        Probe[] probes = {
            new Probe("accounts.opening_balance.brl",
                    "SELECT opening_balance FROM accounts WHERE name = 'Conta A'"),
            new Probe("accounts.opening_balance.usd",
                    "SELECT opening_balance FROM accounts WHERE name = 'Conta USD'"),
            new Probe("transactions.expense",
                    "SELECT amount FROM transactions WHERE description = 'Compra'"),
            new Probe("transactions.income",
                    "SELECT amount FROM transactions WHERE description = 'Salário'"),
            new Probe("credit_cards.credit_limit",
                    "SELECT credit_limit FROM credit_cards WHERE user_id = " + USER_A),
            new Probe("budgets.limit_amount",
                    "SELECT limit_amount FROM budgets WHERE user_id = " + USER_A),
            new Probe("goals.target_amount",
                    "SELECT target_amount FROM goals WHERE user_id = " + USER_A),
            new Probe("goals.current_amount",
                    "SELECT current_amount FROM goals WHERE user_id = " + USER_A),
        };
        for (Probe probe : probes) {
            try (ResultSet row = sql.executeQuery(probe.query())) {
                row.next();
                into.put(probe.label(), row.getBigDecimal(1));
            }
        }
    }

    private static String scalar(Statement sql, String query) throws Exception {
        try (ResultSet row = sql.executeQuery(query)) {
            row.next();
            return row.getString(1);
        }
    }

    private static int count(Statement sql, String query) throws Exception {
        try (ResultSet row = sql.executeQuery(query)) {
            row.next();
            return row.getInt(1);
        }
    }

    private static void assertCount(Statement sql, String table, int expected) throws Exception {
        assertThat(count(sql, "SELECT count(*) FROM " + table)).as(table).isEqualTo(expected);
    }
}
