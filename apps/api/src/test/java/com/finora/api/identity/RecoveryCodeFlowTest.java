package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.web.RecoveryThrottle;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * The recovery code from end to end. Not wrapped in a test transaction: the
 * races and the all-or-nothing rule need real commits and rollbacks. Every
 * test uses its own accounts and remote addresses, so nothing is shared.
 */
@TestPropertySource(properties = "finora.legacy-claim.token=token-de-recuperacao-7c1d")
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class RecoveryCodeFlowTest extends AbstractIntegrationTest {

    private static final String PASSWORD = "senha-secreta-123";
    private static final String CODE_PATTERN =
            "[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}";
    private static final AtomicInteger ADDRESS = new AtomicInteger();

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private ProfileService profileService;

    @Autowired
    private RecoveryThrottle recoveryThrottle;

    @MockitoSpyBean
    private PasswordEncoder passwordEncoder;

    @MockitoSpyBean
    private UserRepository users;

    private record Account(TestUser user, String code) {

        String username() {
            return user.username();
        }

        Cookie session() {
            return user.session();
        }

        Long id() {
            return user.id();
        }
    }

    private record Reply(int status, String body, List<String> cookies) {
    }

    @AfterEach
    void dropInjectedFailuresAndPendingRows() {
        jdbc.execute("drop trigger if exists fail_session_delete on spring_session");
        jdbc.update("delete from users where status = 'PENDING_LEGACY_CLAIM'");
    }

    /* ---------- helpers ---------- */

    private static String newAddress() {
        int n = ADDRESS.incrementAndGet();
        return "10.20." + (n / 250) + "." + (n % 250 + 1);
    }

    private Reply send(MockHttpServletRequestBuilder request) throws Exception {
        MvcResult result = mockMvc.perform(request).andReturn();
        return new Reply(result.getResponse().getStatus(),
                result.getResponse().getContentAsString(StandardCharsets.UTF_8),
                result.getResponse().getHeaders("Set-Cookie"));
    }

    private MockHttpServletRequestBuilder json(String path, Object body) throws Exception {
        String address = newAddress();
        return post(path)
                .with(csrf())
                .with(request -> {
                    request.setRemoteAddr(address);
                    return request;
                })
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body));
    }

    private JsonNode tree(Reply reply) throws Exception {
        return objectMapper.readTree(reply.body());
    }

    private Account newAccount() throws Exception {
        String username = "conta." + ADDRESS.incrementAndGet() + ".rec";
        MvcResult result = mockMvc.perform(json("/api/auth/register", Map.of(
                "displayName", "Recupera", "username", username, "password", PASSWORD)))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        JsonNode body = objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        TestUser user = new TestUser(body.get("id").asLong(), username, PASSWORD,
                sessionCookieFrom(result));
        return new Account(user, body.get("recoveryCode").asString());
    }

    private Reply recover(String username, String code, String newPassword) throws Exception {
        return send(json("/api/auth/recover", Map.of(
                "username", username, "recoveryCode", code, "newPassword", newPassword)));
    }

    private Reply login(String username, String password) throws Exception {
        return send(json("/api/auth/login", Map.of("username", username, "password", password)));
    }

    private Cookie newSession(String username, String password) throws Exception {
        MvcResult result = mockMvc.perform(json("/api/auth/login",
                Map.of("username", username, "password", password))).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return sessionCookieFrom(result);
    }

    private Reply generate(Cookie session, String currentPassword) throws Exception {
        return send(json("/api/profile/recovery-code", Map.of("currentPassword", currentPassword))
                .cookie(session));
    }

    private Reply changePassword(Cookie session, String current, String next) throws Exception {
        return send(json("/api/profile/password",
                Map.of("currentPassword", current, "newPassword", next)).cookie(session));
    }

    private int me(Cookie session) throws Exception {
        return send(get("/api/auth/me").cookie(session)).status();
    }

    private String column(String column, Long userId) {
        return jdbc.queryForObject(
                "select " + column + " from users where id = ?", String.class, userId);
    }

    private int sessionsOf(String username) {
        return jdbc.queryForObject("select count(*) from spring_session where principal_name = ?",
                Integer.class, username);
    }

    private boolean passwordIs(Account account, String raw) {
        return passwordEncoder.matches(raw, column("password_hash", account.id()));
    }

    private boolean codeIs(Account account, String grouped) {
        return passwordEncoder.matches(grouped.replace("-", ""),
                column("recovery_code_hash", account.id()));
    }

    private void storeCode(Account account, String canonical) {
        jdbc.update("update users set recovery_code_hash = ? where id = ?",
                passwordEncoder.encode(canonical), account.id());
    }

    private void removeCode(Account account) {
        jdbc.update("update users set recovery_code_hash = null where id = ?", account.id());
    }

    private static void assertInvalidRecovery(Reply reply) {
        assertThat(reply.status()).isEqualTo(401);
        assertThat(reply.body()).contains("AUTH_RECOVERY_INVALID").doesNotContain("recoveryCode\"");
    }

    /* ---------- the code itself ---------- */

    @Test
    void registrationReturnsACodeOnceAndStoresOnlyItsHash() throws Exception {
        Account account = newAccount();

        assertThat(account.code()).matches(CODE_PATTERN);
        String stored = column("recovery_code_hash", account.id());
        assertThat(stored).startsWith("$2")
                .doesNotContain(account.code())
                .doesNotContain(account.code().replace("-", ""));
        Reply me = send(get("/api/auth/me").cookie(account.session()));
        assertThat(me.body()).doesNotContain("recoveryCode\"").doesNotContain("\"email\"");
        assertThat(tree(me).get("hasRecoveryCode").asBoolean()).isTrue();
        assertThat(login(account.username(), PASSWORD).body()).doesNotContain("recoveryCode\"");
    }

    @Test
    void theCanonicalCodeIsTwentyAsciiBytes() throws Exception {
        Account account = newAccount();
        String canonical = account.code().replace("-", "");

        assertThat(canonical).matches("[0-9A-HJKMNP-TV-Z]{20}");
        assertThat(canonical.getBytes(StandardCharsets.UTF_8)).hasSize(20);
        assertThat(passwordEncoder.matches(canonical, column("recovery_code_hash", account.id())))
                .isTrue();
        assertThat(newAccount().code()).isNotEqualTo(account.code());
    }

    @Test
    void codeIsReadIgnoringCaseWhitespaceHyphensAndCrockfordAliases() throws Exception {
        Account account = newAccount();
        String canonical = "00001111ABCDEFGHJKMN";
        String[] typed = {
            canonical,
            "00001-111AB-CDEFG-HJKMN",
            "00001111abcdefghjkmn",
            " 0000 1111\tABCD\rEFGH\nJKMN \r\n",
            "-0-0001111ABCDEFGHJKMN--",
            "OOoo1111ABCDEFGHJKMN",
            "0000IiLlABCDEFGHJKMN",
            // Exactly 64 characters before normalization is still read.
            canonical + " ".repeat(44),
        };
        for (String input : typed) {
            storeCode(account, canonical);
            assertThat(recover(account.username(), input, "senha-recuperada-1").status())
                    .as(input.replace(' ', '_'))
                    .isEqualTo(200);
        }
        storeCode(account, canonical);
        assertInvalidRecovery(
                recover(account.username(), canonical + " ".repeat(45), "senha-recuperada-1"));
    }

    @Test
    void uAndOtherCharactersAreRejected() throws Exception {
        Account account = newAccount();
        String canonical = "00001111ABCDEFGHJKMN";
        storeCode(account, canonical);

        for (String input : new String[] {
                "U0001111ABCDEFGHJKMN", "u0001111ABCDEFGHJKMN", "00001111ABCD\u000BEFGHJKMN",
                "00001111ABCD\fEFGHJKMN", "00001111ABCD\u00A0EFGHJKMN",
                "00001111ABCD\u2010EFGHJKMN", "00001111ABCD_EFGHJKMN", "0000ıııı" + "ABCDEFGHJKMN"}) {
            assertInvalidRecovery(recover(account.username(), input, "senha-recuperada-1"));
        }

        assertThat(recover(account.username(), canonical, "senha-recuperada-1").status())
                .isEqualTo(200);
    }

    /* ---------- recovery ---------- */

    @Test
    void validCodeSetsPasswordRotatesCodeAndEndsSessions() throws Exception {
        Account account = newAccount();
        Cookie second = newSession(account.username(), PASSWORD);

        Reply reply = recover("  " + account.username().toUpperCase() + " ", account.code(),
                "senha-recuperada-1");

        assertThat(reply.status()).isEqualTo(200);
        JsonNode body = tree(reply);
        assertThat(body.size()).isEqualTo(1);
        String fresh = body.get("recoveryCode").asString();
        assertThat(fresh).matches(CODE_PATTERN).isNotEqualTo(account.code());
        assertThat(me(account.session())).isEqualTo(401);
        assertThat(me(second)).isEqualTo(401);
        assertThat(sessionsOf(account.username())).isZero();
        assertThat(codeIs(account, fresh)).isTrue();
        assertThat(login(account.username(), PASSWORD).status()).isEqualTo(401);
        assertThat(login(account.username(), "senha-recuperada-1").status()).isEqualTo(200);
    }

    @Test
    void recoverCreatesNoSession() throws Exception {
        Account account = newAccount();
        jdbc.update("delete from spring_session where principal_name = ?", account.username());

        Reply reply = recover(account.username(), account.code(), "senha-recuperada-1");

        assertThat(reply.status()).isEqualTo(200);
        assertThat(reply.cookies()).noneMatch(cookie -> cookie.startsWith("FINORA_SESSION="));
        assertThat(sessionsOf(account.username())).isZero();
    }

    @Test
    void usedCodeNoLongerWorks() throws Exception {
        Account account = newAccount();
        assertThat(recover(account.username(), account.code(), "senha-recuperada-1").status())
                .isEqualTo(200);

        assertInvalidRecovery(recover(account.username(), account.code(), "senha-recuperada-2"));

        assertThat(passwordIs(account, "senha-recuperada-1")).isTrue();
    }

    @Test
    void recoveryNeedsEightToSeventyTwoCharacters() throws Exception {
        Account account = newAccount();
        for (int length : new int[] {7, 73}) {
            Reply reply = recover(account.username(), account.code(), "a".repeat(length));
            assertThat(reply.status()).isEqualTo(400);
            assertThat(tree(reply).get("errors").get(0).get("field").asString())
                    .isEqualTo("newPassword");
        }
        Reply eight = recover(account.username(), account.code(), "a".repeat(8));
        assertThat(eight.status()).isEqualTo(200);
        assertThat(recover(account.username(), tree(eight).get("recoveryCode").asString(),
                "b".repeat(72)).status()).isEqualTo(200);
    }

    @Test
    void recoveryReleasesTheLoginBlockOfThatUsername() throws Exception {
        Account account = newAccount();
        String blockedAddress = "10.30.0.1";
        String freeAddress = "10.30.0.2";
        for (int i = 0; i < 10; i++) {
            assertThat(loginFrom(account.username(), "senha-errada-" + i, "10.30.0.3").status())
                    .isEqualTo(401);
        }
        for (int i = 0; i < 50; i++) {
            assertThat(loginFrom("alvo" + i + ".rec", "senha-errada", blockedAddress).status())
                    .isEqualTo(401);
        }
        assertThat(loginFrom(account.username(), PASSWORD, freeAddress).status()).isEqualTo(429);

        assertThat(recover(account.username(), account.code(), "senha-recuperada-1").status())
                .isEqualTo(200);

        assertThat(loginFrom(account.username(), "senha-recuperada-1", freeAddress).status())
                .isEqualTo(200);
        MvcResult blocked = mockMvc.perform(json("/api/auth/login",
                Map.of("username", account.username(), "password", "senha-recuperada-1"))
                .with(request -> {
                    request.setRemoteAddr(blockedAddress);
                    return request;
                })).andReturn();
        assertThat(blocked.getResponse().getStatus()).isEqualTo(429);
        assertThat(blocked.getResponse().getHeader("Retry-After")).isNotBlank();
    }

    private Reply loginFrom(String username, String password, String address) throws Exception {
        return send(json("/api/auth/login", Map.of("username", username, "password", password))
                .with(request -> {
                    request.setRemoteAddr(address);
                    return request;
                }));
    }

    @Test
    void aFailedRecoveryChangesNothing() throws Exception {
        Account account = newAccount();
        Cookie second = newSession(account.username(), PASSWORD);
        String passwordHash = column("password_hash", account.id());
        String codeHash = column("recovery_code_hash", account.id());
        String version = column("credentials_version", account.id());
        // Ending the second session fails, after the rest of the work was done.
        jdbc.execute("""
                create or replace function fail_session_delete() returns trigger
                language plpgsql as $$ begin raise exception 'injected failure'; end $$
                """);
        jdbc.execute("create trigger fail_session_delete before delete on spring_session "
                + "for each row when (old.principal_name = '" + account.username() + "') "
                + "execute function fail_session_delete()");

        assertThatThrownBy(() -> recover(account.username(), account.code(), "senha-recuperada-1"))
                .rootCause().hasMessageContaining("injected failure");

        jdbc.execute("drop trigger fail_session_delete on spring_session");
        assertThat(column("password_hash", account.id())).isEqualTo(passwordHash);
        assertThat(column("recovery_code_hash", account.id())).isEqualTo(codeHash);
        assertThat(column("credentials_version", account.id())).isEqualTo(version);
        assertThat(sessionsOf(account.username())).isEqualTo(2);
        assertThat(me(account.session())).isEqualTo(200);
        assertThat(me(second)).isEqualTo(200);
    }

    @Test
    void afterARecoveryWhoseAnswerWasNotReadTheNewPasswordSignsInAndTheCodeCanBeRegenerated()
            throws Exception {
        Account account = newAccount();
        recover(account.username(), account.code(), "senha-recuperada-1");

        Cookie session = newSession(account.username(), "senha-recuperada-1");
        assertInvalidRecovery(recover(account.username(), account.code(), "senha-recuperada-2"));
        Reply generated = generate(session, "senha-recuperada-1");

        assertThat(generated.status()).isEqualTo(200);
        assertThat(recover(account.username(), tree(generated).get("recoveryCode").asString(),
                "senha-recuperada-2").status()).isEqualTo(200);
    }

    /* ---------- generic failures ---------- */

    private Account pendingAccount(String username) {
        User saved = users.saveAndFlush(new User("Dados anteriores do Finora", username,
                "unclaimable", UserStatus.PENDING_LEGACY_CLAIM));
        return new Account(new TestUser(saved.getId(), username, "unclaimable", null),
                "00000-00000-00000-00000");
    }

    /** Unknown, disabled, pending, no code and wrong code, all with a valid shape. */
    private List<String[]> validShapeFailures() throws Exception {
        Account disabled = newAccount();
        jdbc.update("update users set status = 'DISABLED' where id = ?", disabled.id());
        Account withoutCode = newAccount();
        removeCode(withoutCode);
        Account pending = pendingAccount("pendente.rec@finora.local");
        Account wrong = newAccount();
        return List.of(
                new String[] {"ninguem.recupera", "00000-00000-00000-00000"},
                new String[] {disabled.username(), disabled.code()},
                new String[] {pending.username(), pending.code()},
                new String[] {withoutCode.username(), withoutCode.code()},
                new String[] {wrong.username(), "00000-00000-00000-00000"});
    }

    @Test
    void everyValidShapeCaseDoesExactlyOneBcryptComparison() throws Exception {
        List<String> bodies = new ArrayList<>();
        for (String[] attempt : validShapeFailures()) {
            clearInvocations(passwordEncoder);

            Reply reply = recover(attempt[0], attempt[1], "senha-recuperada-1");

            assertInvalidRecovery(reply);
            verify(passwordEncoder).matches(any(), anyString());
            verify(passwordEncoder, never()).encode(anyString());
            bodies.add(reply.body());
        }
        assertThat(bodies).hasSize(5).containsOnly(bodies.get(0));
    }

    @Test
    void failuresAreByteIdenticalForUnknownUserWrongCodeWrongShapeNoCodeDisabledPendingAndLostRedeem()
            throws Exception {
        List<String> bodies = new ArrayList<>();
        for (String[] attempt : validShapeFailures()) {
            bodies.add(recover(attempt[0], attempt[1], "senha-recuperada-1").body());
        }
        Account account = newAccount();
        bodies.add(recover(account.username(), "curto", "senha-recuperada-1").body());
        try (RaceGate gate = gateOnComparison()) {
            List<Reply> replies = gate.race(
                    () -> recover(account.username(), account.code(), "senha-recuperada-1"),
                    () -> recover(account.username(), account.code(), "senha-recuperada-2"));
            assertThat(replies.get(1).status()).isEqualTo(401);
            bodies.add(replies.get(1).body());
        }

        JsonNode problem = objectMapper.readTree(bodies.get(0));
        assertThat(problem.get("status").asInt()).isEqualTo(401);
        assertThat(problem.get("code").asString()).isEqualTo("AUTH_RECOVERY_INVALID");
        assertThat(problem.get("title").asString()).isEqualTo("Falha de recuperação");
        assertThat(problem.get("type").asString())
                .isEqualTo("https://finora.app/errors/invalid-recovery");
        assertThat(problem.get("detail").asString())
                .isEqualTo("Usuário ou código de recuperação inválidos.");
        assertThat(bodies).hasSize(7).containsOnly(bodies.get(0));
    }

    @Test
    void invalidShapeInputsAreRejectedBeforeAnyLookupWithZeroComparisons() throws Exception {
        Account account = newAccount();
        String[] invalid = {
            "", "     ", "-- --\t\r\n", "0".repeat(65), "UUUUU-UUUUU-UUUUU-UUUUU",
            "0".repeat(19), "0".repeat(21), "?????-?????-?????-?????", "x", "0".repeat(100_000)};
        clearInvocations(passwordEncoder, users);

        for (String input : invalid) {
            assertInvalidRecovery(recover(account.username(), input, "senha-recuperada-1"));
        }

        verify(passwordEncoder, never()).matches(any(), anyString());
        verify(users, never()).findByUsername(anyString());
        // Each one counted: the tenth failure blocks the username.
        Reply blocked = recover(account.username(), account.code(), "senha-recuperada-1");
        assertThat(blocked.status()).isEqualTo(429);
    }

    @Test
    void missingFieldsAnswer400AndSkipTheThrottle() throws Exception {
        int entries = recoveryThrottle.size();
        String code = "00000-00000-00000-00000";
        record Case(Map<String, String> body, String field, String message) {
        }
        List<Case> cases = List.of(
                new Case(Map.of("recoveryCode", code, "newPassword", "senha-valida-1"),
                        "username", "Informe seu usuário."),
                new Case(Map.of("username", "   ", "recoveryCode", code,
                        "newPassword", "senha-valida-1"), "username", "Informe seu usuário."),
                new Case(Map.of("username", "a".repeat(256), "recoveryCode", code,
                        "newPassword", "senha-valida-1"), "username",
                        "O usuário pode ter no máximo 255 caracteres."),
                new Case(Map.of("username", "alguem", "newPassword", "senha-valida-1"),
                        "recoveryCode", "Informe o código de recuperação."),
                new Case(Map.of("username", "alguem", "recoveryCode", code, "newPassword",
                        "a".repeat(73)), "newPassword",
                        "A nova senha deve ter entre 8 e 72 caracteres."),
                new Case(Map.of("username", "alguem", "recoveryCode", code, "newPassword",
                        "a".repeat(7)), "newPassword",
                        "A nova senha deve ter entre 8 e 72 caracteres."));

        for (Case c : cases) {
            Reply reply = send(json("/api/auth/recover", c.body()));
            assertThat(reply.status()).as(c.field()).isEqualTo(400);
            JsonNode problem = tree(reply);
            assertThat(problem.get("title").asString()).isEqualTo("Dados inválidos");
            assertThat(problem.get("errors").size()).isEqualTo(1);
            assertThat(problem.get("errors").get(0).get("field").asString()).isEqualTo(c.field());
            assertThat(problem.get("errors").get(0).get("message").asString())
                    .isEqualTo(c.message());
        }
        assertThat(recoveryThrottle.size()).isEqualTo(entries);
    }

    /* ---------- the code in the profile ---------- */

    @Test
    void regenerationNeedsTheCurrentPasswordAndKillsTheOldCode() throws Exception {
        Account account = newAccount();

        for (Map<String, String> body : List.of(Map.<String, String>of(),
                Map.of("currentPassword", "  "))) {
            Reply blank = send(json("/api/profile/recovery-code", body).cookie(account.session()));
            assertThat(blank.status()).isEqualTo(400);
            assertThat(tree(blank).get("errors").get(0).get("message").asString())
                    .isEqualTo("Informe a senha atual.");
        }
        Reply wrong = generate(account.session(), "senha-errada-1");
        assertThat(wrong.status()).isEqualTo(422);
        assertThat(tree(wrong).get("code").asString()).isEqualTo("CURRENT_PASSWORD_INVALID");
        assertThat(tree(wrong).get("detail").asString()).isEqualTo("Senha atual incorreta.");
        assertThat(codeIs(account, account.code())).isTrue();

        Reply generated = generate(account.session(), PASSWORD);

        assertThat(generated.status()).isEqualTo(200);
        assertThat(tree(generated).size()).isEqualTo(1);
        String fresh = tree(generated).get("recoveryCode").asString();
        assertThat(fresh).matches(CODE_PATTERN).isNotEqualTo(account.code());
        assertInvalidRecovery(recover(account.username(), account.code(), "senha-recuperada-1"));
        assertThat(recover(account.username(), fresh, "senha-recuperada-1").status())
                .isEqualTo(200);
    }

    @Test
    void migratedAccountStartsWithoutACode() throws Exception {
        Account account = newAccount();
        removeCode(account);

        Reply me = send(get("/api/auth/me").cookie(account.session()));

        assertThat(tree(me).get("hasRecoveryCode").asBoolean()).isFalse();
        assertInvalidRecovery(recover(account.username(), account.code(), "senha-recuperada-1"));
    }

    @Test
    void firstGenerationFromNoCodeIsAtomic() throws Exception {
        Account account = newAccount();
        removeCode(account);
        Cookie second = newSession(account.username(), PASSWORD);

        try (RaceGate gate = gateOnComparison()) {
            List<Reply> replies = gate.race(
                    () -> generate(account.session(), PASSWORD),
                    () -> generate(second, PASSWORD));

            assertOneRegenerationWon(account, replies);
        }
    }

    @Test
    void racingRegenerationsLeaveOneCodeAndTheLoserGets422() throws Exception {
        Account account = newAccount();
        Cookie second = newSession(account.username(), PASSWORD);

        try (RaceGate gate = gateOnComparison()) {
            List<Reply> replies = gate.race(
                    () -> generate(account.session(), PASSWORD),
                    () -> generate(second, PASSWORD));

            assertOneRegenerationWon(account, replies);
        }
    }

    private void assertOneRegenerationWon(Account account, List<Reply> replies) throws Exception {
        assertThat(replies.get(0).status()).isEqualTo(200);
        Reply loser = replies.get(1);
        assertThat(loser.status()).isEqualTo(422);
        assertThat(tree(loser).get("code").asString()).isEqualTo("RECOVERY_CODE_CHANGED");
        assertThat(tree(loser).get("detail").asString()).isEqualTo(
                "O código de recuperação mudou. Atualize a página e tente de novo.");
        assertThat(loser.body()).doesNotContain("recoveryCode\"");
        assertThat(codeIs(account, tree(replies.get(0)).get("recoveryCode").asString())).isTrue();
        assertThat(passwordIs(account, PASSWORD)).isTrue();
    }

    @Test
    void otherSessionsStillWorkAfterFirstGenerationAndAfterRegeneration() throws Exception {
        Account account = newAccount();
        removeCode(account);
        Cookie second = newSession(account.username(), PASSWORD);

        for (int i = 0; i < 2; i++) {
            assertThat(generate(account.session(), PASSWORD).status()).isEqualTo(200);
            assertThat(me(second)).isEqualTo(200);
            assertThat(me(account.session())).isEqualTo(200);
        }
    }

    @Test
    void aLostRegenerationAnswerLeavesTheOldCodeDeadAndGeneratingAgainWorks() throws Exception {
        Account account = newAccount();
        generate(account.session(), PASSWORD);

        assertInvalidRecovery(recover(account.username(), account.code(), "senha-recuperada-1"));
        Reply again = generate(account.session(), PASSWORD);

        assertThat(again.status()).isEqualTo(200);
        assertThat(recover(account.username(), tree(again).get("recoveryCode").asString(),
                "senha-recuperada-1").status()).isEqualTo(200);
    }

    /* ---------- credential races ---------- */

    private RaceGate gateOnComparison() {
        RaceGate gate = new RaceGate();
        doAnswer(invocation -> {
            gate.pause();
            return invocation.callRealMethod();
        }).when(passwordEncoder).matches(any(), anyString());
        return gate;
    }

    private enum Writer { RECOVERY, PASSWORD_CHANGE, REGENERATION }

    private Callable<Reply> writer(Writer writer, Account account, Cookie session) {
        return switch (writer) {
            case RECOVERY -> () ->
                    recover(account.username(), account.code(), "senha-da-recuperacao-1");
            case PASSWORD_CHANGE -> () ->
                    changePassword(session, PASSWORD, "senha-da-troca-1");
            case REGENERATION -> () -> generate(session, PASSWORD);
        };
    }

    @ParameterizedTest
    @CsvSource({
            "RECOVERY,PASSWORD_CHANGE", "PASSWORD_CHANGE,RECOVERY",
            "RECOVERY,REGENERATION", "REGENERATION,RECOVERY",
            "PASSWORD_CHANGE,REGENERATION", "REGENERATION,PASSWORD_CHANGE"})
    void credentialWritersRacingOnOneVersionLeaveExactlyOneWinner(String first, String second)
            throws Exception {
        race(Writer.valueOf(first), Writer.valueOf(second));
    }

    @Test
    void recoverVersusPasswordChangeNeverRestoresTheOldPassword() throws Exception {
        Account recoveryWins = race(Writer.RECOVERY, Writer.PASSWORD_CHANGE);
        Account changeWins = race(Writer.PASSWORD_CHANGE, Writer.RECOVERY);

        for (Account account : List.of(recoveryWins, changeWins)) {
            assertThat(passwordIs(account, PASSWORD)).isFalse();
            assertThat(login(account.username(), PASSWORD).status()).isEqualTo(401);
        }
    }

    @Test
    void regenerationLosingToARecoveryGets422() throws Exception {
        race(Writer.RECOVERY, Writer.REGENERATION);
    }

    @Test
    void regenerationVersusPasswordChangeLeavesOneWinner() throws Exception {
        race(Writer.REGENERATION, Writer.PASSWORD_CHANGE);
        race(Writer.PASSWORD_CHANGE, Writer.REGENERATION);
    }

    @Test
    void twoConcurrentRedeemsOfOneCodeYieldOneWinner() throws Exception {
        Account account = newAccount();

        try (RaceGate gate = gateOnComparison()) {
            List<Reply> replies = gate.race(
                    () -> recover(account.username(), account.code(), "senha-da-primeira-1"),
                    () -> recover(account.username(), account.code(), "senha-da-segunda-1"));

            assertThat(replies.get(0).status()).isEqualTo(200);
            assertInvalidRecovery(replies.get(1));
            assertThat(passwordIs(account, "senha-da-primeira-1")).isTrue();
            assertThat(codeIs(account, tree(replies.get(0)).get("recoveryCode").asString()))
                    .isTrue();
        }
    }

    /** Both read the same version; {@code first} writes first and must win. */
    private Account race(Writer first, Writer second) throws Exception {
        Account account = newAccount();
        Cookie winnerSession = newSession(account.username(), PASSWORD);
        Cookie loserSession = newSession(account.username(), PASSWORD);
        String codeHash = column("recovery_code_hash", account.id());
        long version = Long.parseLong(column("credentials_version", account.id()));

        List<Reply> replies;
        try (RaceGate gate = gateOnComparison()) {
            replies = gate.race(
                    writer(first, account, winnerSession),
                    writer(second, account, loserSession));
        }

        Reply winner = replies.get(0);
        Reply loser = replies.get(1);
        assertThat(winner.status()).as("winner %s", first).isEqualTo(200);
        switch (second) {
            case RECOVERY -> assertInvalidRecovery(loser);
            case PASSWORD_CHANGE -> {
                assertThat(loser.status()).isEqualTo(409);
                JsonNode problem = tree(loser);
                assertThat(problem.get("code").asString()).isEqualTo("CREDENTIALS_CHANGED");
                assertThat(problem.get("title").asString()).isEqualTo("Conflito de versão");
                assertThat(problem.get("type").asString())
                        .isEqualTo("https://finora.app/errors/version-conflict");
                assertThat(problem.get("detail").asString()).isEqualTo(
                        "Seus dados de acesso mudaram em outra sessão. Tente de novo.");
            }
            case REGENERATION -> {
                assertThat(loser.status()).isEqualTo(422);
                assertThat(tree(loser).get("code").asString()).isEqualTo("RECOVERY_CODE_CHANGED");
            }
        }
        assertThat(loser.body()).doesNotContain("recoveryCode\"");
        assertThat(Long.parseLong(column("credentials_version", account.id())))
                .isEqualTo(version + 1);
        switch (first) {
            case RECOVERY -> {
                assertThat(passwordIs(account, "senha-da-recuperacao-1")).isTrue();
                assertThat(codeIs(account, tree(winner).get("recoveryCode").asString())).isTrue();
            }
            case PASSWORD_CHANGE -> {
                assertThat(passwordIs(account, "senha-da-troca-1")).isTrue();
                assertThat(column("recovery_code_hash", account.id())).isEqualTo(codeHash);
            }
            case REGENERATION -> {
                assertThat(passwordIs(account, PASSWORD)).isTrue();
                assertThat(codeIs(account, tree(winner).get("recoveryCode").asString())).isTrue();
            }
        }
        return account;
    }

    @Test
    void aSequentialPasswordChangeWithTheReplacedPasswordAnswersCurrentPasswordInvalid()
            throws Exception {
        Account account = newAccount();
        assertThat(recover(account.username(), account.code(), "senha-recuperada-1").status())
                .isEqualTo(200);
        Cookie session = newSession(account.username(), "senha-recuperada-1");

        Reply reply = changePassword(session, PASSWORD, "senha-nova-9");

        assertThat(reply.status()).isEqualTo(422);
        assertThat(tree(reply).get("code").asString()).isEqualTo("CURRENT_PASSWORD_INVALID");
    }

    @Test
    void aDisplayNameUpdateNeverRevertsEitherHashOrConflicts() throws Exception {
        Account account = newAccount();
        Map<String, String> written = new HashMap<>();

        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            // This transaction holds the account as it was before the writes below.
            actAs(account.user());
            try (var pool = java.util.concurrent.Executors.newSingleThreadExecutor()) {
                pool.submit(() -> {
                    assertThat(changePassword(account.session(), PASSWORD, "senha-nova-9")
                            .status()).isEqualTo(200);
                    assertThat(generate(account.session(), "senha-nova-9").status())
                            .isEqualTo(200);
                    written.put("password", column("password_hash", account.id()));
                    written.put("code", column("recovery_code_hash", account.id()));
                    written.put("version", column("credentials_version", account.id()));
                    return null;
                }).get();
            } catch (Exception ex) {
                throw new AssertionError(ex);
            }
            profileService.updateDisplayName("Nome Atualizado");
        });

        assertThat(column("display_name", account.id())).isEqualTo("Nome Atualizado");
        assertThat(column("password_hash", account.id())).isEqualTo(written.get("password"));
        assertThat(column("recovery_code_hash", account.id())).isEqualTo(written.get("code"));
        assertThat(column("credentials_version", account.id())).isEqualTo(written.get("version"));
        assertThat(send(put("/api/profile").cookie(account.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"displayName\": \"De Novo\"}")).status()).isEqualTo(200);
        assertThat(column("credentials_version", account.id())).isEqualTo(written.get("version"));
    }

    /* ---------- CSRF and authentication ---------- */

    @Test
    void missingOrForgedCsrfAnswers403() throws Exception {
        Account account = newAccount();
        String recover = objectMapper.writeValueAsString(Map.of("username", account.username(),
                "recoveryCode", account.code(), "newPassword", "senha-recuperada-1"));
        String regenerate = objectMapper.writeValueAsString(Map.of("currentPassword", PASSWORD));

        for (String[] target : new String[][] {
                {"/api/auth/recover", recover}, {"/api/profile/recovery-code", regenerate}}) {
            MockHttpServletRequestBuilder missing = post(target[0]).cookie(account.session())
                    .contentType(MediaType.APPLICATION_JSON).content(target[1]);
            MockHttpServletRequestBuilder forged = post(target[0])
                    .cookie(account.session(), currentXsrfCookie())
                    .header("X-XSRF-TOKEN", "token-forjado")
                    .contentType(MediaType.APPLICATION_JSON).content(target[1]);
            for (MockHttpServletRequestBuilder request : List.of(missing, forged)) {
                Reply reply = send(request);
                assertThat(reply.status()).as(target[0]).isEqualTo(403);
                assertThat(reply.body()).contains("CSRF_INVALID");
            }
        }
        assertThat(codeIs(account, account.code())).isTrue();
        assertThat(passwordIs(account, PASSWORD)).isTrue();
    }

    @Test
    void unauthenticatedRegenerationAnswers401() throws Exception {
        Reply reply = send(json("/api/profile/recovery-code", Map.of("currentPassword", PASSWORD)));

        assertThat(reply.status()).isEqualTo(401);
        assertThat(reply.body()).contains("AUTH_UNAUTHENTICATED");
    }

    /* ---------- logging ---------- */

    @Test
    void nothingSecretIsLogged() throws Exception {
        Logger root = (Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
        ListAppender<ILoggingEvent> everything = new ListAppender<>();
        everything.start();
        root.addAppender(everything);
        List<String> secrets = new ArrayList<>();
        try {
            Account account = newAccount();
            secrets.add(account.username());
            secrets.add(PASSWORD);
            secrets.add(account.code());
            login(account.username(), PASSWORD);
            login(account.username(), "senha-errada-secreta-1");
            secrets.add("senha-errada-secreta-1");
            send(json("/api/auth/register", Map.of("displayName", "Duplicada",
                    "username", account.username(), "password", PASSWORD)));
            Reply generated = generate(account.session(), PASSWORD);
            String second = tree(generated).get("recoveryCode").asString();
            secrets.add(second);
            recover(account.username(), account.code(), "senha-recusada-secreta-1");
            secrets.add("senha-recusada-secreta-1");
            Reply recovered = recover(account.username(), second, "senha-recuperada-secreta-1");
            secrets.add("senha-recuperada-secreta-1");
            secrets.add(tree(recovered).get("recoveryCode").asString());

            pendingAccount("legacy.log@finora.local");
            Reply wrongToken = send(json("/api/auth/claim-legacy", Map.of(
                    "token", "token-errado-secreto", "displayName", "Dono",
                    "username", "dono.do.log", "password", "senha-do-dono-secreta-1")));
            assertThat(wrongToken.status()).isEqualTo(422);
            Reply claimed = send(json("/api/auth/claim-legacy", Map.of(
                    "token", "token-de-recuperacao-7c1d", "displayName", "Dono",
                    "username", "dono.do.log", "password", "senha-do-dono-secreta-1")));
            assertThat(claimed.status()).isEqualTo(200);
            secrets.addAll(List.of("token-errado-secreto", "token-de-recuperacao-7c1d",
                    "dono.do.log", "senha-do-dono-secreta-1",
                    tree(claimed).get("recoveryCode").asString()));
            jdbc.update("update users set status = 'DISABLED' where username = 'dono.do.log'");
        } finally {
            root.detachAppender(everything);
        }

        StringBuilder log = new StringBuilder();
        for (ILoggingEvent event : everything.list) {
            log.append(event.getFormattedMessage()).append('\n');
            for (var t = event.getThrowableProxy(); t != null; t = t.getCause()) {
                log.append(t.getMessage()).append('\n');
            }
        }
        for (String secret : secrets) {
            assertThat(log.toString()).doesNotContainIgnoringCase(secret)
                    .doesNotContainIgnoringCase(secret.replace("-", ""));
        }
    }
}
