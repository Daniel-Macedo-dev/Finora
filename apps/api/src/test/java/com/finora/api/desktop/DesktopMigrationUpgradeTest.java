package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * An installed v1 database must take a v2 migration on the next start without
 * losing the user's data (the desktop auto-update path).
 */
@EnabledOnOs(OS.WINDOWS)
class DesktopMigrationUpgradeTest {

    private static final String EXTRA_LOCATIONS =
            "--spring.flyway.locations=classpath:db/migration,"
                    + "classpath:desktop-extra-migration/db/migration";

    @TempDir
    Path dataDir;

    @Test
    void newMigrationIsAppliedOnTheSecondStartAndDataRemains() throws Exception {
        String username;
        try (DesktopTestApp v1 = DesktopTestApp.start(dataDir)) {
            username = v1.register();
            v1.createAccount("Conta v1");
            assertThat(appliedVersions(v1)).doesNotContain("999");
        }

        try (DesktopTestApp v2 = DesktopTestApp.start(dataDir, EXTRA_LOCATIONS)) {
            assertThat(appliedVersions(v2)).contains("999");
            try (Connection connection = v2.dataSource().getConnection();
                    Statement statement = connection.createStatement();
                    ResultSet rs = statement.executeQuery(
                            "select to_regclass('public.desktop_spike_marker') is not null")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getBoolean(1)).isTrue();
            }
            v2.login(username);
            assertThat(v2.accountNames()).contains("Conta v1");
        }
    }

    private static String appliedVersions(DesktopTestApp app) throws Exception {
        try (Connection connection = app.dataSource().getConnection();
                Statement statement = connection.createStatement();
                ResultSet rs = statement.executeQuery(
                        "select string_agg(version, ',') from flyway_schema_history "
                                + "where success")) {
            assertThat(rs.next()).isTrue();
            return rs.getString(1);
        }
    }
}
