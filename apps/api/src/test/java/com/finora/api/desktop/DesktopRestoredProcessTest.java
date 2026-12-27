package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.FinoraApiApplication;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * A failed restored start of the real application, in a process of its own: the
 * shell only sees the exit code and the output.
 */
@EnabledOnOs(OS.WINDOWS)
class DesktopRestoredProcessTest {

    @TempDir
    Path temp;

    @Test
    void aFolderWithoutAClusterEndsTheProcessNamingTheStep() throws Exception {
        Path dataDir = temp.resolve("data");

        Result result = runApi(dataDir);

        assertThat(result.exitCode()).isNotZero();
        assertThat(result.reportLines()).singleElement().asString()
                .contains("step 'check the database files'");
        assertThat(dataDir).doesNotExist();
    }

    @Test
    void aFailureAfterTheRestoreStepsIsReportedByNameToo() throws Exception {
        Path dataDir = temp.resolve("data");
        DesktopTestApp.start(dataDir).close();

        Result result;
        try (ServerSocket holder = new ServerSocket(DesktopTestApp.freePortInTestRange(), 0,
                InetAddress.getByName("127.0.0.1"))) {
            result = runApi(dataDir, holder.getLocalPort());
        }

        assertThat(result.exitCode()).isNotZero();
        assertThat(result.reportLines()).singleElement().asString()
                .contains("step 'start the application' (")
                // Class and SQLState close the line: no message of the original error.
                .endsWith(", SQLState none)");
        assertThat(DesktopTestApp.postmasterPidFile(dataDir)).doesNotExist();
    }

    @Test
    void aClusterThatPostgresCannotStartEndsTheProcessNamingTheStep() throws Exception {
        Path dataDir = temp.resolve("data");
        Path pgData = Files.createDirectories(dataDir.resolve("pgdata"));
        // The two files the check looks for, and nothing a server could run on.
        Files.writeString(pgData.resolve("PG_VERSION"), "16\n");
        Files.writeString(pgData.resolve("postgresql.conf"), "");

        Result result = runApi(dataDir);

        assertThat(result.exitCode()).isNotZero();
        assertThat(result.output())
                .contains("step 'start PostgreSQL'")
                .doesNotContain("Tomcat started on port");
    }

    @Test
    void aDuplicatedUsernameEndsTheProcessWithoutPrintingIt() throws Exception {
        Path dataDir = temp.resolve("data");
        DesktopTestApp.start(dataDir).close();
        duplicateUsernameBehindTheUniqueIndex(dataDir, "pessoa.sigilosa");

        Result result = runApi(dataDir);

        assertThat(result.exitCode()).isNotZero();
        assertThat(result.output())
                .contains("step 'rebuild the indexes'")
                .contains("SQLState 23505")
                // The restore work is over, one way or the other, before anyone can connect.
                .doesNotContain("Tomcat started on port")
                .doesNotContainIgnoringCase("pessoa.sigilosa");
        // Already reported by its step: no second report for the application.
        assertThat(result.reportLines()).singleElement().asString()
                .contains("step 'rebuild the indexes'");
        assertThat(DesktopTestApp.postmasterPidFile(dataDir)).doesNotExist();
    }

    // --- helpers ----------------------------------------------------------

    private static void duplicateUsernameBehindTheUniqueIndex(Path dataDir, String username)
            throws Exception {
        String ready = "update pg_index set indisready = %s "
                + "where indexrelid = 'uq_users_username'::regclass";
        String insert = "insert into users (display_name, username, password_hash, status) "
                + "values ('Teste', '" + username + "', 'x', 'ACTIVE')";
        try (EmbeddedPostgres postgres = EmbeddedPostgres.builder()
                        .setDataDirectory(dataDir.resolve("pgdata"))
                        .setCleanDataDirectory(false)
                        .start();
                Connection connection = postgres.getDatabase("postgres", "finora").getConnection();
                Statement statement = connection.createStatement()) {
            statement.execute(ready.formatted("false"));
            statement.execute(insert);
            statement.execute(insert);
            statement.execute(ready.formatted("true"));
        }
    }

    private record Result(int exitCode, String output) {

        /** The error lines written by the restored start itself. */
        List<String> reportLines() {
            return output.lines()
                    .filter(line -> line.contains(" ERROR ")
                            && line.contains("RestoredDatabaseStart "))
                    .toList();
        }
    }

    private Result runApi(Path dataDir) throws Exception {
        return runApi(dataDir, 0);
    }

    private Result runApi(Path dataDir, int port) throws Exception {
        Path output = temp.resolve("api.log");
        ProcessBuilder builder = new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "java.exe").toString(),
                FinoraApiApplication.class.getName(),
                "--spring.profiles.active=desktop")
                .redirectErrorStream(true)
                .redirectOutput(output.toFile());
        Map<String, String> environment = builder.environment();
        environment.keySet().removeIf(name -> {
            String upper = name.toUpperCase(Locale.ROOT);
            return upper.startsWith("FINORA_") || upper.startsWith("SPRING_");
        });
        // The application as shipped: no test classes on the classpath.
        environment.put("CLASSPATH", Arrays.stream(
                        System.getProperty("java.class.path").split(File.pathSeparator))
                .filter(entry -> !entry.endsWith("test-classes"))
                .collect(Collectors.joining(File.pathSeparator)));
        environment.put("FINORA_DESKTOP_RESTORED", "1");
        environment.put("FINORA_DESKTOP_DATA_DIR", dataDir.toString());
        environment.put("FINORA_DESKTOP_PORT", String.valueOf(port));

        Process process = builder.start();
        try {
            // A server that does not come up is only given up on after 90 seconds.
            boolean ended = process.waitFor(180, TimeUnit.SECONDS);
            String text = Files.readString(output, StandardCharsets.ISO_8859_1);
            assertThat(ended).as("the process ends by itself; output: %s", text).isTrue();
            return new Result(process.exitValue(), text);
        } finally {
            stop(process, dataDir);
        }
    }

    /** Nothing is left running, even when the test fails. */
    private static void stop(Process process, Path dataDir)
            throws IOException, InterruptedException {
        process.descendants().forEach(ProcessHandle::destroyForcibly);
        process.destroyForcibly().waitFor(30, TimeUnit.SECONDS);
        if (Files.exists(DesktopTestApp.postmasterPidFile(dataDir))) {
            ProcessHandle.of(DesktopTestApp.postmasterPid(dataDir)).ifPresent(postmaster -> {
                postmaster.descendants().forEach(ProcessHandle::destroyForcibly);
                postmaster.destroyForcibly();
            });
        }
    }
}
