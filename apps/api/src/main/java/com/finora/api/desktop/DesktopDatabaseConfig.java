package com.finora.api.desktop;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.io.IOException;
import java.nio.file.Files;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.jdbc.DataSourceBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;

/**
 * Embedded PostgreSQL 16 for the {@code desktop} profile.
 *
 * <p>The DataSource depends on the {@link EmbeddedPostgres} bean, so the
 * server is up before Flyway, JPA and Spring Session JDBC ask for a
 * connection, and (reverse order) it is stopped after the pool is closed.
 */
@Configuration(proxyBeanMethods = false)
@Profile("desktop")
@EnableConfigurationProperties(DesktopProperties.class)
class DesktopDatabaseConfig {

    static final String DATABASE = "finora";
    static final String ROLE = "finora";

    private static final Logger log = LoggerFactory.getLogger(DesktopDatabaseConfig.class);
    private static final String LOOPBACK = "127.0.0.1";

    @Bean
    DesktopPaths desktopPaths(DesktopProperties properties) {
        return DesktopPaths.resolve(properties.dataDir(),
                System.getenv("LOCALAPPDATA"), System.getProperty("user.home"));
    }

    /**
     * Starts (or recovers) the cluster in {@code <base>/pgdata}. Closing the
     * bean stops PostgreSQL with {@code pg_ctl stop}; the data directory is
     * kept ({@code cleanDataDirectory=false}).
     */
    @Bean
    EmbeddedPostgres embeddedPostgres(DesktopPaths paths) throws IOException {
        Files.createDirectories(paths.baseDir());
        // A port announced by a previous run is no longer true.
        Files.deleteIfExists(paths.portFile());
        StalePostmasterPid.removeIfStale(paths.pgData());

        EmbeddedPostgres postgres = EmbeddedPostgres.builder()
                .setDataDirectory(paths.pgData())
                .setCleanDataDirectory(false)
                .setPort(0) // any free port
                // Crash recovery after a hard kill can take a while.
                .setPGStartupWait(Duration.ofSeconds(90))
                // Loopback only, and real durability: the library defaults
                // favour test speed (fsync off, synchronous_commit off).
                .setServerConfig("listen_addresses", LOOPBACK)
                .setServerConfig("fsync", "on")
                .setServerConfig("synchronous_commit", "on")
                .setServerConfig("full_page_writes", "on")
                .setServerConfig("max_connections", "50")
                .start();
        try {
            provisionRoleAndDatabase(postgres.getPort());
        } catch (SQLException | RuntimeException e) {
            closeQuietly(postgres);
            throw new IllegalStateException("Cannot provision the embedded database", e);
        }
        log.info("Embedded PostgreSQL ready on {}:{} (data dir {})",
                LOOPBACK, postgres.getPort(), paths.pgData());
        return postgres;
    }

    @Bean
    DataSource dataSource(EmbeddedPostgres postgres) {
        return DataSourceBuilder.create()
                .url(jdbcUrl(postgres.getPort(), DATABASE))
                .username(ROLE)
                .password("")
                .build();
    }

    private static String jdbcUrl(int port, String database) {
        return "jdbc:postgresql://" + LOOPBACK + ":" + port + "/" + database;
    }

    /** Idempotent: creates the {@code finora} role and database on first run only. */
    private static void provisionRoleAndDatabase(int port) throws SQLException {
        try (Connection connection = DriverManager.getConnection(
                        jdbcUrl(port, "postgres"), "postgres", "");
                Statement statement = connection.createStatement()) {
            if (!exists(statement, "select 1 from pg_roles where rolname = '" + ROLE + "'")) {
                statement.execute("create role " + ROLE + " login");
            }
            if (!exists(statement, "select 1 from pg_database where datname = '" + DATABASE + "'")) {
                statement.execute("create database " + DATABASE + " owner " + ROLE
                        + " encoding 'UTF8' template template0");
            }
        }
    }

    private static boolean exists(Statement statement, String sql) throws SQLException {
        try (ResultSet rs = statement.executeQuery(sql)) {
            return rs.next();
        }
    }

    private static void closeQuietly(EmbeddedPostgres postgres) {
        try {
            postgres.close();
        } catch (IOException | RuntimeException e) {
            log.warn("Could not stop the embedded PostgreSQL after a failed start", e);
        }
    }
}
