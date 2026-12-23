package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.AbstractIntegrationTest;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;

/**
 * BCrypt reads 72 bytes of a password, not 72 characters: every request that
 * sets one refuses more bytes, while the requests that only check one do not.
 */
@TestPropertySource(properties = "finora.legacy-claim.token=token-de-bytes-3e8a")
class PasswordByteLimitTest extends AbstractIntegrationTest {

    private static final String TOKEN = "token-de-bytes-3e8a";
    private static final String TOO_MANY_BYTES =
            "A senha é longa demais: letras com acento, emojis e alguns símbolos ocupam mais "
                    + "espaço. Use uma senha mais curta.";
    private static final String NEW_PASSWORD_LENGTH =
            "A nova senha deve ter entre 8 e 72 caracteres.";
    private static final String PASSWORD_LENGTH = "A senha deve ter entre 8 e 72 caracteres.";

    @Autowired
    private PasswordEncoder passwordEncoder;

    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();

    static Stream<String> moreThanSeventyTwoBytes() {
        // 73, 74, 75 and 76 bytes, none with more than 72 characters.
        return Stream.of("é".repeat(36) + "a", "é".repeat(37), "€".repeat(25), "😀".repeat(19));
    }

    static Stream<String> exactlySeventyTwoBytes() {
        return Stream.of("é".repeat(36), "€".repeat(24), "😀".repeat(18));
    }

    @BeforeEach
    void captureLogs() {
        logged.start();
        rootLogger().addAppender(logged);
    }

    @AfterEach
    void releaseLogs() {
        rootLogger().detachAppender(logged);
    }

