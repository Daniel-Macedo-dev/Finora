package com.finora.api.desktop;

import com.zaxxer.hikari.HikariDataSource;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.boot.jdbc.DataSourceBuilder;
import org.springframework.context.ApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;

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
    private static final String ROLE_EXISTS =
            "select 1 from pg_roles where rolname = '" + ROLE + "'";
    private static final String DATABASE_EXISTS =
            "select 1 from pg_database where datname = '" + DATABASE + "'";

    private static final Logger log = LoggerFactory.getLogger(DesktopDatabaseConfig.class);
    private static final String LOOPBACK = "127.0.0.1";

    // Footprint of a single-user local server: no replication, no parallel
    // query, a small pool and a small buffer cache.

    /** Buffer cache: the data set of one household is small. */
    static final String SHARED_BUFFERS = "32MB";
    /** Pool maximum plus headroom for superuser and maintenance sessions. */
    static final String MAX_CONNECTIONS = "20";
    /** Background worker slots: nothing here needs more than two. */
    static final String MAX_WORKER_PROCESSES = "2";
    /** Autovacuum workers: one table at a time is enough, a second covers a long run. */
    static final String AUTOVACUUM_MAX_WORKERS = "2";
    /** One local user: five connections is plenty. */
    static final int POOL_MAX_SIZE = 5;
    /** Keep a single idle connection, so idle backends stay at one. */
    static final int POOL_MIN_IDLE = 1;
    static final String POOL_NAME = "finora-desktop";

    /**
     * In a restored start, failures outside the restore steps are reported too.
     * Registered on the context, because a listener bean is not told about a
     * refresh that failed, and by a factory post-processor, which runs before
     * the ordinary beans that could fail.
     */
    @Bean
    static BeanFactoryPostProcessor restoredStartFailureReport(
            ApplicationContext context, Environment environment) {
        return beanFactory -> {
            if (RestoredDatabaseStart.requested(environment)) {
                ((ConfigurableApplicationContext) context)
                        .addApplicationListener(new RestoredDatabaseStart.OtherFailures());
            }
        };
    }

    @Bean
    DesktopPaths desktopPaths(DesktopProperties properties) {
        return DesktopPaths.resolve(properties.dataDir(),
                System.getenv("LOCALAPPDATA"), System.getProperty("user.home"));
    }

    /**
     * Starts (or recovers) the cluster in {@code <base>/pgdata}. Closing the
     * bean stops PostgreSQL with {@code pg_ctl stop}; the data directory is
     * kept ({@code cleanDataDirectory=false}). A restored start creates nothing:
     * cluster, role and database must already be there.
     */
    @Bean
    EmbeddedPostgres embeddedPostgres(DesktopPaths paths, Environment environment)
            throws IOException {
        boolean restored = RestoredDatabaseStart.requested(environment);
        if (restored) {
            // Before anything is created: the builder runs initdb where there is no cluster.
            RestoredDatabaseStart.step("check the database files",
                    () -> requireCluster(paths.pgData()));
        }

        EmbeddedPostgres postgres;
        try {
            postgres = startCluster(paths, restored);
        } catch (IOException | RuntimeException e) {
            if (restored) {
                throw RestoredDatabaseStart.failure("start PostgreSQL", e);
            }
            throw e;
        }
        try {
            if (restored) {
                requireRoleAndDatabase(postgres.getPort());
            } else {
                provisionRoleAndDatabase(postgres.getPort());
            }
        } catch (SQLException | RuntimeException e) {
            closeQuietly(postgres);
            if (restored) {
                throw RestoredDatabaseStart.failure("check the role and database", e);
            }
            throw new IllegalStateException("Cannot provision the embedded database", e);
        }
        log.info("Embedded PostgreSQL ready on {}:{} (data dir {})",
                LOOPBACK, postgres.getPort(), paths.pgData());
        return postgres;
    }

    /** Replaces the plain migration, which stays the default. */
    @Bean
    FlywayMigrationStrategy flywayMigrationStrategy(Environment environment) {
        return RestoredDatabaseStart.requested(environment)
                ? RestoredDatabaseStart::run
                : Flyway::migrate;
    }

    private static EmbeddedPostgres startCluster(DesktopPaths paths, boolean restored)
            throws IOException {
        Files.createDirectories(paths.baseDir());
        // A port announced by a previous run is no longer true.
        Files.deleteIfExists(paths.portFile());
        StalePostmasterPid.removeIfStale(paths.pgData());

        EmbeddedPostgres.Builder builder = EmbeddedPostgres.builder()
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
                .setServerConfig("shared_buffers", SHARED_BUFFERS)
                .setServerConfig("max_connections", MAX_CONNECTIONS)
                .setServerConfig("max_worker_processes", MAX_WORKER_PROCESSES)
                .setServerConfig("max_parallel_workers", "0")
                .setServerConfig("max_parallel_workers_per_gather", "0")
                .setServerConfig("max_logical_replication_workers", "0")
                .setServerConfig("max_wal_senders", "0")
                .setServerConfig("autovacuum_max_workers", AUTOVACUUM_MAX_WORKERS);
        if (restored) {
            // The server log reaches the application's output, and an error
            // there quotes row values (a duplicated username in an index rebuild).
            builder.setServerConfig("log_min_messages", "fatal")
                    .setServerConfig("log_min_error_statement", "panic");
        }
        return builder.start();
    }

    @Bean
    DataSource dataSource(EmbeddedPostgres postgres) {
        // Closed by Spring when the context stops, before the EmbeddedPostgres
        // bean (its dependency) is closed.
        HikariDataSource pool = DataSourceBuilder.create()
                .type(HikariDataSource.class)
                .url(jdbcUrl(postgres.getPort(), DATABASE))
                .username(ROLE)
                .password("")
                .build();
        pool.setPoolName(POOL_NAME);
        pool.setMaximumPoolSize(POOL_MAX_SIZE);
        pool.setMinimumIdle(POOL_MIN_IDLE);
        return pool;
    }

    private static String jdbcUrl(int port, String database) {
        return "jdbc:postgresql://" + LOOPBACK + ":" + port + "/" + database;
    }

    /** Idempotent: creates the {@code finora} role and database on first run only. */
    private static void provisionRoleAndDatabase(int port) throws SQLException {
        try (Connection connection = DriverManager.getConnection(
                        jdbcUrl(port, "postgres"), "postgres", "");
                Statement statement = connection.createStatement()) {
            if (!exists(statement, ROLE_EXISTS)) {
                statement.execute("create role " + ROLE + " login");
            }
            if (!exists(statement, DATABASE_EXISTS)) {
                statement.execute("create database " + DATABASE + " owner " + ROLE
                        + " encoding 'UTF8' template template0");
            }
        }
    }

    /** Restored data brings its own role and database: look, never create. */
    private static void requireRoleAndDatabase(int port) throws SQLException {
        try (Connection connection = DriverManager.getConnection(
                        jdbcUrl(port, "postgres"), "postgres", "");
                Statement statement = connection.createStatement()) {
            if (!exists(statement, ROLE_EXISTS) || !exists(statement, DATABASE_EXISTS)) {
                throw new IllegalStateException("Role or database missing");
            }
        }
    }

    /** The two files without which the embedded builder would run initdb, or fail. */
    private static void requireCluster(Path pgData) {
        if (!Files.isRegularFile(pgData.resolve("PG_VERSION"))
                || !Files.isRegularFile(pgData.resolve("postgresql.conf"))) {
            throw new IllegalStateException("No database cluster");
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
