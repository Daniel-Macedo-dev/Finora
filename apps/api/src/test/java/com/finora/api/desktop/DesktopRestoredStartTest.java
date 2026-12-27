package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** A restored start ({@code FINORA_DESKTOP_RESTORED=1}) on the embedded PostgreSQL. */
@EnabledOnOs(OS.WINDOWS)
class DesktopRestoredStartTest {

    private static final String RESTORED = "--FINORA_DESKTOP_RESTORED=1";

    @TempDir
    Path temp;

    @Test
    void aMissingDataFolderFailsAndIsNotCreated() {
        Path dataDir = temp.resolve("missing");

        assertStartFails(dataDir, "check the database files");

        assertThat(dataDir).doesNotExist();
    }

    @Test
    void aFolderWithoutAClusterFailsAndStaysAsItWas() throws Exception {
        Path pgData = Files.createDirectories(temp.resolve("pgdata"));

        assertStartFails(temp, "check the database files");
        assertThat(list(temp)).containsExactly(pgData);
        assertThat(list(pgData)).isEmpty();

        // Half a cluster is no cluster: initdb must not run over it either.
        Path version = Files.writeString(pgData.resolve("PG_VERSION"), "16\n");
        assertStartFails(temp, "check the database files");
        assertThat(list(pgData)).containsExactly(version);
    }

    @Test
    void aClusterWithoutTheRoleFailsAndNoRoleIsCreated() throws Exception {
        onCluster(statement -> statement.execute("create database finora"));

        assertStartFails(temp, "check the role and database");

        onCluster(statement -> assertThat(count(statement,
                "select count(*) from pg_roles where rolname = 'finora'")).isZero());
        assertThat(DesktopTestApp.postmasterPidFile(temp)).doesNotExist();
    }

    @Test
    void aClusterWithoutTheDatabaseFailsAndNoDatabaseIsCreated() throws Exception {
        onCluster(statement -> statement.execute("create role finora login"));

        assertStartFails(temp, "check the role and database");

        onCluster(statement -> assertThat(count(statement,
                "select count(*) from pg_database where datname = 'finora'")).isZero());
        assertThat(DesktopTestApp.postmasterPidFile(temp)).doesNotExist();
    }

    @Test
    void anEmptyDatabaseFailsAndGetsNoSchema() throws Exception {
        onCluster(statement -> {
            statement.execute("create role finora login");
            statement.execute("create database finora owner finora");
        });

        assertStartFails(temp, "check the migration history");

        try (EmbeddedPostgres postgres = openCluster();
                Connection connection = postgres.getDatabase("postgres", "finora").getConnection();
                Statement statement = connection.createStatement()) {
            assertThat(count(statement,
                    "select count(*) from pg_tables where schemaname = 'public'")).isZero();
        }
    }

    @Test
    void aGoodDatabaseWithNoUsersStartsAndAnswersHealthy() throws Exception {
        DesktopTestApp.start(temp).close();

        try (DesktopTestApp restored = DesktopTestApp.start(temp, RESTORED)) {
            assertThat(restored.get("/api/auth/csrf").statusCode()).isEqualTo(204);
        }
    }

    @Test
    void aSessionFromBeforeTheRestoreIsNoLongerValid() throws Exception {
        Map<String, String> session;
        String username;
        try (DesktopTestApp first = DesktopTestApp.start(temp)) {
            username = first.register();
            first.createAccount("Conta Restaurada");
            session = first.cookies();
        }

        try (DesktopTestApp restored = DesktopTestApp.start(temp, RESTORED)) {
            restored.useCookies(session);
            assertThat(restored.get("/api/accounts").statusCode()).isEqualTo(401);

            restored.login(username);
            assertThat(restored.accountNames()).contains("Conta Restaurada");
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "true", " 1"})
    void anyOtherValueStartsAsUsual(String value) throws Exception {
        String argument = "--FINORA_DESKTOP_RESTORED=" + value;
        Map<String, String> session;
        // Creates the cluster, as a first run does.
        try (DesktopTestApp first = DesktopTestApp.start(temp, argument)) {
            first.register();
            session = first.cookies();
        }

        try (DesktopTestApp second = DesktopTestApp.start(temp, argument)) {
            second.useCookies(session);
            assertThat(second.get("/api/accounts").statusCode()).isEqualTo(200);
        }
    }

    // --- helpers ----------------------------------------------------------

    private static void assertStartFails(Path dataDir, String step) {
        assertThatThrownBy(() -> DesktopTestApp.start(dataDir, RESTORED).close())
                .hasStackTraceContaining("Restored database start failed at step '" + step + "'");
    }

    /** A bare server on the data directory: a cluster with nothing of the app's. */
    private EmbeddedPostgres openCluster() throws IOException {
        return EmbeddedPostgres.builder()
                .setDataDirectory(temp.resolve("pgdata"))
                .setCleanDataDirectory(false)
                .start();
    }

    private void onCluster(SqlAction action) throws Exception {
        try (EmbeddedPostgres postgres = openCluster();
                Connection connection = postgres.getPostgresDatabase().getConnection();
                Statement statement = connection.createStatement()) {
            action.run(statement);
        }
    }

    private static long count(Statement statement, String sql) throws SQLException {
        try (ResultSet rs = statement.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getLong(1);
        }
    }

    private static List<Path> list(Path directory) throws IOException {
        try (Stream<Path> entries = Files.list(directory)) {
            return entries.toList();
        }
    }

    private interface SqlAction {
        void run(Statement statement) throws SQLException;
    }
}
