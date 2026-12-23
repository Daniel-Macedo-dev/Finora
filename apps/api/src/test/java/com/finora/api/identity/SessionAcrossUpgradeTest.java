package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.PostgreSQLContainer;
import tools.jackson.databind.ObjectMapper;

/**
 * Sessions opened before the upgrade, through the real session filter. The
 * binary resource holds the security context attribute exactly as the build
 * before usernames stored it.
 */
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "finora.security.bcrypt-strength=4",
        "finora.recurring.auto-processing.enabled=false",
        "finora.notifications.auto-sync.enabled=false",
        "finora.legacy-claim.token=token-de-sessao-4b7e",
})
class SessionAcrossUpgradeTest {

    private static final String USERNAME = "session.before@finora.test";
    private static final String PASSWORD = "senha-de-teste-123";
    private static final byte[] GARBAGE = "not a serialized object".getBytes(StandardCharsets.UTF_8);

    @TestConfiguration(proxyBeanMethods = false)
    static class Database {

        @Bean
        @ServiceConnection
        PostgreSQLContainer<?> postgresContainer() {
            return UpgradedDatabase.populatedBeforeUsernames(sql -> {
                sql.execute("insert into users (id, display_name, email, password_hash, status) "
                        + "values (1, 'Sessao Anterior', '" + USERNAME
                        + "', 'replaced-by-each-test', 'ACTIVE')");
                sql.execute("select setval(pg_get_serial_sequence('users', 'id'), 1)");
                UpgradedDatabase.insertOwnData(sql, USERNAME, "Conta anterior");
                sql.execute("insert into users (display_name, email, password_hash, status) "
                        + "values ('Dados anteriores do Finora', 'legacy@finora.local', "
                        + "'unclaimable', 'PENDING_LEGACY_CLAIM')");
            });
        }
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private ObjectMapper objectMapper;

    private record Stored(String sessionId, Cookie cookie) {
    }

    @BeforeEach
    void knownPassword() {
        jdbc.update("update users set password_hash = ? where id = 1",
                passwordEncoder.encode(PASSWORD));
    }

    private Stored storedSession(byte[] securityContext) {
        String primaryId = UUID.randomUUID().toString();
        String sessionId = UUID.randomUUID().toString();
        long now = System.currentTimeMillis();
        jdbc.update("""
                insert into spring_session (primary_id, session_id, creation_time,
                    last_access_time, max_inactive_interval, expiry_time, principal_name)
                values (?, ?, ?, ?, 43200, ?, ?)
                """, primaryId, sessionId, now, now, now + 43_200_000L, USERNAME);
        jdbc.update("insert into spring_session_attributes (session_primary_id, attribute_name, "
                        + "attribute_bytes) values (?, 'SPRING_SECURITY_CONTEXT', ?)",
                primaryId, securityContext);
        return new Stored(sessionId, new Cookie("FINORA_SESSION", Base64.getEncoder()
                .encodeToString(sessionId.getBytes(StandardCharsets.UTF_8))));
    }

    private Stored preChangeSession() throws Exception {
        try (InputStream bytes = getClass()
                .getResourceAsStream("/session-pre-change/SPRING_SECURITY_CONTEXT.bin")) {
            return storedSession(bytes.readAllBytes());
        }
    }

    private String principalOf(Stored session) {
        return jdbc.queryForObject("select principal_name from spring_session "
                + "where session_id = ?", String.class, session.sessionId());
    }

    private MvcResult getWith(String path, Cookie cookie) throws Exception {
        return mockMvc.perform(get(path).cookie(cookie)).andReturn();
    }

    private int statusOf(String path, Cookie cookie) throws Exception {
        return getWith(path, cookie).getResponse().getStatus();
    }

