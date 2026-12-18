package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import com.zaxxer.hikari.HikariDataSource;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * The {@code desktop} profile runs a small PostgreSQL and a small pool: the
 * footprint settings are really applied. Windows only, like its siblings.
 */
@EnabledOnOs(OS.WINDOWS)
class DesktopTuningTest {

    private static final int POOL_MAX = 5;
    private static final int CONCURRENT_QUERIES = 16;

    @TempDir
    Path dataDir;

    @Test
    void appliesTheFootprintSettingsAndKeepsTheClientBackendsWithinThePool() throws Exception {
        try (DesktopTestApp app = DesktopTestApp.start(dataDir)) {
            DataSource dataSource = app.dataSource();

            assertThat(dataSource).isInstanceOf(HikariDataSource.class);
            HikariDataSource pool = (HikariDataSource) dataSource;
            assertThat(pool.getMaximumPoolSize()).isEqualTo(POOL_MAX);
            assertThat(pool.getMinimumIdle()).isEqualTo(1);
            assertThat(pool.getPoolName()).isEqualTo("finora-desktop");

            try (Connection connection = dataSource.getConnection();
                    Statement statement = connection.createStatement()) {
                assertThat(scalar(statement, "show shared_buffers")).isEqualTo("32MB");
                assertThat(scalar(statement, "show max_connections")).isEqualTo("20");
                assertThat(scalar(statement, "show max_worker_processes")).isEqualTo("2");
                assertThat(scalar(statement, "show max_parallel_workers")).isEqualTo("0");
                assertThat(scalar(statement, "show max_parallel_workers_per_gather"))
                        .isEqualTo("0");
                assertThat(scalar(statement, "show max_wal_senders")).isEqualTo("0");
                assertThat(scalar(statement, "show max_logical_replication_workers"))
                        .isEqualTo("0");
                assertThat(scalar(statement, "show autovacuum_max_workers")).isEqualTo("2");
                // Durability is untouched.
                assertThat(scalar(statement, "show fsync")).isEqualTo("on");
                assertThat(scalar(statement, "show synchronous_commit")).isEqualTo("on");
                assertThat(scalar(statement, "show full_page_writes")).isEqualTo("on");
            }

            runConcurrentQueries(dataSource);

            try (Connection connection = dataSource.getConnection();
                    Statement statement = connection.createStatement()) {
                int clientBackends = Integer.parseInt(scalar(statement, """
                        select count(*) from pg_stat_activity
                        where datname = 'finora' and backend_type = 'client backend'
                        """));
                // The pool is the only client; one extra for a connection being
                // replaced while the count runs.
                assertThat(clientBackends).isLessThanOrEqualTo(POOL_MAX + 1);
            }
        }
    }

    private static void runConcurrentQueries(DataSource dataSource) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(CONCURRENT_QUERIES);
        try {
            List<Future<String>> results = new ArrayList<>();
            for (int i = 0; i < CONCURRENT_QUERIES; i++) {
                results.add(executor.submit(() -> {
                    try (Connection connection = dataSource.getConnection();
                            Statement statement = connection.createStatement()) {
                        return scalar(statement, "select pg_sleep(0.2)::text");
                    }
                }));
            }
            for (Future<String> result : results) {
                result.get();
            }
        } finally {
            executor.shutdownNow();
        }
    }

    private static String scalar(Statement statement, String sql) throws Exception {
        try (ResultSet rs = statement.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getString(1);
        }
    }
}
