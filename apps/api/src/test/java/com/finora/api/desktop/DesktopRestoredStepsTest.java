package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.callback.Callback;
import org.flywaydb.core.api.callback.Context;
import org.flywaydb.core.api.callback.Event;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The steps of a restored start against a plain PostgreSQL 16. Each test has a
 * database of its own; the container user is a superuser, which is what lets a
 * test damage an index on purpose.
 */
@Testcontainers
@ExtendWith(OutputCaptureExtension.class)
class DesktopRestoredStepsTest {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16.6-alpine"));

    private static final AtomicInteger DATABASES = new AtomicInteger();

    @Test
    void aDamagedUniqueTextIndexFindsItsRowsAgain() throws Exception {
        String database = newDatabase("");
        flyway(database).migrate();
        setIndexReady(database, "uq_users_username", false);
        insertUser(database, "maria.teste");
        setIndexReady(database, "uq_users_username", true);
        assertThat(countThroughIndex(database, "maria.teste")).isZero();

        RestoredDatabaseStart.run(flyway(database));

        assertThat(countThroughIndex(database, "maria.teste")).isEqualTo(1);
    }

    @Test
    void anIndexThatCannotBeRebuiltFailsWithoutCarryingTheValue() throws Exception {
        String database = newDatabase("");
        flyway(database).migrate();
        setIndexReady(database, "uq_users_username", false);
        insertUser(database, "pessoa.sigilosa");
        insertUser(database, "pessoa.sigilosa");
        setIndexReady(database, "uq_users_username", true);

        Throwable failure = catchThrowable(() -> RestoredDatabaseStart.run(flyway(database)));

        assertThat(failure).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("rebuild the indexes")
                .hasNoCause()
                .hasNoSuppressedExceptions();
        StringWriter trace = new StringWriter();
        failure.printStackTrace(new PrintWriter(trace));
        assertThat(trace.toString()).doesNotContainIgnoringCase("pessoa.sigilosa");
    }

    @Test
    void aFailingMigrationNamesTheStepAndPrintsNoValue(CapturedOutput output) throws Exception {
        String database = newDatabase("");
        flyway(database).migrate();

        Throwable failure = catchThrowable(() -> RestoredDatabaseStart.run(
                configuration(database).javaMigrations(new V999__Duplicated_username()).load()));

        assertThat(failure).hasMessageContaining("migrate the schema").hasNoCause();
        assertThat(output.getAll())
                .contains("step 'migrate the schema'")
                .contains("SQLState 23505")
                .doesNotContainIgnoringCase("pessoa.sigilosa");
    }

    @Test
    void theSessionsOfTheRestoredDataAreDiscarded() throws Exception {
        String database = newDatabase("");
        flyway(database).migrate();
        insertSession(database);

        RestoredDatabaseStart.run(flyway(database));

        assertThat(scalar(database, "select count(*) from spring_session")).isEqualTo("0");
        assertThat(scalar(database, "select count(*) from spring_session_attributes"))
                .isEqualTo("0");
    }

    @Test
    void aDatabaseWithoutTheMigrationsTableFailsAndStaysEmpty() throws Exception {
        String database = newDatabase("");

        Throwable failure = catchThrowable(() -> RestoredDatabaseStart.run(flyway(database)));

        assertThat(failure).hasMessageContaining("check the migration history");
        assertThat(scalar(database,
                "select count(*) from pg_tables where schemaname = 'public'")).isEqualTo("0");
    }

    @Test
    void aHistoryWithoutASuccessfulMigrationFailsAndNothingIsTouched() throws Exception {
        String database = newDatabase("");
        flyway(database).migrate();
        insertSession(database);
        execute(database, "update flyway_schema_history set success = false");

        Throwable failure = catchThrowable(() -> RestoredDatabaseStart.run(flyway(database)));

        assertThat(failure).hasMessageContaining("check the migration history");
        assertThat(scalar(database, "select count(*) from spring_session")).isEqualTo("1");
    }