    private MvcResult postWith(String path, Map<String, String> body, Cookie... cookie)
            throws Exception {
        var request = post(path)
                .with(UpgradedDatabase.csrf(mockMvc))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body));
        if (cookie.length > 0) {
            request.cookie(cookie);
        }
        return mockMvc.perform(request).andReturn();
    }

    private String recoveryCodeIn(MvcResult result) throws Exception {
        return objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("recoveryCode").asString();
    }

    @Test
    void aSessionSerializedByThePreChangeBuildStillResolvesToTheSameUser() throws Exception {
        Stored session = preChangeSession();

        MvcResult me = getWith("/api/auth/me", session.cookie());
        assertThat(me.getResponse().getStatus()).isEqualTo(200);
        var user = objectMapper.readTree(
                me.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(user.get("id").asLong()).isEqualTo(1);
        assertThat(user.get("username").asString()).isEqualTo(USERNAME);
        assertThat(statusOf("/api/accounts", session.cookie())).isEqualTo(200);
        assertThat(principalOf(session)).isNotNull().isEqualTo(USERNAME);

        // A password change elsewhere finds it by that name and ends it.
        Cookie elsewhere = UpgradedDatabase.cookie(postWith("/api/auth/login",
                Map.of("username", USERNAME, "password", PASSWORD)), "FINORA_SESSION");
        MvcResult changed = postWith("/api/profile/password",
                Map.of("currentPassword", PASSWORD, "newPassword", "senha-trocada-456"),
                elsewhere);
        assertThat(changed.getResponse().getStatus()).isEqualTo(200);
        assertThat(statusOf("/api/auth/me", session.cookie())).isEqualTo(401);
    }

    @Test
    void anUnreadableStoredSessionIsTreatedAsAnonymous() throws Exception {
        Stored broken = storedSession(GARBAGE);

        assertThat(statusOf("/api/auth/csrf", broken.cookie())).isEqualTo(204);
        MvcResult me = getWith("/api/auth/me", broken.cookie());
        assertThat(me.getResponse().getStatus()).isEqualTo(401);
        assertThat(me.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("AUTH_UNAUTHENTICATED");
        assertThat(statusOf("/api/accounts", broken.cookie())).isEqualTo(401);
        // Still indexed by its owner, so ending their sessions still finds it.
        assertThat(principalOf(broken)).isEqualTo(USERNAME);

        MvcResult login = postWith("/api/auth/login",
                Map.of("username", USERNAME, "password", PASSWORD), broken.cookie());
        assertThat(login.getResponse().getStatus()).isEqualTo(200);
        Cookie replacement = UpgradedDatabase.cookie(login, "FINORA_SESSION");
        assertThat(replacement.getValue()).isNotEqualTo(broken.cookie().getValue());
        assertThat(statusOf("/api/auth/me", replacement)).isEqualTo(200);
        assertThat(statusOf("/api/auth/me", broken.cookie())).isEqualTo(401);
    }

    @Test
    void everyPublicRouteAnswersNormallyWithAnUnreadableSession() throws Exception {
        assertThat(statusOf("/api/auth/csrf", storedSession(GARBAGE).cookie())).isEqualTo(204);

        MvcResult registered = postWith("/api/auth/register", Map.of("displayName", "Nova",
                "username", "nova.sessao", "password", PASSWORD), storedSession(GARBAGE).cookie());
        assertThat(registered.getResponse().getStatus()).isEqualTo(201);

        assertThat(postWith("/api/auth/login",
                Map.of("username", "nova.sessao", "password", PASSWORD),
                storedSession(GARBAGE).cookie()).getResponse().getStatus()).isEqualTo(200);

        assertThat(postWith("/api/auth/recover", Map.of("username", "nova.sessao",
                "recoveryCode", recoveryCodeIn(registered), "newPassword", "senha-recuperada-1"),
                storedSession(GARBAGE).cookie()).getResponse().getStatus()).isEqualTo(200);

        assertThat(postWith("/api/auth/claim-legacy", Map.of("token", "token-de-sessao-4b7e",
                "displayName", "Dono", "username", "dono.sessao", "password", PASSWORD),
                storedSession(GARBAGE).cookie()).getResponse().getStatus()).isEqualTo(200);

        // The migrated account gets its first code from its old session, and
        // the recovery ends that session.
        Stored session = preChangeSession();
        MvcResult generated = postWith("/api/profile/recovery-code",
                Map.of("currentPassword", PASSWORD), session.cookie());
        assertThat(generated.getResponse().getStatus()).isEqualTo(200);
        assertThat(postWith("/api/auth/recover", Map.of("username", USERNAME,
                "recoveryCode", recoveryCodeIn(generated), "newPassword", "senha-recuperada-2"),
                storedSession(GARBAGE).cookie()).getResponse().getStatus()).isEqualTo(200);
        assertThat(statusOf("/api/auth/me", session.cookie())).isEqualTo(401);
    }
}
