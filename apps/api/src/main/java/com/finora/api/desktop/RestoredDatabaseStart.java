package com.finora.api.desktop;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationFailedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.core.env.Environment;

/**
 * The start over data restored from elsewhere, asked for by the shell with
 * {@code FINORA_DESKTOP_RESTORED=1}: prove the database is there, make it fit
 * for this computer, and only then let the application serve.
 *
 * <p>A failure is reported by the name of its step alone. Database errors quote
 * row values, so the original exception is neither logged nor kept as a cause.
 */
final class RestoredDatabaseStart {

    private static final String VARIABLE = "FINORA_DESKTOP_RESTORED";

    private static final Logger log = LoggerFactory.getLogger(RestoredDatabaseStart.class);

    private RestoredDatabaseStart() {
    }

    /** Only the exact value {@code 1} asks for it. */
    static boolean requested(Environment environment) {
        return "1".equals(environment.getProperty(VARIABLE));
    }

    /** Runs in place of the plain migration, before the web server listens. */
    static void run(Flyway flyway) {
        DataSource dataSource = flyway.getConfiguration().getDataSource();
        String history = flyway.getConfiguration().getTable();
        step("check the migration history", () -> requireMigrationHistory(dataSource, history));
        // Text indexes are only valid under the collation that built them.
        step("rebuild the indexes", () -> rebuildIndexes(dataSource));
        step("refresh the collation version", () -> refreshCollationVersion(dataSource));
        step("migrate the schema", flyway::migrate);
        step("discard the sessions", () -> discardSessions(dataSource));
    }

    static void step(String name, Action action) {
        try {
            action.run();
        } catch (Exception e) {
            throw failure(name, e);
        }
    }

    /** Logs the failed step and returns what to throw, deliberately without a cause. */
    static IllegalStateException failure(String step, Throwable error) {
        String message = "Restored database start failed at step '" + step + "'";
        log.error("{} ({}, SQLState {})", message, error.getClass().getSimpleName(),
                sqlState(error));
        return new ReportedFailure(message);
    }

    /**
     * Names the step for whatever stops a restored start outside the steps
     * above: the schema validation, a busy web port, any other bean.
     */
    static final class OtherFailures implements ApplicationListener<ApplicationFailedEvent> {

        @Override
        public void onApplicationEvent(ApplicationFailedEvent event) {
            for (Throwable cause = event.getException(); cause != null; cause = cause.getCause()) {
                if (cause instanceof ReportedFailure) {
                    return; // its step already wrote the line
                }
            }
            failure("start the application", event.getException());
        }
    }

    /** A failure whose line is already in the log. */
    private static final class ReportedFailure extends IllegalStateException {

        private ReportedFailure(String message) {
            super(message);
        }
    }

    private static String sqlState(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && sql.getSQLState() != null) {
                return sql.getSQLState();
            }
        }
        return "none";
    }

    /** A missing table fails the query itself; nothing is ever created here. */
    private static void requireMigrationHistory(DataSource dataSource, String history)
            throws SQLException {
        try (Connection connection = dataSource.getConnection();
                Statement statement = connection.createStatement()) {
            if (!isTrue(statement,
                    "select exists (select 1 from " + history + " where success)")) {
                throw new IllegalStateException("No successful migration");
            }
        }
    }

    private static void rebuildIndexes(DataSource dataSource) throws SQLException {
        try (Connection connection = dataSource.getConnection();
                Statement statement = connection.createStatement()) {
            connection.setAutoCommit(true); // REINDEX DATABASE refuses a transaction
            statement.execute("reindex database "
                    + statement.enquoteIdentifier(connection.getCatalog(), true));
        }
    }

    /** Only where PostgreSQL would warn: a recorded version that is not the current one. */
    private static void refreshCollationVersion(DataSource dataSource) throws SQLException {
        try (Connection connection = dataSource.getConnection();
                Statement statement = connection.createStatement()) {
            connection.setAutoCommit(true);
            if (isTrue(statement, "select datcollversion <> pg_database_collation_actual_version(oid) "
                    + "from pg_database where datname = current_database()")) {
                statement.execute("alter database "
                        + statement.enquoteIdentifier(connection.getCatalog(), true)
                        + " refresh collation version");
            }
        }
    }

    /** Whoever was signed in when the data was copied signs in again. */
    private static void discardSessions(DataSource dataSource) throws SQLException {
        try (Connection connection = dataSource.getConnection();
                Statement statement = connection.createStatement()) {
            connection.setAutoCommit(false);
            statement.executeUpdate("delete from spring_session_attributes");
            statement.executeUpdate("delete from spring_session");
            connection.commit();
        }
    }

    private static boolean isTrue(Statement statement, String query) throws SQLException {
        try (ResultSet rs = statement.executeQuery(query)) {
            return rs.next() && rs.getBoolean(1);
        }
    }

    @FunctionalInterface
    interface Action {
        void run() throws Exception;
    }
}
