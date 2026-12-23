package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * The {@code desktop} profile: a self-contained local API on an embedded
 * PostgreSQL 16. Windows only: only the windows-amd64 binaries are bundled.
 */
@EnabledOnOs(OS.WINDOWS)
class DesktopEmbeddedPostgresTest {

    @TempDir
    Path dataDir;

    @Test
    void startsOnLoopbackWithMigratedEmbeddedDatabaseAndAnnouncesItsPort() throws Exception {
        try (DesktopTestApp app = DesktopTestApp.start(dataDir)) {
            // Health: the lightest public GET (CSRF bootstrap), no actuator.
            HttpResponse<String> health = app.get("/api/auth/csrf");
            assertThat(health.statusCode()).isEqualTo(204);

            // Loopback only.
            assertThat(app.context().getEnvironment().getProperty("server.address"))
                    .isEqualTo("127.0.0.1");

            // Port announced in the file and on stdout.
            assertThat(Files.readString(DesktopTestApp.portFile(dataDir)).trim())
                    .isEqualTo(String.valueOf(app.port()));
            assertThat(app.startupStdout()).contains("FINORA_API_PORT=" + app.port());

            // Flyway ran on the embedded database, which is local and durable.
            try (Connection connection = app.dataSource().getConnection();
                    Statement statement = connection.createStatement()) {
                assertThat(scalar(statement, "select count(*) from flyway_schema_history"))
                        .isNotEqualTo("0");
                assertThat(scalar(statement, "select current_database()")).isEqualTo("finora");
                assertThat(scalar(statement, "select current_user")).isEqualTo("finora");
                assertThat(scalar(statement, "show listen_addresses")).isEqualTo("127.0.0.1");
                assertThat(scalar(statement, "show fsync")).isEqualTo("on");
                assertThat(scalar(statement, "show synchronous_commit")).isEqualTo("on");
                assertThat(scalar(statement, "show server_version")).startsWith("16.");
                // Spring Session JDBC store is usable.
                assertThat(scalar(statement, "select count(*) from spring_session"))
                        .isNotNull();
            }
        }
    }

    @Test
    void stopsCleanlyAndKeepsDataAcrossRestart() throws Exception {
        String username;
        long postmasterPid;
        try (DesktopTestApp app = DesktopTestApp.start(dataDir)) {
            username = app.register();
            app.createAccount("Conta Desktop");
            assertThat(app.accountNames()).contains("Conta Desktop");
            postmasterPid = DesktopTestApp.postmasterPid(dataDir);
            assertThat(ProcessHandle.of(postmasterPid)).isPresent();
        }

        // Context closed: port file removed, PostgreSQL stopped gracefully.
        assertThat(DesktopTestApp.portFile(dataDir)).doesNotExist();
        awaitGone(postmasterPid);
        assertThat(DesktopTestApp.postmasterPidFile(dataDir)).doesNotExist();

        try (DesktopTestApp app = DesktopTestApp.start(dataDir)) {
            app.login(username);
            assertThat(app.accountNames()).contains("Conta Desktop");
        }
    }

    @Test
    void recoversAfterPostgresIsHardKilled() throws Exception {
        String username;
        try (DesktopTestApp first = DesktopTestApp.start(dataDir)) {
            username = first.register();
            first.createAccount("Conta Sobrevivente");
            long postmasterPid = DesktopTestApp.postmasterPid(dataDir);
            ProcessHandle postmaster = ProcessHandle.of(postmasterPid).orElseThrow();
            List<ProcessHandle> children = postmaster.descendants().toList();
            children.forEach(ProcessHandle::destroyForcibly);
            postmaster.destroyForcibly();
            awaitGone(postmasterPid);
        }
        // The crash left the lock file behind.
        assertThat(DesktopTestApp.postmasterPidFile(dataDir)).exists();

        try (DesktopTestApp second = DesktopTestApp.start(dataDir)) {
            second.login(username);
            assertThat(second.accountNames()).contains("Conta Sobrevivente");
        }
    }

    @Test
    void recoversFromStalePostmasterPidOfADeadProcess() throws Exception {
        String username;
        try (DesktopTestApp first = DesktopTestApp.start(dataDir)) {
            username = first.register();
            first.createAccount("Conta Pid Morto");
        }
        Process finished = new ProcessBuilder("cmd", "/c", "exit", "0").start();
        finished.waitFor();
        writeStalePidFile(finished.pid());

        try (DesktopTestApp second = DesktopTestApp.start(dataDir)) {
            second.login(username);
            assertThat(second.accountNames()).contains("Conta Pid Morto");
        }
    }

    @Test
    void recoversWhenTheStalePidWasReusedByAnUnrelatedLiveProcess() throws Exception {
        String username;
        try (DesktopTestApp first = DesktopTestApp.start(dataDir)) {
            username = first.register();
            first.createAccount("Conta Pid Reusado");
        }
        Process unrelated = new ProcessBuilder("ping", "-n", "120", "127.0.0.1")
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .start();
        try {
            writeStalePidFile(unrelated.pid());

            try (DesktopTestApp second = DesktopTestApp.start(dataDir)) {
                second.login(username);
                assertThat(second.accountNames()).contains("Conta Pid Reusado");
            }
            // The unrelated process was never touched.
            assertThat(unrelated.isAlive()).isTrue();
        } finally {
            unrelated.destroyForcibly();
        }
    }

    // --- helpers ----------------------------------------------------------

    private void writeStalePidFile(long pid) throws Exception {
        Path pgData = dataDir.resolve("pgdata");
        Files.writeString(DesktopTestApp.postmasterPidFile(dataDir), String.join("\n",
                String.valueOf(pid),
                pgData.toString(),
                String.valueOf(System.currentTimeMillis() / 1000),
                "5432",
                "",
                "127.0.0.1",
                "  5432001      0",
                "ready",
                ""));
    }

    private static String scalar(Statement statement, String sql) throws Exception {
        try (ResultSet rs = statement.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getString(1);
        }
    }

    private static void awaitGone(long pid) throws Exception {
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (System.nanoTime() < deadline) {
            Optional<ProcessHandle> handle = ProcessHandle.of(pid);
            if (handle.isEmpty() || !handle.get().isAlive()) {
                return;
            }
            Thread.sleep(100);
        }
        throw new AssertionError("process " + pid + " is still running");
    }
}
