package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.MutableClock;
import com.finora.api.common.web.LoginThrottle;
import com.finora.api.common.web.RecoveryThrottle;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * The recovery throttle: same limits as login (10 per username, 50 per
 * address, 15 min), in a map of its own. A small map makes saturation cheap;
 * the clock moves past the window after each test, so no block survives it.
 */
@TestPropertySource(properties = "finora.security.login-throttle.max-entries=100")
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class RecoveryThrottleFlowTest extends AbstractIntegrationTest {

    private static final Duration WINDOW = Duration.ofMinutes(15);
    private static final String WRONG_CODE = "00000-00000-00000-00000";
    private static final AtomicInteger NAMES = new AtomicInteger();

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock recoveryTestClock() {
            return new MutableClock(Instant.parse("2026-12-01T10:00:00Z"));
        }
    }

    @Autowired
    private MutableClock clock;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private LoginThrottle loginThrottle;

    @Autowired
    private RecoveryThrottle recoveryThrottle;

    @MockitoSpyBean
    private PasswordEncoder passwordEncoder;

    private record Account(String username, String code) {
    }

    @AfterEach
    void closeEveryWindow() {
        jdbc.execute("drop trigger if exists fail_user_update on users");
        clock.advance(WINDOW.plusSeconds(1));
    }

    private MvcResult postFrom(String path, Map<String, String> body, String address)
            throws Exception {
        return mockMvc.perform(post(path)
                .with(csrf())
                .with(request -> {
                    request.setRemoteAddr(address);
                    return request;
                })
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body))).andReturn();
    }

    private Account newAccount() throws Exception {
        String username = "limite." + NAMES.incrementAndGet() + ".rec";
        MvcResult result = postFrom("/api/auth/register", Map.of("displayName", "Limite",
                "username", username, "password", "senha-secreta-123"), "10.40.0.1");
        JsonNode body = objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        return new Account(username, body.get("recoveryCode").asString());
    }

    private MvcResult recover(String username, String code, String address) throws Exception {
        return postFrom("/api/auth/recover", Map.of("username", username, "recoveryCode", code,
                "newPassword", "senha-recuperada-1"), address);
    }

    private int recoverStatus(String username, String code, String address) throws Exception {
        return recover(username, code, address).getResponse().getStatus();
    }

    private int loginStatus(String username, String password, String address) throws Exception {
        return postFrom("/api/auth/login", Map.of("username", username, "password", password),
                address).getResponse().getStatus();
    }

    private void failRecoveries(String username, String address, int times) throws Exception {
        for (int i = 0; i < times; i++) {
            assertThat(recoverStatus(username, WRONG_CODE, address)).isEqualTo(401);
        }
    }

    @Test
    void theEleventhUsernameFailureIsRefusedEvenWithTheRightCode() throws Exception {
        Account account = newAccount();
        failRecoveries(account.username(), "10.41.0.1", 10);

        MvcResult blocked = recover(account.username(), account.code(), "10.41.0.2");

        assertThat(blocked.getResponse().getStatus()).isEqualTo(429);
        assertThat(blocked.getResponse().getHeader("Retry-After")).isEqualTo("900");
        assertThat(blocked.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .contains("AUTH_TOO_MANY_ATTEMPTS");
        clock.advance(WINDOW);
        assertThat(recoverStatus(account.username(), account.code(), "10.41.0.2")).isEqualTo(200);
    }

    @Test
    void theFiftyFirstAddressFailureIsRefused() throws Exception {
        Account account = newAccount();
        for (int i = 0; i < 50; i++) {
            failRecoveries("alvo" + i + ".limite", "10.42.0.1", 1);
        }

        assertThat(recoverStatus(account.username(), account.code(), "10.42.0.1")).isEqualTo(429);
        assertThat(recoverStatus(account.username(), account.code(), "10.42.0.2")).isEqualTo(200);
    }

    @Test
    void anUnknownUsernameIsThrottledTheSameWay() throws Exception {
        failRecoveries("ninguem.limite", "10.43.0.1", 10);

        assertThat(recoverStatus("  NINGUEM.limite ", WRONG_CODE, "10.43.0.2")).isEqualTo(429);
    }

    @Test
    void recoveryAndLoginFailuresNeverCountAgainstEachOther() throws Exception {
        Account first = newAccount();
        for (int i = 0; i < 10; i++) {
            assertThat(loginStatus(first.username(), "senha-errada-" + i, "10.44.0.1"))
                    .isEqualTo(401);
        }
        assertThat(recoverStatus(first.username(), first.code(), "10.44.0.1")).isEqualTo(200);

        Account second = newAccount();
        failRecoveries(second.username(), "10.44.0.2", 10);
        assertThat(loginStatus(second.username(), "senha-secreta-123", "10.44.0.2"))
                .isEqualTo(200);
    }

    @Test
    void serverFaultsAreNotCounted() throws Exception {
        Account account = newAccount();
        jdbc.execute("""
                create or replace function fail_user_update() returns trigger
                language plpgsql as $$ begin raise exception 'injected failure'; end $$
                """);
        jdbc.execute("create trigger fail_user_update before update on users "
                + "for each row execute function fail_user_update()");
        for (int i = 0; i < 11; i++) {
            assertThatThrownBy(() -> recover(account.username(), account.code(), "10.45.0.1"))
                    .rootCause().hasMessageContaining("injected failure");
        }
        jdbc.execute("drop trigger fail_user_update on users");

        assertThat(recoverStatus(account.username(), account.code(), "10.45.0.1")).isEqualTo(200);
    }

    @Test
    void successResetsOnlyThatUsernamesRecoveryKeyAndReleasesItsLoginKey() throws Exception {
        Account account = newAccount();
        for (int i = 0; i < 10; i++) {
            loginStatus(account.username(), "senha-errada-" + i, "10.46.0.1");
        }
        failRecoveries(account.username(), "10.46.0.2", 9);
        for (int i = 0; i < 40; i++) {
            failRecoveries("alvo" + i + ".endereco", "10.46.0.2", 1);
        }

        MvcResult recovered = recover(account.username(), account.code(), "10.46.0.2");

        assertThat(recovered.getResponse().getStatus()).isEqualTo(200);
        assertThat(loginStatus(account.username(), "senha-recuperada-1", "10.46.0.3"))
                .isEqualTo(200);
        // The username restarted from zero...
        failRecoveries(account.username(), "10.46.0.4", 9);
        assertThat(recoverStatus(account.username(), WRONG_CODE, "10.46.0.4")).isEqualTo(401);
        // ...the address did not: its 50th failure still blocks it.
        failRecoveries("ultimo.endereco", "10.46.0.2", 1);
        assertThat(recoverStatus("novo.endereco", WRONG_CODE, "10.46.0.2")).isEqualTo(429);
    }

    @Test
    void aLoginMapFullOfBlockedKeysDoesNotStopRecoveryFailuresBeingRecorded() throws Exception {
        for (int i = 0; i < 200; i++) {
            for (int j = 0; j < 10; j++) {
                loginThrottle.recordLoginFailure("cheio" + i, "10.47." + (i / 5) + ".1");
            }
        }
        assertThat(loginThrottle.size()).isEqualTo(100);

        failRecoveries("vitima.cheia", "10.47.200.1", 10);

        assertThat(recoverStatus("vitima.cheia", WRONG_CODE, "10.47.200.2")).isEqualTo(429);
    }

    @Test
    void aRecoveryMapFullOfBlockedKeysDoesNotStopLoginFailuresBeingRecorded() throws Exception {
        for (int i = 0; i < 200; i++) {
            for (int j = 0; j < 10; j++) {
                recoveryThrottle.recordFailure("cheio" + i, "10.48." + (i / 5) + ".1");
            }
        }
        assertThat(recoveryThrottle.size()).isEqualTo(100);

        for (int i = 0; i < 10; i++) {
            assertThat(loginStatus("vitima.outra", "senha-errada-" + i, "10.48.200.1"))
                    .isEqualTo(401);
        }

        assertThat(loginStatus("vitima.outra", "senha-errada", "10.48.200.2")).isEqualTo(429);
    }

    @Test
    void aFullRecoveryMapOfBlockedKeysRefusesANewKeyLikeLogin() {
        RecoveryThrottle small = new RecoveryThrottle(clock, 2, 50, WINDOW, 4);
        // Expired windows go first...
        small.recordFailure("velho", "10.0.0.1");
        clock.advance(WINDOW);
        small.recordFailure("vivo", "10.0.0.2");
        small.recordFailure("vivo", "10.0.0.2"); // username blocked
        clock.advance(Duration.ofSeconds(1));
        small.recordFailure("jovem", "10.0.0.3");
        assertThat(small.size()).isLessThanOrEqualTo(4);
        assertThat(small.blockedFor("vivo", "10.0.0.9")).isPresent();
        // ...then non-blocked ones, oldest first, and blocked ones never.
        clock.advance(Duration.ofSeconds(1));
        small.recordFailure("novo", "10.0.0.4");
        assertThat(small.blockedFor("vivo", "10.0.0.9")).isPresent();
        small.recordFailure("novo", "10.0.0.4");
        assertThat(small.blockedFor("novo", "10.0.0.9")).isPresent();
        small.recordFailure("jovem", "10.0.0.3");
        assertThat(small.blockedFor("jovem", "10.0.0.9")).isEmpty();

        // Only blocked entries left: the new key is refused and not recorded.
        RecoveryThrottle full = new RecoveryThrottle(clock, 2, 2, WINDOW, 4);
        for (String name : List.of("a", "a", "b", "b")) {
            full.recordFailure(name, "10.1.0." + name);
        }
        for (int i = 0; i < 5; i++) {
            full.recordFailure("c", "10.1.0.c");
        }
        assertThat(full.size()).isEqualTo(4);
        assertThat(full.blockedFor("c", "10.1.0.c")).isEmpty();
        assertThat(full.blockedFor("a", "10.9.9.9")).isPresent();
        assertThat(full.blockedFor("b", "10.9.9.9")).isPresent();
    }

    @Test
    void aRecoveryAdmittedBeforeTheBlockMayCompleteButNeverClearsALiveBlock() throws Exception {
        Account account = newAccount();
        CountDownLatch admitted = new CountDownLatch(1);
        CountDownLatch blockInPlace = new CountDownLatch(1);
        ThreadLocal<Boolean> paused = new ThreadLocal<>();
        doAnswer(invocation -> {
            if (paused.get() != null) {
                paused.remove();
                admitted.countDown();
                assertThat(blockInPlace.await(20, TimeUnit.SECONDS)).isTrue();
            }
            return invocation.callRealMethod();
        }).when(passwordEncoder).matches(any(), anyString());

        try (var pool = Executors.newSingleThreadExecutor()) {
            var early = pool.submit(() -> {
                paused.set(true);
                return recover(account.username(), account.code(), "10.49.0.1");
            });
            assertThat(admitted.await(20, TimeUnit.SECONDS)).isTrue();
            failRecoveries(account.username(), "10.49.0.2", 10);
            blockInPlace.countDown();

            MvcResult result = early.get(30, TimeUnit.SECONDS);
            assertThat(result.getResponse().getStatus()).isEqualTo(200);
            String fresh = objectMapper
                    .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                    .get("recoveryCode").asString();
            assertThat(recoverStatus(account.username(), fresh, "10.49.0.3")).isEqualTo(429);
        }
    }
}