    @Test
    void anOlderSchemaIsMigratedOnlyAfterTheIndexesAreRebuilt() throws Exception {
        String database = newDatabase("");
        configuration(database).target("19").load().migrate();
        execute(database, "insert into users (display_name, email, password_hash, status) "
                + "values ('Teste', 'antigo@finora.test', 'x', 'ACTIVE')");
        String filenode = "select pg_relation_filenode('uq_users_email')";
        String before = scalar(database, filenode);
        AtomicLong seenByMigrate = new AtomicLong();
        Callback probe = new Callback() {
            @Override
            public boolean supports(Event event, Context context) {
                return event == Event.BEFORE_MIGRATE;
            }

            @Override
            public boolean canHandleInTransaction(Event event, Context context) {
                return true;
            }

            @Override
            public void handle(Event event, Context context) {
                try (Statement statement = context.getConnection().createStatement();
                        ResultSet rs = statement.executeQuery(filenode)) {
                    rs.next();
                    seenByMigrate.set(rs.getLong(1));
                } catch (SQLException e) {
                    throw new IllegalStateException(e);
                }
            }

            @Override
            public String getCallbackName() {
                return "filenodeProbe";
            }
        };

        RestoredDatabaseStart.run(configuration(database).callbacks(probe).load());

        assertThat(seenByMigrate.get()).isPositive().isNotEqualTo(Long.parseLong(before));
        assertThat(scalar(database, "select username from users"))
                .isEqualTo("antigo@finora.test");
    }

    @Test
    void aStaleCollationVersionIsRefreshed() throws Exception {
        // ICU: the libc of the alpine image records no collation version.
        String database = newDatabase(
                " template template0 encoding 'UTF8' locale_provider icu icu_locale 'und'");
        flyway(database).migrate();
        execute(database, "update pg_database set datcollversion = '0.1' "
                + "where datname = current_database()");
        String current = "select datcollversion = pg_database_collation_actual_version(oid) "
                + "from pg_database where datname = current_database()";
        assertThat(scalar(database, current)).isEqualTo("f");

        RestoredDatabaseStart.run(flyway(database));

        assertThat(scalar(database, current)).isEqualTo("t");
    }

    // --- helpers ----------------------------------------------------------

    /** A later migration that fails with an error quoting a row value. */
    static final class V999__Duplicated_username extends BaseJavaMigration {

        @Override
        public void migrate(org.flywaydb.core.api.migration.Context context) throws SQLException {
            try (Statement statement = context.getConnection().createStatement()) {
                String insert = "insert into users (display_name, username, password_hash, status) "
                        + "values ('Teste', 'pessoa.sigilosa', 'x', 'ACTIVE')";
                statement.execute(insert);
                statement.execute(insert);
            }
        }
    }

    private static String newDatabase(String options) throws SQLException {
        String name = "restored" + DATABASES.incrementAndGet();
        execute(POSTGRES.getDatabaseName(), "create database " + name + options);
        return name;
    }

    private static String url(String database) {
        return "jdbc:postgresql://" + POSTGRES.getHost() + ":"
                + POSTGRES.getMappedPort(PostgreSQLContainer.POSTGRESQL_PORT) + "/" + database;
    }

    private static org.flywaydb.core.api.configuration.FluentConfiguration configuration(
            String database) {
        return Flyway.configure()
                .dataSource(url(database), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static Flyway flyway(String database) {
        return configuration(database).load();
    }

    private static Connection connect(String database) throws SQLException {
        return DriverManager.getConnection(
                url(database), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static void execute(String database, String sql) throws SQLException {
        try (Connection connection = connect(database);
                Statement statement = connection.createStatement()) {
            statement.execute(sql);
        }
    }

    private static String scalar(String database, String sql) throws SQLException {
        try (Connection connection = connect(database);
                Statement statement = connection.createStatement();
                ResultSet rs = statement.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getString(1);
        }
    }

    /** An index that is not "ready" is skipped by writes, so it falls behind the table. */
    private static void setIndexReady(String database, String index, boolean ready)
            throws SQLException {
        execute(database, "update pg_index set indisready = " + ready
                + " where indexrelid = '" + index + "'::regclass");
    }

    private static void insertUser(String database, String username) throws SQLException {
        execute(database, "insert into users (display_name, username, password_hash, status) "
                + "values ('Teste', '" + username + "', 'x', 'ACTIVE')");
    }

    private static int countThroughIndex(String database, String username) throws SQLException {
        try (Connection connection = connect(database);
                Statement statement = connection.createStatement()) {
            statement.execute("set enable_seqscan = off");
            try (ResultSet rs = statement.executeQuery(
                    "select count(*) from users where lower(username) = '" + username + "'")) {
                assertThat(rs.next()).isTrue();
                return rs.getInt(1);
            }
        }
    }

    private static void insertSession(String database) throws SQLException {
        String id = "00000000-0000-0000-0000-000000000001";
        execute(database, "insert into spring_session (primary_id, session_id, creation_time, "
                + "last_access_time, max_inactive_interval, expiry_time) values ('" + id + "', '"
                + id + "', 0, 0, 3600, 9999999999999)");
        execute(database, "insert into spring_session_attributes (session_primary_id, "
                + "attribute_name, attribute_bytes) values ('" + id + "', 'a', '\\x00')");
    }
}
