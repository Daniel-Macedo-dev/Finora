package com.finora.api.identity;

import com.finora.api.FinoraApiApplication;
import jakarta.servlet.http.Cookie;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Shared pieces of the upgrade tests: a database that was populated before the
 * username migration (the application migrates it when it starts) and the
 * real CSRF and session cookies.
 */
final class UpgradedDatabase {

    private UpgradedDatabase() {
    }

    interface Seed {
        void insert(Statement sql) throws Exception;
    }

    static PostgreSQLContainer<?> populatedBeforeUsernames(Seed seed) {
        PostgreSQLContainer<?> postgres =
                new PostgreSQLContainer<>(DockerImageName.parse("postgres:16.6-alpine"));
        postgres.start();
        Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .target("18")
                .load()
                .migrate();
        try (Connection connection = DriverManager.getConnection(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
                Statement sql = connection.createStatement()) {
            seed.insert(sql);
        } catch (Exception ex) {
            throw new IllegalStateException("could not seed the previous schema", ex);
        }
        return postgres;
    }

    /** Settings and one account per user, so their own data can be told apart. */
    static void insertOwnData(Statement sql, String email, String accountName) throws Exception {
        String owner = "(select id from users where email = '" + email + "')";
        sql.execute("insert into app_settings (minimum_cash_buffer, "
                + "max_installment_commitment_ratio, monthly_opportunity_rate, "
                + "budget_warning_threshold, user_id) values (0, .3, .01, .8, " + owner + ")");
        sql.execute("insert into accounts (name, type, opening_balance, user_id, currency) "
                + "values ('" + accountName + "', 'CHECKING', 10, " + owner + ", 'BRL')");
    }

    /** The genuine cookie + header double submit, from the public bootstrap. */
    static RequestPostProcessor csrf(MockMvc mockMvc) throws Exception {
        MvcResult bootstrap = mockMvc.perform(MockMvcRequestBuilders.get("/api/auth/csrf"))
                .andReturn();
        Cookie xsrf = cookie(bootstrap, "XSRF-TOKEN");
        return request -> {
            Cookie[] existing = request.getCookies();
            Cookie[] merged = existing == null
                    ? new Cookie[1]
                    : java.util.Arrays.copyOf(existing, existing.length + 1);
            merged[merged.length - 1] = xsrf;
            request.setCookies(merged);
            request.addHeader("X-XSRF-TOKEN", xsrf.getValue());
            return request;
        };
    }

    static Cookie cookie(MvcResult result, String name) {
        for (String header : result.getResponse().getHeaders("Set-Cookie")) {
            if (header.startsWith(name + "=")) {
                String pair = header.split(";", 2)[0];
                return new Cookie(name, pair.substring(name.length() + 1));
            }
        }
        throw new IllegalStateException("no " + name + " cookie in "
                + result.getResponse().getHeaders("Set-Cookie") + " from "
                + FinoraApiApplication.class.getSimpleName());
    }
}
