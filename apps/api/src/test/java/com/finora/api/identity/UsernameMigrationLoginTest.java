package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.containers.PostgreSQLContainer;
import tools.jackson.databind.ObjectMapper;

/**
 * Accounts created when the login was an e-mail keep signing in by typing that
 * same text, whatever its length, and keep their data.
 */
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "finora.security.bcrypt-strength=4",
        "finora.recurring.auto-processing.enabled=false",
        "finora.notifications.auto-sync.enabled=false",
})
class UsernameMigrationLoginTest {

    private static final String DOMAIN = "@finora.test";
    private static final String PASSWORD = "senha-antiga-123";
    private static final String SHORT = "pessoa@finora.test";
    private static final String LONG = "b".repeat(101 - DOMAIN.length()) + DOMAIN;
    private static final String LONGEST = "a".repeat(255 - DOMAIN.length()) + DOMAIN;
    private static final String PLUS = "nome+etiqueta" + DOMAIN;
    private static final String CHANGING = "troca.senha" + DOMAIN;

    @TestConfiguration(proxyBeanMethods = false)
    static class Database {

        @Bean
        @ServiceConnection
        PostgreSQLContainer<?> postgresContainer() {
            String hash = new BCryptPasswordEncoder(4).encode(PASSWORD);
            return UpgradedDatabase.populatedBeforeUsernames(sql -> {
                for (String email : List.of(SHORT, LONG, LONGEST, PLUS, CHANGING)) {
                    sql.execute("insert into users (display_name, email, password_hash, status) "
                            + "values ('Antiga', '" + email + "', '" + hash + "', 'ACTIVE')");
                    UpgradedDatabase.insertOwnData(sql, email, accountOf(email));
                }
            });
        }
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ObjectMapper objectMapper;

    static List<String> migratedEmails() {
        return List.of(SHORT, LONG, LONGEST, PLUS);
    }

    private static String accountOf(String email) {
        return "Conta " + email.substring(0, 4) + " " + email.length();
    }

    private ResultActions postJson(String path, Map<String, String> body, Cookie... session)
            throws Exception {
        var request = post(path)
                .with(UpgradedDatabase.csrf(mockMvc))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body));
        if (session.length > 0) {
            request.cookie(session);
        }
        return mockMvc.perform(request);
    }

    private Cookie signIn(String typed, String password) throws Exception {
        MvcResult result = postJson("/api/auth/login",
                Map.of("username", typed, "password", password))
                .andExpect(status().isOk())
                .andReturn();
        return UpgradedDatabase.cookie(result, "FINORA_SESSION");
    }

    @ParameterizedTest
    @MethodSource("migratedEmails")
    void theOldEmailTextAndPasswordStillSignInAndShowOwnData(String email) throws Exception {
        // Any letter case, surrounding spaces ignored (they never count to the 255).
        String typed = "  " + email.toUpperCase() + " ";

        Cookie session = signIn(typed, PASSWORD);

        mockMvc.perform(get("/api/auth/me").cookie(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value(email))
                .andExpect(jsonPath("$.hasRecoveryCode").value(false))
                .andExpect(jsonPath("$.email").doesNotExist());
        mockMvc.perform(get("/api/accounts").cookie(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].name").value(accountOf(email)));
        assertThat(jdbc.queryForObject(
                "select count(*) from spring_session where principal_name = ?",
                Integer.class, email)).isPositive();
        assertThat(jdbc.queryForObject(
                "select email from users where username = ?", String.class, email))
                .isEqualTo(email);
    }

    @Test
    void aMigratedUserChangingThePasswordEndsTheirOtherSession() throws Exception {
        Cookie current = signIn(CHANGING, PASSWORD);
        Cookie other = signIn(CHANGING, PASSWORD);

        postJson("/api/profile/password",
                Map.of("currentPassword", PASSWORD, "newPassword", "senha-nova-456"), current)
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/auth/me").cookie(other)).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/auth/me").cookie(current)).andExpect(status().isOk());
        signIn(CHANGING, "senha-nova-456");
    }
}
