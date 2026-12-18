package com.finora.api.common.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class LoginThrottleTest {

    private static final Duration WINDOW = Duration.ofMinutes(15);

    private MutableClock clock;
    private LoginThrottle throttle;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(Instant.parse("2026-12-01T10:00:00Z"));
        throttle = new LoginThrottle(clock, 10, 50, 10, WINDOW, 1000);
    }

    private void failLogins(String email, String address, int times) {
        for (int i = 0; i < times; i++) {
            throttle.recordLoginFailure(email, address);
        }
    }

    @Test
    void anEmailIsBlockedOnlyAfterTheTenthFailure() {
        failLogins("a@x.com", "10.0.0.1", 9);
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("a@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
    }

    @Test
    void theEmailLimitDoesNotBlockAnotherEmailFromAnotherAddress() {
        failLogins("a@x.com", "10.0.0.1", 10);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
        assertThat(throttle.loginBlockedFor("b@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void theEmailKeyBlocksTheSameEmailFromAnyAddress() {
        failLogins("a@x.com", "10.0.0.1", 10);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.99")).isPresent();
    }

    @Test
    void failuresSpreadOverManyEmailsHitTheAddressLimit() {
        for (int i = 0; i < 49; i++) {
            throttle.recordLoginFailure("user" + i + "@x.com", "10.0.0.1");
        }
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("user49@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isPresent();
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void retryAfterIsTheTimeLeftInTheWindowRoundedUpToWholeSeconds() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(Duration.ofMinutes(5).plusMillis(500));

        Optional<Duration> retry = throttle.loginBlockedFor("a@x.com", "10.0.0.1");

        // 15 min - 5 min 0.5 s = 9 min 59.5 s -> 10 min
        assertThat(retry).contains(Duration.ofMinutes(10));
    }

    @Test
    void retryAfterIsNeverBelowOneSecond() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(WINDOW.minusMillis(1));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1"))
                .hasValueSatisfying(d -> assertThat(d).isEqualTo(Duration.ofSeconds(1)));
    }

    @Test
    void theBlockEndsWhenTheWindowPasses() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(WINDOW.minusSeconds(1));
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();

        clock.advance(Duration.ofSeconds(1));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void failuresOutsideTheWindowDoNotAccumulate() {
        failLogins("a@x.com", "10.0.0.1", 9);
        clock.advance(WINDOW);

        failLogins("a@x.com", "10.0.0.1", 9);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void blockedAttemptsDoNotExtendTheWindow() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(Duration.ofMinutes(10));
        // An attacker (or the owner) keeps trying while blocked: the checks
        // do not push the release time further away.
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
        clock.advance(Duration.ofMinutes(5));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void aSuccessfulLoginResetsTheEmailCounterButNotTheAddressCounter() {
        failLogins("a@x.com", "10.0.0.1", 9);

        throttle.recordLoginSuccess("a@x.com");
        failLogins("a@x.com", "10.0.0.1", 9);

        // 18 failures in total, but the email counter restarted after the success.
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
        // The address counter kept all 18: 32 more failures reach its 50.
        for (int i = 0; i < 31; i++) {
            throttle.recordLoginFailure("u" + i + "@x.com", "10.0.0.1");
        }
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isEmpty();
        throttle.recordLoginFailure("ultimo@x.com", "10.0.0.1");
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isPresent();
    }

    @Test
    void claimIsBlockedByTheGlobalKeyFromAnyAddress() {
        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.1." + i);
        }

        assertThat(throttle.claimBlockedFor("10.0.1.200")).isPresent();
    }

    @Test
    void claimIsBlockedByTheAddressKeyAfterTenFailures() {
        for (int i = 0; i < 9; i++) {
            throttle.recordClaimFailure("10.0.1.1");
        }
        assertThat(throttle.claimBlockedFor("10.0.1.1")).isEmpty();

        throttle.recordClaimFailure("10.0.1.1");

        assertThat(throttle.claimBlockedFor("10.0.1.1")).isPresent();
    }

    @Test
    void claimAndLoginCountersAreIndependent() {
        failLogins("a@x.com", "10.0.0.1", 10);
        assertThat(throttle.claimBlockedFor("10.0.0.1")).isEmpty();

        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.0.2");
        }
        assertThat(throttle.loginBlockedFor("b@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void aLoginSuccessDoesNotResetTheClaimCounters() {
        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.1.1");
        }

        throttle.recordLoginSuccess("a@x.com");

        assertThat(throttle.claimBlockedFor("10.0.1.1")).isPresent();
    }

    @Test
    void theMapNeverGrowsPastItsCap() {
        LoginThrottle small = new LoginThrottle(clock, 10, 50, 10, WINDOW, 20);

        for (int i = 0; i < 500; i++) {
            small.recordLoginFailure("user" + i + "@x.com", "10.0." + (i / 250) + "." + (i % 250));
        }

        assertThat(small.size()).isLessThanOrEqualTo(20);
    }

    @Test
    void whenFullExpiredEntriesAreEvictedBeforeLiveOnes() {
        LoginThrottle small = new LoginThrottle(clock, 2, 50, 10, WINDOW, 4);
        // Two keys (email + address) per failure: "old" fills two slots.
        small.recordLoginFailure("old@x.com", "10.0.0.1");
        small.recordLoginFailure("old@x.com", "10.0.0.1");
        clock.advance(WINDOW);
        // "live" entries are created after "old" expired.
        small.recordLoginFailure("live@x.com", "10.0.0.2");
        small.recordLoginFailure("live@x.com", "10.0.0.2");
        // A new key now needs room: the two expired slots go first.
        small.recordLoginFailure("other@x.com", "10.0.0.3");

        assertThat(small.size()).isLessThanOrEqualTo(4);
        assertThat(small.loginBlockedFor("live@x.com", "10.0.0.2")).isPresent();
    }

    @Test
    void whenFullAndNothingExpiredTheOldestEntryGoesFirst() {
        LoginThrottle small = new LoginThrottle(clock, 1, 50, 10, WINDOW, 4);
        small.recordLoginFailure("first@x.com", "10.0.0.1"); // 2 entries
        clock.advance(Duration.ofSeconds(1));
        small.recordLoginFailure("second@x.com", "10.0.0.2"); // 4 entries, full
        clock.advance(Duration.ofSeconds(1));

        small.recordLoginFailure("third@x.com", "10.0.0.3"); // needs room

        assertThat(small.size()).isLessThanOrEqualTo(4);
        // The newest entries survive; the oldest ones were dropped.
        assertThat(small.loginBlockedFor("third@x.com", "10.0.0.9")).isPresent();
        assertThat(small.loginBlockedFor("second@x.com", "10.0.0.9")).isPresent();
        assertThat(small.loginBlockedFor("first@x.com", "10.0.0.9")).isEmpty();
    }

    @Test
    void concurrentFailuresAreAllCounted() throws Exception {
        int threads = 8;
        int perThread = 6; // 48 failures in total on one address
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch go = new CountDownLatch(1);
        try {
            for (int t = 0; t < threads; t++) {
                int id = t;
                pool.submit(() -> {
                    go.await();
                    for (int i = 0; i < perThread; i++) {
                        throttle.recordLoginFailure("t" + id + "-" + i + "@x.com", "10.0.0.1");
                    }
                    return null;
                });
            }
            go.countDown();
        } finally {
            pool.shutdown();
            assertThat(pool.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
        }
        assertThat(throttle.loginBlockedFor("x@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("y@x.com", "10.0.0.1");
        throttle.recordLoginFailure("z@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("x@x.com", "10.0.0.1")).isPresent();
    }
}
