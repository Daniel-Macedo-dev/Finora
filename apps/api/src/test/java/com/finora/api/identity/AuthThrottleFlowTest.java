package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.reset;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
import com.finora.api.common.MutableClock;
import com.finora.api.common.web.LoginThrottle;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/**
 * Failed-attempt throttle on the public credential endpoints, with the
 * default limits (10 per username, 50 per address, 10 per claim key, 15 min).
 * Each test uses its own remote address so the in-memory counters of one test
 * never leak into another; the clock only moves when a test moves it.
 */
@TestPropertySource(properties = "finora.legacy-claim.token=token-de-teste-9f2a")
class AuthThrottleFlowTest extends AbstractIntegrationTest {

    private static final Duration WINDOW = Duration.ofMinutes(15);

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock throttleTestClock() {
            return new MutableClock(Instant.parse("2026-12-01T10:00:00Z"));
        }
    }

    @Autowired
    private MutableClock clock;

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private LoginThrottle loginThrottle;

    @MockitoSpyBean
    private UserRepository users;

    private static RequestPostProcessor from(String address) {
        return request -> {
            request.setRemoteAddr(address);
            return request;
        };
    }

    private ResultActions login(String username, String password, String address) throws Exception {
        return mockMvc.perform(post("/api/auth/login")
                .with(csrf())
                .with(from(address))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"username": "%s", "password": "%s"}
                        """.formatted(username, password)));
    }

    private void failLogins(String username, String address, int times) throws Exception {
        for (int i = 0; i < times; i++) {
            login(username, "senha-errada-" + i, address).andExpect(status().isUnauthorized());
        }
    }

    private ResultActions claim(String token, String username, String address) throws Exception {
        return mockMvc.perform(post("/api/auth/claim-legacy")
                .with(csrf())
                .with(from(address))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"token": "%s", "displayName": "Dono Real",
                         "username": "%s", "password": "senha-segura-1"}
                        """.formatted(token, username)));
    }

    /* ---------- login: per username ---------- */

    @Test
    void theEleventhAttemptIsRefusedEvenWithTheRightPassword() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.0.1", 10);

        login(user.username(), user.password(), "10.1.0.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("Retry-After", "900"))
                .andExpect(header().string("Content-Type",
                        org.hamcrest.Matchers.startsWith("application/problem+json")))
                .andExpect(jsonPath("$.status").value(429))
                .andExpect(jsonPath("$.code").value("AUTH_TOO_MANY_ATTEMPTS"))
                .andExpect(jsonPath("$.title").value("Muitas tentativas"))
                .andExpect(jsonPath("$.detail").value(
                        org.hamcrest.Matchers.containsString("Tente novamente")));
    }

    @Test
    void theUsernameLimitFollowsTheUsernameFromAnyAddressAndIgnoresCase() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.1.1", 10);

        login("  " + user.username().toUpperCase() + " ", user.password(), "10.1.1.2")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("AUTH_TOO_MANY_ATTEMPTS"));
    }

    @Test
    void anUnknownUsernameIsThrottledTheSameWayAsAKnownOne() throws Exception {
        failLogins("ninguem-throttle", "10.1.2.1", 10);

        login("ninguem-throttle", "qualquer-senha-1", "10.1.2.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("AUTH_TOO_MANY_ATTEMPTS"));
    }

    @Test
    void retryAfterShrinksAsTheWindowRunsDown() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.3.1", 10);
        clock.advance(Duration.ofMinutes(5));

        login(user.username(), user.password(), "10.1.3.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("Retry-After", "600"));
    }

    @Test
    void loginWorksAgainAfterTheWindowPasses() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.4.1", 10);
        login(user.username(), user.password(), "10.1.4.1")
                .andExpect(status().isTooManyRequests());

        clock.advance(WINDOW);

        login(user.username(), user.password(), "10.1.4.1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value(user.username()));
    }

    @Test
    void aSuccessfulLoginResetsTheUsernameCounter() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.5.1", 9);
        login(user.username(), user.password(), "10.1.5.1").andExpect(status().isOk());

        // Nine more failures would be 18 without the reset: still allowed.
        failLogins(user.username(), "10.1.5.1", 9);

        login(user.username(), user.password(), "10.1.5.1").andExpect(status().isOk());
    }

    @Test
    void aWrongPasswordBelowTheLimitStillAnswersTheGeneric401() throws Exception {
        TestUser user = registerUser();
        failLogins(user.username(), "10.1.6.1", 9);

        login(user.username(), "senha-errada-final", "10.1.6.1")
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
    }

    @Test
    void anOverlongLoginUsernameAnswers400AndNeverTouchesTheThrottle() throws Exception {
        String overlong = "a".repeat(256);
        int entriesBefore = loginThrottle.size();

        login("  " + overlong + " ", "qualquer-senha-1", "10.1.7.1")
                .andExpect(status().isBadRequest())
                .andExpect(header().string("Content-Type",
                        org.hamcrest.Matchers.startsWith("application/problem+json")))
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.errors.length()").value(1))
                .andExpect(jsonPath("$.errors[0].field").value("username"))
                .andExpect(jsonPath("$.errors[0].message")
                        .value("O usuário pode ter no máximo 255 caracteres."));

        assertThat(loginThrottle.size()).isEqualTo(entriesBefore);
    }

    @Test
    void aBlankLoginUsernameAnswers400AndNeverTouchesTheThrottle() throws Exception {
        int entriesBefore = loginThrottle.size();

        login("   ", "qualquer-senha-1", "10.1.8.1")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors.length()").value(1))
                .andExpect(jsonPath("$.errors[0].field").value("username"))
                .andExpect(jsonPath("$.errors[0].message").value("Informe seu usuário."));

        assertThat(loginThrottle.size()).isEqualTo(entriesBefore);
    }

    @Test
    void aServerFaultDuringLoginIsNotCounted() throws Exception {
        TestUser user = registerUser();
        doThrow(new IllegalStateException("falha simulada"))
                .when(users).findByUsername(anyString());
        for (int i = 0; i < 11; i++) {
            assertThatThrownBy(() -> login(user.username(), user.password(), "10.1.9.1"))
                    .hasStackTraceContaining("falha simulada");
        }
        reset(users);

        login(user.username(), user.password(), "10.1.9.1").andExpect(status().isOk());
    }

    /* ---------- login: per address ---------- */

    @Test
    void failuresSpreadOverManyUsernamesFromOneAddressHitTheAddressLimit() throws Exception {
        TestUser user = registerUser();
        for (int i = 0; i < 50; i++) {
            login("alvo" + i + "-throttle", "qualquer-senha-1", "10.2.0.1")
                    .andExpect(status().isUnauthorized());
        }

        login(user.username(), user.password(), "10.2.0.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("AUTH_TOO_MANY_ATTEMPTS"));
        // Another address is unaffected.
        login(user.username(), user.password(), "10.2.0.2").andExpect(status().isOk());
    }

    @Test
    void aSuccessfulLoginDoesNotResetTheAddressCounter() throws Exception {
        TestUser user = registerUser();
        for (int i = 0; i < 49; i++) {
            login("alvo" + i + "-reset", "qualquer-senha-1", "10.2.1.1")
                    .andExpect(status().isUnauthorized());
        }
        login(user.username(), user.password(), "10.2.1.1").andExpect(status().isOk());

        // The 50th failure still lands on the same address counter.
        login("alvo49-reset", "qualquer-senha-1", "10.2.1.1")
                .andExpect(status().isUnauthorized());

        login(user.username(), user.password(), "10.2.1.1")
                .andExpect(status().isTooManyRequests());
    }

    /* ---------- claim-legacy ---------- */

    @Test
    void claimLegacyIsThrottledAfterTenWrongTokensAndRecoversWithTheWindow() throws Exception {
        // Past any window the other claim tests left open on the global key.
        clock.advance(WINDOW.plusSeconds(1));
        User pending = userRepository.save(new User(
                "Dados anteriores do Finora", "legacy-throttle@finora.local", "unclaimable",
                UserStatus.PENDING_LEGACY_CLAIM));
        accounts.save(new Account(pending.getId(), "Conta antiga", AccountType.CHECKING,
                new BigDecimal("10.00"), 0));

        for (int i = 0; i < 10; i++) {
            claim("token-errado-" + i, "dono-throttle", "10.3.0." + i)
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("LEGACY_CLAIM_INVALID"));
        }

        // The right token is refused too, from a brand-new address: the single
        // pending account has one global key.
        claim("token-de-teste-9f2a", "dono-throttle", "10.3.1.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("Retry-After", "900"))
                .andExpect(jsonPath("$.code").value("AUTH_TOO_MANY_ATTEMPTS"));
        assertThat(userRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(UserStatus.PENDING_LEGACY_CLAIM);

        clock.advance(WINDOW);

        claim("token-de-teste-9f2a", "dono-throttle", "10.3.1.1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("dono-throttle"));
    }

    @Test
    void claimLegacyAllowsNineWrongTokensBeforeBlocking() throws Exception {
        clock.advance(WINDOW.plusSeconds(1));
        userRepository.save(new User(
                "Dados anteriores do Finora", "legacy-nine@finora.local", "unclaimable",
                UserStatus.PENDING_LEGACY_CLAIM));

        for (int i = 0; i < 9; i++) {
            claim("token-errado-" + i, "dono-nine", "10.3.2.1")
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("LEGACY_CLAIM_INVALID"));
        }

        // The tenth attempt is still checked (and here it is the right one).
        claim("token-de-teste-9f2a", "dono-nine", "10.3.2.1")
                .andExpect(status().isOk());
    }

    @Test
    void claimFailuresOtherThanAWrongTokenAreNotCounted() throws Exception {
        clock.advance(WINDOW.plusSeconds(1));
        // No pending legacy user in this test: every claim is UNAVAILABLE.
        for (int i = 0; i < 12; i++) {
            claim("token-errado-" + i, "ninguem-claim", "10.3.3.1")
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("LEGACY_CLAIM_UNAVAILABLE"));
        }
    }

    /* ---------- registration ---------- */

    @Test
    void registrationIsNeverThrottled() throws Exception {
        for (int i = 0; i < 61; i++) {
            mockMvc.perform(post("/api/auth/register")
                            .with(csrf())
                            .with(from("10.4.0.1"))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"displayName": "Em Massa", "username": "massa%d-throttle",
                                     "password": "senha-segura-1"}
                                    """.formatted(i)))
                    .andExpect(status().isCreated());
        }
    }
}