    private static Logger rootLogger() {
        return (Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
    }

    private record Account(Long id, String username, String password, Cookie session,
                           String code) {
    }

    private record Reply(int status, String body) {
    }

    private Reply send(MockHttpServletRequestBuilder request, Map<String, String> body)
            throws Exception {
        MvcResult result = mockMvc.perform(request.with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andReturn();
        return new Reply(result.getResponse().getStatus(),
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private Reply register(String username, String password) throws Exception {
        return send(post("/api/auth/register"), Map.of(
                "displayName", "Pessoa", "username", username, "password", password));
    }

    private Account newAccount(String username) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/auth/register").with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("displayName", "Pessoa",
                                "username", username, "password", "senha-segura-1"))))
                .andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(201);
        JsonNode body = objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        return new Account(body.get("id").asLong(), username, "senha-segura-1",
                sessionCookieFrom(result), body.get("recoveryCode").asString());
    }

    private Reply login(String username, String password) throws Exception {
        return send(post("/api/auth/login"),
                Map.of("username", username, "password", password));
    }

    private Reply changePassword(Account account, String current, String next) throws Exception {
        return send(post("/api/profile/password").cookie(account.session()),
                Map.of("currentPassword", current, "newPassword", next));
    }

    private Reply recover(Account account, String newPassword) throws Exception {
        return send(post("/api/auth/recover"), Map.of("username", account.username(),
                "recoveryCode", account.code(), "newPassword", newPassword));
    }

    private User pendingOwner() {
        return userRepository.saveAndFlush(new User("Dados anteriores do Finora",
                "legacy@finora.local", "unclaimable", UserStatus.PENDING_LEGACY_CLAIM));
    }

    private Reply claim(String username, String password) throws Exception {
        return send(post("/api/auth/claim-legacy"), Map.of("token", TOKEN,
                "displayName", "Dono", "username", username, "password", password));
    }

    private String passwordHash(Long userId) {
        return userRepository.findById(userId).orElseThrow().getPasswordHash();
    }

    /** One field error and nothing secret, neither in the answer nor in the logs. */
    private void assertRefused(Reply reply, String field, String message, String... secrets)
            throws Exception {
        assertThat(reply.status()).isEqualTo(400);
        JsonNode errors = objectMapper.readTree(reply.body()).get("errors");
        assertThat(errors.size()).isEqualTo(1);
        assertThat(errors.get(0).get("field").asString()).isEqualTo(field);
        assertThat(errors.get(0).get("message").asString()).isEqualTo(message);
        for (String secret : secrets) {
            assertThat(reply.body()).doesNotContain(secret);
            assertThat(logged.list).extracting(ILoggingEvent::getFormattedMessage)
                    .noneMatch(line -> line.contains(secret));
        }
    }

    /* ---------- what the library does, which is why the rule exists ---------- */

    @Test
    void bcryptRefusesToHashMoreBytesButComparesOnlyTheFirstSeventyTwo() {
        String limit = "é".repeat(36);

        assertThatThrownBy(() -> passwordEncoder.encode(limit + "a"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(passwordEncoder.matches(limit + "a", passwordEncoder.encode(limit))).isTrue();
    }

    /* ---------- the four requests that set a password ---------- */

    @ParameterizedTest
    @MethodSource("moreThanSeventyTwoBytes")
    void signUpRefusesMoreThanSeventyTwoBytes(String password) throws Exception {
        long users = userRepository.count();

        assertRefused(register("bytes.cadastro", password), "password", TOO_MANY_BYTES,
                password, "bytes.cadastro");

        assertThat(userRepository.count()).isEqualTo(users);
    }

    @ParameterizedTest
    @MethodSource("moreThanSeventyTwoBytes")
    void passwordChangeRefusesMoreThanSeventyTwoBytes(String password) throws Exception {
        Account account = newAccount("bytes.troca");
        String hash = passwordHash(account.id());

        assertRefused(changePassword(account, account.password(), password), "newPassword",
                TOO_MANY_BYTES, password, account.password(), account.username());

        assertThat(passwordHash(account.id())).isEqualTo(hash);
    }

    @ParameterizedTest
    @MethodSource("moreThanSeventyTwoBytes")
    void recoveryRefusesMoreThanSeventyTwoBytes(String password) throws Exception {
        Account account = newAccount("bytes.recupera");
        String hash = passwordHash(account.id());

        assertRefused(recover(account, password), "newPassword", TOO_MANY_BYTES,
                password, account.code(), account.username());

        assertThat(passwordHash(account.id())).isEqualTo(hash);
    }

    @ParameterizedTest
    @MethodSource("moreThanSeventyTwoBytes")
    void legacyClaimRefusesMoreThanSeventyTwoBytes(String password) throws Exception {
        User pending = pendingOwner();

        assertRefused(claim("bytes.dono", password), "password", TOO_MANY_BYTES,
                password, TOKEN, "bytes.dono");

        assertThat(userRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(UserStatus.PENDING_LEGACY_CLAIM);
    }

    @ParameterizedTest
    @MethodSource("exactlySeventyTwoBytes")
    void signUpAcceptsExactlySeventyTwoBytes(String password) throws Exception {
        assertThat(register("limite.cadastro", password).status()).isEqualTo(201);

        assertThat(login("limite.cadastro", password).status()).isEqualTo(200);
    }

    @ParameterizedTest
    @MethodSource("exactlySeventyTwoBytes")
    void passwordChangeAcceptsExactlySeventyTwoBytes(String password) throws Exception {
        Account account = newAccount("limite.troca");

        assertThat(changePassword(account, account.password(), password).status())
                .isEqualTo(200);

        assertThat(login(account.username(), password).status()).isEqualTo(200);
    }

    @ParameterizedTest
    @MethodSource("exactlySeventyTwoBytes")
    void recoveryAcceptsExactlySeventyTwoBytes(String password) throws Exception {
        Account account = newAccount("limite.recupera");

        assertThat(recover(account, password).status()).isEqualTo(200);

        assertThat(login(account.username(), password).status()).isEqualTo(200);
    }

    @ParameterizedTest
    @MethodSource("exactlySeventyTwoBytes")
    void legacyClaimAcceptsExactlySeventyTwoBytes(String password) throws Exception {
        pendingOwner();

        assertThat(claim("limite.dono", password).status()).isEqualTo(200);

        assertThat(login("limite.dono", password).status()).isEqualTo(200);
    }

    /** Over both limits, only the message about characters is shown. */
    @Test
    void moreThanSeventyTwoCharactersKeepsOnlyTheLengthMessage() throws Exception {
        Account account = newAccount("caracteres.demais");
        pendingOwner();
        String password = "é".repeat(73);

        assertRefused(register("caracteres.cadastro", password), "password", PASSWORD_LENGTH,
                password);
        assertRefused(claim("caracteres.dono", password), "password", PASSWORD_LENGTH, password);
        assertRefused(changePassword(account, account.password(), password), "newPassword",
                NEW_PASSWORD_LENGTH, password);
        assertRefused(recover(account, password), "newPassword", NEW_PASSWORD_LENGTH, password);
    }

    /* ---------- checking a password has no byte limit ---------- */

    /**
     * Older versions of the library hashed the first 72 bytes of a longer
     * password; its owner keeps typing all of it.
     */
    @Test
    void aLongerPasswordThatAlreadyWorksStillSignsInAndCanBeChanged() throws Exception {
        Account account = newAccount("senha.antiga");
        String typed = "é".repeat(36) + "xyz";
        User user = userRepository.findById(account.id()).orElseThrow();
        assertThat(userRepository.replacePassword(user.getId(), user.getCredentialsVersion(),
                passwordEncoder.encode("é".repeat(36)), Instant.now())).isEqualTo(1);

        assertThat(login(account.username(), typed).status()).isEqualTo(200);
        assertThat(changePassword(account, typed, "senha-curta-nova-1").status())
                .isEqualTo(200);
        assertThat(List.of(login(account.username(), "senha-curta-nova-1").status(),
                login(account.username(), typed).status())).containsExactly(200, 401);
    }
}
