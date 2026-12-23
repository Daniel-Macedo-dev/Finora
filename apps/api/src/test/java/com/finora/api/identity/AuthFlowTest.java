package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.settings.SettingsRepository;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

class AuthFlowTest extends AbstractIntegrationTest {

    private static final String USERNAME_RULE =
            "O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, ponto, "
                    + "hífen ou sublinhado.";

    @Autowired
    private SettingsRepository settingsRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @MockitoSpyBean
    private PasswordEncoder passwordEncoder;

    private ResultActions postJson(String path, Map<String, ?> body) throws Exception {
        return mockMvc.perform(post(path)
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    }

    private ResultActions register(String username, String password) throws Exception {
        return postJson("/api/auth/register", Map.of(
                "displayName", "Pessoa", "username", username, "password", password));
    }

    private ResultActions login(String username, String password) throws Exception {
        return postJson("/api/auth/login", Map.of("username", username, "password", password));
    }

    private ResultActions changePassword(Cookie session, String current, String next)
            throws Exception {
        return mockMvc.perform(post("/api/profile/password")
                .cookie(session).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(
                        Map.of("currentPassword", current, "newPassword", next))));
    }

    private JsonNode body(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private int userCount() {
        return jdbcTemplate.queryForObject("select count(*) from users", Integer.class);
    }

    /* ---------- registration ---------- */

    @Test
    void registrationCreatesUserWithDefaultsAndAuthenticatedSession() throws Exception {
        TestUser user = registerUser("Fulana de Tal");

        // Authenticated session established by registration.
        mockMvc.perform(get("/api/auth/me").cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value("Fulana de Tal"))
                .andExpect(jsonPath("$.username").value(user.username()))
                .andExpect(jsonPath("$.hasRecoveryCode").value(true))
                .andExpect(jsonPath("$.recoveryCode").doesNotExist())
                .andExpect(jsonPath("$.email").doesNotExist())
                .andExpect(jsonPath("$.passwordHash").doesNotExist());

        // Per-user default categories and settings created atomically.
        assertThat(categoryRepository.findAllByUserIdOrderByTypeAscNameAsc(user.id()))
                .hasSize(DefaultCategoryCatalog.DEFAULTS.size());
        assertThat(settingsRepository.findByUserId(user.id())).isPresent();

        // Password is stored as an adaptive one-way hash, never plaintext.
        User entity = userRepository.findById(user.id()).orElseThrow();
        assertThat(entity.getPasswordHash()).startsWith("$2").doesNotContain(user.password());
    }

    @Test
    void registrationWithUsernameAndNoEmailCreatesUserAndSession() throws Exception {
        MvcResult result = postJson("/api/auth/register", Map.of(
                "displayName", "Sem Correio",
                "username", "sem.correio",
                "password", "senha-segura-1",
                "email", "ignorado@finora.test"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").isNumber())
                .andExpect(jsonPath("$.displayName").value("Sem Correio"))
                .andExpect(jsonPath("$.username").value("sem.correio"))
                .andExpect(jsonPath("$.hasRecoveryCode").value(true))
                .andExpect(jsonPath("$.createdAt").isNotEmpty())
                .andExpect(jsonPath("$.recoveryCode").isString())
                .andExpect(jsonPath("$.email").doesNotExist())
                .andReturn();

        mockMvc.perform(get("/api/auth/me").cookie(sessionCookieFrom(result)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("sem.correio"))
                .andExpect(jsonPath("$.recoveryCode").doesNotExist());
        assertThat(jdbcTemplate.queryForObject(
                "select email from users where username = ?", String.class, "sem.correio"))
                .isNull();

        int users = userCount();
        postJson("/api/auth/register", Map.of(
                "displayName", "Cliente Antigo",
                "email", "antigo@finora.test",
                "password", "senha-segura-1"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors.length()").value(1))
                .andExpect(jsonPath("$.errors[0].field").value("username"))
                .andExpect(jsonPath("$.errors[0].message").value(USERNAME_RULE));
        assertThat(userCount()).isEqualTo(users);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "", "   ", "ab", "abcdefghijklmnopqrstuvwxyz0123456", "ana@x", "joão", "ana silva"})
    void registrationRejectsUsernameOutsideTheRule(String username) throws Exception {
        int users = userCount();

        register(username, "senha-segura-1")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Dados inválidos"))
                .andExpect(jsonPath("$.errors.length()").value(1))
                .andExpect(jsonPath("$.errors[0].field").value("username"))
                .andExpect(jsonPath("$.errors[0].message").value(USERNAME_RULE));

        assertThat(userCount()).isEqualTo(users);
    }

    @Test
    void registrationNormalizesUsernameAndRejectsCaseVariantDuplicates() throws Exception {
        register("  Ana.Silva ", "senha-segura-1")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.username").value("ana.silva"));

        register("ANA.SILVA", "outra-senha-1")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("USERNAME_ALREADY_TAKEN"))
                .andExpect(jsonPath("$.detail").value("Este usuário já existe."))
                .andExpect(jsonPath("$.title").value("Regra de negócio violada"))
                .andExpect(jsonPath("$.type").value("https://finora.app/errors/business-rule"));

        assertThat(jdbcTemplate.queryForObject(
                "select count(*) from users where lower(username) = 'ana.silva'", Integer.class))
                .isEqualTo(1);
    }

    @Test
    void registrationRejectsShortPassword() throws Exception {
        for (int length : new int[] {7, 73}) {
            register("limite" + length, "a".repeat(length))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.errors[0].field").value("password"));
        }
        for (int length : new int[] {8, 72}) {
            register("limite" + length, "a".repeat(length)).andExpect(status().isCreated());
        }
    }

    /* ---------- login / logout ---------- */

    @Test
    void loginWithValidCredentialsEstablishesSession() throws Exception {
        TestUser user = registerUser();

        MvcResult login = mockMvc.perform(post("/api/auth/login")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", user.username().toUpperCase(),
                                "password", user.password()))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value(user.username()))
                .andExpect(jsonPath("$.hasRecoveryCode").value(true))
                .andExpect(jsonPath("$.recoveryCode").doesNotExist())
                .andExpect(jsonPath("$.email").doesNotExist())
                .andReturn();

        Cookie session = sessionCookieFrom(login);
        assertThat(session.getValue()).isNotEqualTo(user.session().getValue());
        mockMvc.perform(get("/api/auth/me").cookie(session))
                .andExpect(status().isOk());
    }

    /** Wrong password, unknown, disabled and pending accounts, in this order. */
    private List<String[]> failingLogins() throws Exception {
        TestUser user = registerUser();
        TestUser disabled = registerUser();
        // Through the entity: the test transaction still holds it in memory.
        User account = userRepository.findById(disabled.id()).orElseThrow();
        account.setStatus(UserStatus.DISABLED);
        userRepository.saveAndFlush(account);
        userRepository.saveAndFlush(new User("Dados anteriores do Finora",
                "legacy@finora.local", "unclaimable", UserStatus.PENDING_LEGACY_CLAIM));
        return List.of(
                new String[] {user.username(), "senha-errada-1"},
                new String[] {"ninguem.aqui", "qualquer-senha-1"},
                new String[] {disabled.username(), disabled.password()},
                new String[] {"legacy@finora.local", "unclaimable"});
    }

    @Test
    void loginFailuresAreByteIdenticalForWrongPasswordUnknownDisabledAndPending()
            throws Exception {
        List<String> bodies = new ArrayList<>();
        for (String[] attempt : failingLogins()) {
            bodies.add(login(attempt[0], attempt[1])
                    .andExpect(status().isUnauthorized())
                    .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"))
                    .andExpect(jsonPath("$.detail").value("Usuário ou senha inválidos."))
                    .andExpect(jsonPath("$.title").value("Falha de autenticação"))
                    .andExpect(jsonPath("$.type")
                            .value("https://finora.app/errors/invalid-credentials"))
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
        }

        // No user-existence disclosure: byte-identical bodies.
        assertThat(bodies).hasSize(4).containsOnly(bodies.get(0));
    }

    @Test
    void loginDoesExactlyOneBcryptComparisonInEveryFailingCase() throws Exception {
        List<String[]> attempts = failingLogins();
        Map<String, String> comparedAgainst = new LinkedHashMap<>();

        for (String[] attempt : attempts) {
            clearInvocations(passwordEncoder);
            login(attempt[0], attempt[1]).andExpect(status().isUnauthorized());

            ArgumentCaptor<String> hash = ArgumentCaptor.forClass(String.class);
            verify(passwordEncoder).matches(any(), hash.capture());
            // The dummy hash is computed once, never per request.
            verify(passwordEncoder, never()).encode(anyString());
            comparedAgainst.put(attempt[0], hash.getValue());
        }

        assertThat(comparedAgainst.values())
                .allSatisfy(hash -> assertThat(hash).matches("^\\$2[aby]\\$04\\$.{53}$"));
        String wrongPasswordUser = attempts.get(0)[0];
        assertThat(comparedAgainst.get(wrongPasswordUser)).isEqualTo(jdbcTemplate.queryForObject(
                "select password_hash from users where username = ?",
                String.class, wrongPasswordUser));
        assertThat(comparedAgainst.get("ninguem.aqui"))
                .isEqualTo(comparedAgainst.get(attempts.get(2)[0]))
                .isEqualTo(comparedAgainst.get("legacy@finora.local"));
    }

    /** Text the database cannot even hold names no account: still the generic 401. */
    @Test
    void aUsernameWithANulCharacterIsJustAnUnknownUsername() throws Exception {
        login("ana\u0000silva", "senha-errada-1")
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
        postJson("/api/auth/recover", Map.of("username", "ana\u0000silva",
                "recoveryCode", "00000-00000-00000-00000", "newPassword", "senha-recuperada-1"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_RECOVERY_INVALID"));
    }

    @Test
    void logoutInvalidatesTheSessionForLaterRequests() throws Exception {
        TestUser user = registerUser();

        mockMvc.perform(post("/api/auth/logout").cookie(user.session()).with(csrf()))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/auth/me").cookie(user.session()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_UNAUTHENTICATED"));
    }

    /* ---------- CSRF ---------- */

    @Test
    void unsafeRequestWithoutCsrfTokenIsRejected() throws Exception {
        TestUser user = registerUser();
        mockMvc.perform(post("/api/goals")
                        .cookie(user.session())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Meta", "targetAmount": 100.00}
                                """))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_INVALID"));
    }

    /** CookieCsrfTokenRepository writes via Set-Cookie header, not addCookie(). */
    private Cookie xsrfCookieFrom(MvcResult result) {
        for (String header : result.getResponse().getHeaders("Set-Cookie")) {
            if (header.startsWith("XSRF-TOKEN=")) {
                String pair = header.split(";", 2)[0];
                int eq = pair.indexOf('=');
                return new Cookie(pair.substring(0, eq), pair.substring(eq + 1));
            }
        }
        throw new IllegalStateException("resposta não emitiu o cookie XSRF-TOKEN; status="
                + result.getResponse().getStatus()
                + " headers=" + result.getResponse().getHeaderNames()
                + " setCookies=" + result.getResponse().getHeaders("Set-Cookie"));
    }

    @Test
    void csrfBootstrapIssuesTokenCookieUsableAsHeader() throws Exception {
        // Real double-submit lifecycle without the csrf() test post-processor.
        MvcResult bootstrap = mockMvc.perform(get("/api/auth/csrf"))
                .andExpect(status().isNoContent())
                .andReturn();
        Cookie xsrf = xsrfCookieFrom(bootstrap);
        assertThat(xsrf).isNotNull();

        mockMvc.perform(post("/api/auth/register")
                        .cookie(xsrf)
                        .header("X-XSRF-TOKEN", xsrf.getValue())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"displayName": "Via Cookie", "username": "via.cookie",
                                 "password": "senha-segura-1"}
                                """))
                .andExpect(status().isCreated());
    }

    @Test
    void invalidCsrfHeaderIsRejected() throws Exception {
        MvcResult bootstrap = mockMvc.perform(get("/api/auth/csrf")).andReturn();
        Cookie xsrf = xsrfCookieFrom(bootstrap);
        assertThat(xsrf).isNotNull();

        mockMvc.perform(post("/api/auth/register")
                        .cookie(xsrf)
                        .header("X-XSRF-TOKEN", "token-forjado")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"displayName": "X", "username": "xis.forjado",
                                 "password": "senha-segura-1"}
                                """))
                .andExpect(status().isForbidden());
    }

    /* ---------- profile / password ---------- */

    @Test
    void updatesDisplayName() throws Exception {
        TestUser user = registerUser();
        mockMvc.perform(put("/api/profile")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"displayName": "Novo Nome"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value("Novo Nome"))
                .andExpect(jsonPath("$.username").value(user.username()))
                .andExpect(jsonPath("$.hasRecoveryCode").value(true))
                .andExpect(jsonPath("$.recoveryCode").doesNotExist())
                .andExpect(jsonPath("$.email").doesNotExist());
    }

    @Test
    void changesPasswordAndInvalidatesOldCredential() throws Exception {
        TestUser user = registerUser();

        changePassword(user.session(), user.password(), "senha-nova-9")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value(user.username()))
                .andExpect(jsonPath("$.recoveryCode").doesNotExist())
                .andExpect(jsonPath("$.email").doesNotExist());

        // Old password no longer authenticates; the new one does.
        login(user.username(), user.password()).andExpect(status().isUnauthorized());
        login(user.username(), "senha-nova-9").andExpect(status().isOk());
    }

    @Test
    void passwordChangeAcceptsOnlyEightToSeventyTwoCharacters() throws Exception {
        TestUser user = registerUser();
        for (int length : new int[] {7, 73}) {
            changePassword(user.session(), user.password(), "a".repeat(length))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.errors[0].field").value("newPassword"));
        }
        changePassword(user.session(), user.password(), "a".repeat(8)).andExpect(status().isOk());
        changePassword(user.session(), "a".repeat(8), "b".repeat(72)).andExpect(status().isOk());
        login(user.username(), "b".repeat(72)).andExpect(status().isOk());
    }

    @Test
    void rejectsPasswordChangeWithWrongCurrentPassword() throws Exception {
        TestUser user = registerUser();
        changePassword(user.session(), "senha-errada-1", "senha-nova-9")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENT_PASSWORD_INVALID"));
    }

    /**
     * Real commits: the sessions end inside the request's transaction, and the
     * session filter reads them on a connection of its own.
     */
    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void passwordChangeInvalidatesOtherSessionsButKeepsCurrent() throws Exception {
        TestUser user = registerUser();

        // Open a second session by logging in again.
        Cookie secondSession = sessionCookieFrom(login(user.username(), user.password())
                .andExpect(status().isOk())
                .andReturn());

        // Change password from the FIRST session.
        changePassword(user.session(), user.password(), "senha-nova-9")
                .andExpect(status().isOk());

        // The other session was invalidated; the current one survives.
        mockMvc.perform(get("/api/auth/me").cookie(secondSession))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/auth/me").cookie(user.session()))
                .andExpect(status().isOk());
    }

    @Test
    void passwordChangeKeepsTheRecoveryCode() throws Exception {
        MvcResult registration = register("guarda.codigo", "senha-segura-1")
                .andExpect(status().isCreated())
                .andReturn();
        String code = body(registration).get("recoveryCode").asString();
        String hashBefore = jdbcTemplate.queryForObject(
                "select recovery_code_hash from users where username = 'guarda.codigo'",
                String.class);

        changePassword(sessionCookieFrom(registration), "senha-segura-1", "senha-nova-9")
                .andExpect(status().isOk());

        assertThat(jdbcTemplate.queryForObject(
                "select recovery_code_hash from users where username = 'guarda.codigo'",
                String.class)).isEqualTo(hashBefore);
        // The saved code still recovers. Nothing reuses a session after this.
        postJson("/api/auth/recover", Map.of("username", "guarda.codigo",
                "recoveryCode", code, "newPassword", "senha-recuperada-1"))
                .andExpect(status().isOk());
    }

    /* ---------- session persistence ---------- */

    @Test
    void sessionsArePersistedInTheJdbcStore() throws Exception {
        TestUser user = registerUser();
        // The authenticated session must exist as a SPRING_SESSION row indexed
        // by the principal (proves the JDBC store, not in-memory sessions).
        Integer rows = jdbcTemplate.queryForObject(
                "select count(*) from spring_session where principal_name = ?",
                Integer.class, user.username());
        assertThat(rows).isNotNull().isGreaterThanOrEqualTo(1);
    }
}
